// SQLite lewat `node:sqlite` bawaan Node, di worker thread supaya query panjang tidak membekukan
// main process; "batalkan" = hentikan worker lalu buka ulang.

import { Worker } from "node:worker_threads";
import type { Driver, QueryStreamBatch } from "../driver";
import { withTimeout } from "../driver";
import { splitStatements } from "../risk";
import type { DbSchema, QueryColumn, QueryResult } from "../types";

// Kode worker (dijalankan apa adanya; tidak dibundel).
const WORKER = `
const { parentPort, workerData } = require("node:worker_threads");
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(workerData.file, { readOnly: !!workerData.readOnly });
const streams = new Map();
const cell = (v) => v === null || v === undefined ? null : typeof v === "bigint" ? (v <= 9007199254740991n && v >= -9007199254740991n ? Number(v) : v.toString()) : v instanceof Uint8Array ? "\\\\x" + Buffer.from(v).subarray(0, 64).toString("hex") + (v.length > 64 ? "… (" + v.length + " B)" : "") : v;
parentPort.on("message", (m) => {
  try {
    if (m.op === "all") {
      const st = db.prepare(m.sql);
      parentPort.postMessage({ id: m.id, ok: st.all(...(m.params || [])) });
    } else if (m.op === "run") {
      const st = db.prepare(m.sql);
      const r = st.run(...(m.params || []));
      parentPort.postMessage({ id: m.id, ok: { affected: Number(r.changes) } });
    } else if (m.op === "runTx") {
      db.exec("BEGIN");
      try {
        const st = db.prepare(m.sql);
        const r = st.run(...(m.params || []));
        const affected = Number(r.changes);
        if (typeof m.maxAffected === "number" && affected > m.maxAffected) {
          db.exec("ROLLBACK");
          parentPort.postMessage({ id: m.id, err: \`Peringatan: \${affected} baris terpengaruh (PK tidak unik?). Perubahan dibatalkan.\` });
        } else if (typeof m.maxAffected === "number" && affected === 0) {
          db.exec("ROLLBACK");
          parentPort.postMessage({ id: m.id, ok: { affected: 0 } });
        } else {
          db.exec("COMMIT");
          parentPort.postMessage({ id: m.id, ok: { affected } });
        }
      } catch (e) {
        try { db.exec("ROLLBACK"); } catch {}
        throw e;
      }
    } else if (m.op === "query") {
      const t0 = Date.now();
      const st = db.prepare(m.sql);
      const cols = typeof st.columns === "function" ? st.columns() : [];
      st.setReadBigInts(true);
      if (cols.length) {
        st.setReturnArrays?.(true);
        const rows = []; let truncated = false;
        for (const r of st.iterate(...(m.params || []))) {
          if (rows.length >= m.limit) { truncated = true; break; }
          rows.push((Array.isArray(r) ? r : Object.values(r)).map(cell));
        }
        parentPort.postMessage({ id: m.id, ok: { columns: cols.map((c) => ({ name: c.name, type: c.type || undefined })), rows, truncated, ms: Date.now() - t0 } });
      } else {
        const r = st.run(...(m.params || []));
        parentPort.postMessage({ id: m.id, ok: { columns: [], rows: [], truncated: false, affected: Number(r.changes), ms: Date.now() - t0, message: "OK" } });
      }
    } else if (m.op === "streamOpen") {
      const st = db.prepare(m.sql);
      const cols = typeof st.columns === "function" ? st.columns() : [];
      st.setReadBigInts(true);
      if (cols.length) {
        st.setReturnArrays?.(true);
        const iter = st.iterate(...(m.params || []));
        streams.set(m.streamId, iter);
        parentPort.postMessage({ id: m.id, ok: { columns: cols.map((c) => ({ name: c.name, type: c.type || undefined })), hasRows: true } });
      } else {
        st.run(...(m.params || []));
        parentPort.postMessage({ id: m.id, ok: { columns: [], hasRows: false } });
      }
    } else if (m.op === "streamNext") {
      const iter = streams.get(m.streamId);
      if (!iter) {
        parentPort.postMessage({ id: m.id, ok: { rows: [], done: true } });
        return;
      }
      const rows = [];
      let done = false;
      const n = Math.max(1, Number(m.batchSize) || 2000);
      for (let i = 0; i < n; i++) {
        const step = iter.next();
        if (step.done) {
          done = true;
          break;
        }
        const r = step.value;
        rows.push((Array.isArray(r) ? r : Object.values(r)).map(cell));
      }
      if (done) streams.delete(m.streamId);
      parentPort.postMessage({ id: m.id, ok: { rows, done } });
    } else if (m.op === "streamClose") {
      const iter = streams.get(m.streamId);
      streams.delete(m.streamId);
      try { iter?.return?.(); } catch {}
      parentPort.postMessage({ id: m.id, ok: true });
    }
  } catch (e) { parentPort.postMessage({ id: m.id, err: String(e && e.message || e) }); }
});
`;

export async function sqliteDriver(file: string, readOnly: boolean): Promise<Driver> {
  let worker: Worker;
  let seq = 0;
  let restarting: Promise<void> | null = null;
  const pending = new Map<number, { res: (v: unknown) => void; rej: (e: Error) => void }>();
  let closing = false;
  const spawn = () => {
    worker = new Worker(WORKER, { eval: true, workerData: { file, readOnly } });
    worker.on("message", (m: { id: number; ok?: unknown; err?: string }) => {
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (m.err) p?.rej(new Error(m.err));
      else p?.res(m.ok);
    });
    worker.on("error", (e: Error) => {
      for (const p of pending.values()) p.rej(e);
      pending.clear();
    });
    worker.on("exit", (code) => {
      if (!closing && pending.size) {
        for (const p of pending.values()) p.rej(new Error(`Worker SQLite berhenti (kode ${code}).`));
        pending.clear();
      }
    });
  };
  spawn();
  const call = async <T>(msg: Record<string, unknown>): Promise<T> => {
    if (restarting) await restarting;
    return new Promise<T>((res, rej) => {
      const id = ++seq;
      pending.set(id, { res: res as (v: unknown) => void, rej });
      worker.postMessage({ ...msg, id });
    });
  };
  const cancel = async () => {
    for (const p of pending.values()) p.rej(new Error("Query dibatalkan."));
    pending.clear();
    if (!restarting) {
      const old = worker;
      restarting = (async () => {
        try {
          await old.terminate().catch(() => {});
        } finally {
          if (!closing) spawn();
          restarting = null;
        }
      })();
    }
    await restarting;
  };
  // Buka gagal (berkas bukan SQLite) terdeteksi di sini.
  await call({ op: "all", sql: "SELECT sqlite_version() AS v" });

  return {
    async version() {
      const r = await call<{ v: string }[]>({ op: "all", sql: "SELECT sqlite_version() AS v" });
      return `SQLite ${r[0].v}`;
    },
    async schema() {
      const objs = await call<{ name: string; type: string }[]>({ op: "all", sql: "SELECT name, type FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name" });
      const tables: DbSchema["tables"] = [];
      for (const o of objs.slice(0, 2000)) {
        const q = o.name.replace(/"/g, '""');
        const [cols, fks] = await Promise.all([
          call<{ name: string; type: string; notnull: number; pk: number; dflt_value: string | null }[]>({ op: "all", sql: `PRAGMA table_info("${q}")` }),
          call<{ id: number; table: string; from: string; to: string }[]>({ op: "all", sql: `PRAGMA foreign_key_list("${q}")` }),
        ]);
        const byId = new Map<number, typeof fks>();
        for (const f of fks) byId.set(f.id, [...(byId.get(f.id) ?? []), f]);
        tables.push({ name: o.name, kind: o.type === "view" ? "view" : "table", columns: cols.map((c) => ({ name: c.name, type: c.type, nullable: !c.notnull, pk: c.pk > 0, default: c.dflt_value })), fks: [...byId.values()].map((g) => ({ columns: g.map((x) => x.from), refSchema: null, refTable: g[0].table, refColumns: g.map((x) => x.to) })) });
      }
      return [{ name: "main", tables }];
    },
    async query(text, o) {
      const stmts = splitStatements(text, "sqlite");
      if (!stmts.length) return { columns: [], rows: [], truncated: false, ms: 0, message: "Tidak ada statement." };
      let last: QueryResult | null = null;
      for (const s of stmts) last = await withTimeout(call<QueryResult>({ op: "query", sql: s, limit: o.limit }), o.timeoutMs, cancel);
      return last!;
    },
    async queryStream(text, o, onBatch: (batch: QueryStreamBatch) => Promise<void> | void) {
      const stmts = splitStatements(text, "sqlite");
      if (!stmts.length) return { columns: [], rowCount: 0, truncated: false };
      const runStream = async () => {
        for (let i = 0; i < stmts.length - 1; i++) {
          await call<QueryResult>({ op: "query", sql: stmts[i], limit: 1 });
        }
        const streamId = ++seq;
        const opened = await call<{ columns: QueryColumn[]; hasRows: boolean }>({
          op: "streamOpen",
          streamId,
          sql: stmts[stmts.length - 1],
        });
        if (!opened.hasRows) return { columns: opened.columns, rowCount: 0, truncated: false };
        const batchSize = Math.max(1, o.batchSize);
        let rowCount = 0;
        let truncated = false;
        try {
          while (rowCount < o.limit) {
            const remaining = o.limit - rowCount;
            const want = remaining <= batchSize ? remaining + 1 : batchSize;
            const next = await call<{ rows: unknown[][]; done: boolean }>({ op: "streamNext", streamId, batchSize: want });
            if (!next.rows.length) break;
            let slice = next.rows;
            if (next.rows.length > remaining) {
              slice = next.rows.slice(0, remaining);
              truncated = true;
            }
            if (slice.length) {
              await onBatch({ columns: opened.columns, rows: slice });
              rowCount += slice.length;
            }
            if (truncated || next.done) break;
          }
        } finally {
          await call({ op: "streamClose", streamId }).catch(() => {});
        }
        return { columns: opened.columns, rowCount, truncated };
      };
      return withTimeout(runStream(), o.timeoutMs, cancel);
    },
    async browse(sql, params) {
      return call<QueryResult>({ op: "query", sql, params, limit: 100_000 });
    },
    async exec(sql, params) {
      return call<{ affected: number }>({ op: "run", sql, params });
    },
    async execTx(sql, params, opts) {
      return call<{ affected: number }>({ op: "runTx", sql, params, maxAffected: opts?.maxAffected });
    },
    cancel,
    async close() {
      closing = true;
      for (const p of pending.values()) p.rej(new Error("Koneksi SQLite ditutup."));
      pending.clear();
      if (restarting) await restarting.catch(() => {});
      await worker.terminate();
    },
  };
}
