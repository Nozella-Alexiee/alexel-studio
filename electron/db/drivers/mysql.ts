// MySQL / MariaDB lewat `mysql2` (API callback untuk streaming baris dengan batas).

import type { Connection, ConnectionOptions, FieldPacket } from "mysql2";
import type { Driver, QueryStreamBatch } from "../driver";
import { cell, withTimeout } from "../driver";
import { splitStatements } from "../risk";
import type { DbSchema, QueryColumn, QueryResult } from "../types";
import { buildSchema } from "./postgres";

function dbFromUri(uri?: string): string | undefined {
  if (!uri) return undefined;
  try {
    const p = new URL(uri).pathname.replace(/^\/+/, "");
    return p ? decodeURIComponent(p.split("/")[0]) : undefined;
  } catch {
    return undefined;
  }
}

let TYPE_NAMES: Record<number, string> = {};
const typeName = (f: FieldPacket) => {
  const t = (f as { columnType?: number }).columnType;
  return t === undefined ? undefined : (TYPE_NAMES[t]?.toLowerCase() ?? String(t));
};

export async function mysqlDriver(config: ConnectionOptions, readOnly: boolean, onError?: (err: Error) => void): Promise<Driver> {
  const mysql = await import("mysql2");
  TYPE_NAMES = Object.fromEntries(Object.entries((mysql as unknown as { Types: Record<string, number> }).Types ?? {}).map(([k, v]) => [v, k]));
  const conn: Connection = mysql.createConnection({ ...config, connectTimeout: 10_000, multipleStatements: false, dateStrings: true, supportBigNumbers: true, bigNumberStrings: true });
  let closed = false;
  conn.on("error", (err: Error) => {
    if (!closed) onError?.(err);
  });
  const p = <T = unknown>(sql: string, params: unknown[] = []) => new Promise<T>((res, rej) => conn.query(sql, params, (e, r) => (e ? rej(e) : res(r as T))));
  await new Promise<void>((res, rej) => conn.connect((e) => (e ? rej(e) : res())));
  if (readOnly) await p("SET SESSION TRANSACTION READ ONLY");
  let busy = false;

  const cancel = async () => {
    if (!busy || !conn.threadId) return;
    const c2 = mysql.createConnection({ ...config, connectTimeout: 5000 });
    c2.on("error", () => {});
    await new Promise<void>((res) => c2.query(`KILL QUERY ${Number(conn.threadId)}`, () => res()));
    c2.end(() => {});
  };

  const runOne = (sql: string, limit: number) =>
    new Promise<QueryResult>((resolve, reject) => {
      const t0 = Date.now();
      const rows: unknown[][] = [];
      let fields: FieldPacket[] = [];
      let truncated = false;
      let affected: number | null = null;
      let message: string | undefined;
      const q = conn.query({ sql, rowsAsArray: true });
      q.on("fields", (f: FieldPacket[] | undefined) => (fields = f ?? []));
      q.on("result", (r: unknown) => {
        if (Array.isArray(r)) {
          if (rows.length < limit) rows.push(r.map(cell));
          else truncated = true;
        } else {
          const h = r as { affectedRows?: number; info?: string };
          affected = h.affectedRows ?? null;
          message = h.info || "OK";
        }
      });
      q.on("error", reject);
      q.on("end", () => resolve({ columns: fields.map((f) => ({ name: f.name, type: typeName(f) })), rows, truncated, affected, ms: Date.now() - t0, message }));
    });

  const targetDb = config.database || dbFromUri(typeof config.uri === "string" ? config.uri : undefined);

  const d: Driver = {
    async version() {
      const r = await p<{ v: string }[]>("SELECT VERSION() AS v");
      return String(r[0].v);
    },
    async schema() {
      const skip = "table_schema NOT IN ('mysql','information_schema','performance_schema','sys')";
      const db = targetDb ? `table_schema = ${mysql.escape(targetDb)}` : skip;
      const [tables, cols, fks] = await Promise.all([
        p<Record<string, string>[]>(`SELECT table_schema s, table_name t, table_type k FROM information_schema.tables WHERE ${db} ORDER BY 1,2 LIMIT 5000`),
        p<Record<string, string>[]>(`SELECT table_schema s, table_name t, column_name c, column_type d, is_nullable n, column_default df, column_key ck FROM information_schema.columns WHERE ${db} ORDER BY table_schema, table_name, ordinal_position`),
        p<Record<string, string>[]>(`SELECT constraint_name nm, table_schema s, table_name t, column_name c, referenced_table_schema rs, referenced_table_name rt, referenced_column_name rc FROM information_schema.key_column_usage WHERE ${db} AND referenced_table_name IS NOT NULL ORDER BY constraint_name, ordinal_position`),
      ]);
      const pks = cols.filter((c) => c.ck === "PRI").map((c) => ({ s: c.s, t: c.t, c: c.c }));
      return buildSchema(tables, cols, pks, fks) as DbSchema[];
    },
    async query(text, o) {
      const stmts = splitStatements(text, "mysql");
      if (!stmts.length) return { columns: [], rows: [], truncated: false, ms: 0, message: "Tidak ada statement." };
      busy = true;
      try {
        let last: QueryResult | null = null;
        for (const s of stmts) last = await withTimeout(runOne(s, o.limit), o.timeoutMs, cancel);
        return last!;
      } finally {
        busy = false;
      }
    },
    async queryStream(text, o, onBatch: (batch: QueryStreamBatch) => Promise<void> | void) {
      const stmts = splitStatements(text, "mysql");
      if (!stmts.length) return { columns: [], rowCount: 0, truncated: false };
      busy = true;
      try {
        for (let i = 0; i < stmts.length - 1; i++) {
          await withTimeout(runOne(stmts[i], 1), o.timeoutMs, cancel);
        }
        const sql = stmts[stmts.length - 1];
        const batchSize = Math.max(1, o.batchSize);
        return await withTimeout(
          new Promise<{ columns: QueryColumn[]; rowCount: number; truncated: boolean }>((resolve, reject) => {
            let columns: QueryColumn[] = [];
            let buf: unknown[][] = [];
            let rowCount = 0;
            let truncated = false;
            let settled = false;
            let streamEnded = false;
            let activeFlushes = 0;
            let abortErr: Error | null = null;
            let canceling = false;
            let flushing = Promise.resolve();
            const q = conn.query({ sql, rowsAsArray: true });

            const onConnClose = () => {
              streamEnded = true;
              if (!abortErr && !truncated) abortErr = new Error("Koneksi MySQL terputus.");
              void flushing.finally(settle);
            };
            conn.once("close", onConnClose);

            const settle = () => {
              if (settled) return;
              settled = true;
              conn.off("close", onConnClose);
              if (abortErr) reject(abortErr);
              else resolve({ columns, rowCount, truncated });
            };

            const triggerCancel = () => {
              if (canceling || streamEnded) return;
              canceling = true;
              conn.resume();
              void cancel().catch(() => {
                if (!streamEnded) conn.destroy();
              });
            };

            const fail = (err: unknown) => {
              if (!abortErr) abortErr = err instanceof Error ? err : new Error(String(err));
              buf = [];
              if (streamEnded) {
                settle();
                return;
              }
              triggerCancel();
            };

            const flushBuf = () => {
              if (!buf.length) return;
              const chunk = buf;
              buf = [];
              activeFlushes++;
              conn.pause();
              flushing = flushing
                .then(() => {
                  if (abortErr) return;
                  return onBatch({ columns, rows: chunk });
                })
                .then(() => {
                  activeFlushes--;
                  if (activeFlushes === 0 && !settled) conn.resume();
                })
                .catch((err) => {
                  activeFlushes--;
                  fail(err);
                });
            };
            q.on("fields", (f: FieldPacket[] | undefined) => {
              columns = (f ?? []).map((col) => ({ name: col.name, type: typeName(col) }));
            });
            q.on("result", (r: unknown) => {
              if (settled || abortErr || !Array.isArray(r)) return;
              if (rowCount >= o.limit) {
                if (!truncated) {
                  truncated = true;
                  flushBuf();
                  triggerCancel();
                }
                return;
              }
              buf.push(r.map(cell));
              rowCount++;
              if (buf.length >= batchSize) flushBuf();
            });
            q.on("error", (err: Error) => {
              streamEnded = true;
              if (!truncated || !canceling) {
                if (!abortErr) abortErr = err instanceof Error ? err : new Error(String(err));
                buf = [];
              }
              void flushing.finally(settle);
            });
            q.on("end", () => {
              streamEnded = true;
              if (!abortErr) flushBuf();
              void flushing.finally(settle);
            });
          }),
          o.timeoutMs,
          cancel
        );
      } finally {
        busy = false;
      }
    },
    async browse(sql, params) {
      const t0 = Date.now();
      return new Promise<QueryResult>((res, rej) =>
        conn.query({ sql, rowsAsArray: true, values: params }, (e, rows, fields) => (e ? rej(e) : res({ columns: (fields ?? []).map((f) => ({ name: f.name, type: typeName(f) })), rows: (rows as unknown[][]).map((r) => r.map(cell)), truncated: false, ms: Date.now() - t0 })))
      );
    },
    async exec(sql, params) {
      const r = await p<{ affectedRows?: number }>(sql, params);
      return { affected: r.affectedRows ?? 0 };
    },
    async execTx(sql, params, opts) {
      await p("BEGIN");
      let rolledBack = false;
      try {
        const r = await p<{ affectedRows?: number }>(sql, params);
        const affected = r.affectedRows ?? 0;
        if (opts?.maxAffected !== undefined && affected > opts.maxAffected) {
          await p("ROLLBACK").catch(() => {});
          rolledBack = true;
          throw new Error(`Peringatan: ${affected} baris terpengaruh (PK tidak unik?). Perubahan dibatalkan.`);
        }
        if (opts?.maxAffected !== undefined && affected === 0) {
          await p("ROLLBACK").catch(() => {});
          rolledBack = true;
          return { affected: 0 };
        }
        await p("COMMIT");
        return { affected };
      } catch (e) {
        if (!rolledBack) await p("ROLLBACK").catch(() => {});
        throw e;
      }
    },
    cancel,
    async close() {
      closed = true;
      await new Promise<void>((res) => {
        const t = setTimeout(() => {
          conn.destroy();
          res();
        }, 2000);
        conn.end(() => {
          clearTimeout(t);
          res();
        });
      });
    },
  };
  // Satu Connection mysql2 menjalankan satu operasi sekaligus agar transaksi & query tidak saling tumpang tindih.
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const p2 = chain.then(fn, fn);
    chain = p2.catch(() => {});
    return p2;
  };
  return {
    ...d,
    version: () => serial(() => d.version()),
    schema: () => serial(() => d.schema()),
    query: (t, o) => serial(() => d.query(t, o)),
    queryStream: (t, o, onBatch) => serial(() => d.queryStream!(t, o, onBatch)),
    browse: (sql, params) => serial(() => d.browse!(sql, params)),
    exec: (sql, params) => serial(() => d.exec(sql, params)),
    execTx: (sql, params, opts) => serial(() => d.execTx!(sql, params, opts)),
  };
}
