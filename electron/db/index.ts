// Manager koneksi database: profil di userData/db-connections.json (tanpa password), password di
// secrets.ts (terenkripsi), satu driver aktif per profil (dibuat lazy), penegakan read-only & konfirmasi
// query berisiko, riwayat per koneksi, ekspor CSV/JSON, dan edit baris ber-PK.

import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { ensureCleanPath, type Ctx } from "../util";
import { getSecret, setSecret } from "../secrets";
import type { Driver } from "./driver";
import { decodeHexBlobDisplay, isBinaryColumnType, isTruncatedBlobDisplay, placeholder, quoteIdent } from "./driver";
import { isWrite, riskOf, type SqlDialect } from "./risk";
import type { DbConnection, DbKind, DbSchema, QueryColumn, QueryOptions, QueryResult } from "./types";

const KINDS: DbKind[] = ["postgres", "mysql", "sqlite", "mongodb", "redis"];
const DEFAULT_PORT: Record<DbKind, number> = { postgres: 5432, mysql: 3306, sqlite: 0, mongodb: 27017, redis: 6379 };
const file = (ctx: Ctx) => path.join(ctx.userData, "db-connections.json");
const historyFile = (ctx: Ctx, id: string) => path.join(ctx.userData, "db-history", `${id.replace(/[^\w-]/g, "")}.json`);
const secretKey = (id: string) => `db:${id}`;

export function listConnections(ctx: Ctx): DbConnection[] {
  try {
    const j = JSON.parse(fs.readFileSync(file(ctx), "utf8"));
    return Array.isArray(j) ? (j as DbConnection[]).map((c) => ({ ...c, hasPassword: !!getSecret(ctx, secretKey(c.id)) })) : [];
  } catch {
    return [];
  }
}

function writeConnections(ctx: Ctx, list: DbConnection[]) {
  fs.mkdirSync(ctx.userData, { recursive: true });
  const tmp = `${file(ctx)}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(list.map(({ hasPassword: _h, ...c }) => c), null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file(ctx));
}

const MULTI_HOST_PW_RE = /^([a-z+]+:\/\/[^/:@#?]+:)([^@]+)(@.+)$/i;
const MULTI_HOST_USER_RE = /^([a-z+]+:\/\/[^/:@#?]+)(@.+)$/i;

/** Ekstrak nama database dari segmen path URI (mendukung URI standar maupun multi-host). */
export function extractDbFromUrl(url?: string | null): string | undefined {
  if (!url) return undefined;
  try {
    const p = new URL(url).pathname.replace(/^\/+/, "");
    return p ? decodeURIComponent(p.split("/")[0]) : undefined;
  } catch {
    const m = /^[a-z+]+:\/\/[^/]+\/([^?#/]+)/i.exec(url);
    if (!m?.[1]) return undefined;
    try {
      return decodeURIComponent(m[1]);
    } catch {
      return m[1];
    }
  }
}

/** Pisahkan password dari URL (`postgres://u:p@h/db` → url tanpa p, password p). */
export function splitUrlPassword(url: string): { url: string; password?: string } {
  try {
    const u = new URL(url);
    if (!u.password) return { url };
    const password = decodeURIComponent(u.password);
    u.password = "";
    return { url: u.toString(), password };
  } catch {
    const m = MULTI_HOST_PW_RE.exec(url);
    if (!m) return { url };
    let password = m[2];
    try {
      password = decodeURIComponent(m[2]);
    } catch {
      /* gunakan nilai mentah bila bukan percent-encoded valid */
    }
    return { url: `${m[1].slice(0, -1)}${m[3]}`, password };
  }
}

export function kindFromUrl(url: string): DbKind | null {
  const p = /^([a-z+]+):/i.exec(url)?.[1]?.toLowerCase() ?? "";
  if (p.startsWith("postgres")) return "postgres";
  if (p === "mysql" || p === "mariadb" || p.startsWith("mysql")) return "mysql";
  if (p.startsWith("mongodb")) return "mongodb";
  if (p === "redis" || p === "rediss") return "redis";
  if (p === "file" || p === "sqlite") return "sqlite";
  return null;
}

/** Simpan profil (baru bila tanpa id). `password`: string = ganti, "" = hapus, undefined = biarkan. */
export function saveConnection(ctx: Ctx, input: Partial<DbConnection> & { password?: string }): DbConnection {
  const { password, hasPassword: _h, ...rest } = input;
  if (!rest.kind || !KINDS.includes(rest.kind)) throw new Error("Jenis database tidak dikenal.");
  let pw = password;
  if (rest.url) {
    const s = splitUrlPassword(rest.url.trim());
    rest.url = s.url;
    if (s.password && pw === undefined) pw = s.password;
  }
  if (rest.kind === "sqlite" && !rest.file && rest.url) rest.file = rest.url.replace(/^(file|sqlite):(\/\/)?/i, "").split(/[?#]/)[0];
  const list = listConnections(ctx);
  const prev = rest.id ? list.find((c) => c.id === rest.id) : undefined;
  const id = prev ? prev.id : randomUUID();
  const hostChanged = !!prev && (
    (rest.host !== undefined && rest.host !== prev.host) ||
    (rest.port !== undefined && rest.port !== prev.port) ||
    (rest.url !== undefined && urlOriginKey(rest.url) !== urlOriginKey(prev.url))
  );
  const conn: DbConnection = { ...rest, id, name: (rest.name || defaultName(rest as DbConnection)).slice(0, 120), kind: rest.kind };
  const i = list.findIndex((c) => c.id === id);
  if (i >= 0) list[i] = conn;
  else list.push(conn);
  writeConnections(ctx, list);
  if (pw !== undefined) setSecret(ctx, secretKey(id), pw || null);
  else if (hostChanged) setSecret(ctx, secretKey(id), null);
  void closeDriver(id);
  return { ...conn, hasPassword: !!getSecret(ctx, secretKey(id)) };
}

function defaultName(c: DbConnection): string {
  if (c.kind === "sqlite") return path.basename(c.file ?? "database.db");
  if (c.url) {
    try {
      const u = new URL(c.url);
      return `${u.hostname}${u.pathname && u.pathname !== "/" ? u.pathname : ""}`;
    } catch {
      /* lanjut */
    }
  }
  return `${c.host ?? "localhost"}${c.database ? "/" + c.database : ""}`;
}

export async function removeConnection(ctx: Ctx, id: string) {
  writeConnections(ctx, listConnections(ctx).filter((c) => c.id !== id));
  setSecret(ctx, secretKey(id), null);
  await closeDriver(id);
  fs.rmSync(historyFile(ctx, id), { force: true });
}

const drivers = new Map<string, Promise<Driver>>();

async function closeDriver(id: string) {
  const d = drivers.get(id);
  drivers.delete(id);
  if (d) await d.then((x) => x.close()).catch(() => {});
}

export async function closeAll() {
  await Promise.all([...drivers.keys()].map(closeDriver));
}

/** URL lengkap (dengan password) untuk driver berbasis URL. */
function fullUrl(c: DbConnection, password: string | null): string {
  const scheme = c.kind === "postgres" ? "postgresql" : c.kind === "mongodb" ? "mongodb" : c.kind;
  const raw = c.url || `${scheme}://${c.host || "localhost"}:${c.port || DEFAULT_PORT[c.kind]}/${c.kind === "redis" ? "" : c.database ?? ""}`;
  try {
    const u = new URL(raw);
    if (!c.url && c.user) u.username = c.user;
    if (password) u.password = password;
    return u.toString();
  } catch {
    if (c.url && password) {
      const m = MULTI_HOST_USER_RE.exec(c.url);
      if (m) return `${m[1]}:${encodeURIComponent(password)}${m[2]}`;
    }
    return raw;
  }
}

export function postgresSslConfig(c: Pick<DbConnection, "ssl" | "sslVerify" | "sslCa">): { rejectUnauthorized: boolean; ca?: string } | undefined {
  if (!c.ssl) return undefined;
  const rejectUnauthorized = c.sslVerify !== false;
  let ca: string | undefined;
  if (c.sslCa?.trim()) {
    ca = c.sslCa.trim().startsWith("-----BEGIN ") ? c.sslCa : fs.readFileSync(c.sslCa, "utf8");
  }
  return { rejectUnauthorized, ...(ca ? { ca } : {}) };
}

async function makeDriver(ctx: Ctx, c: DbConnection, opts?: { password?: string | null; onError?: (err: Error) => void }): Promise<Driver> {
  const pw = opts?.password !== undefined ? opts.password : getSecret(ctx, secretKey(c.id));
  const ro = !!c.readOnly;
  const onError = opts?.onError;
  switch (c.kind) {
    case "postgres": {
      const { postgresDriver } = await import("./drivers/postgres");
      const conf = c.url ? { connectionString: fullUrl(c, pw) } : { host: c.host || "localhost", port: c.port || 5432, user: c.user, password: pw ?? undefined, database: c.database };
      const ssl = postgresSslConfig(c);
      return postgresDriver({ ...conf, ...(ssl ? { ssl } : {}) }, ro, onError);
    }
    case "mysql": {
      const { mysqlDriver } = await import("./drivers/mysql");
      const db = c.database || extractDbFromUrl(c.url);
      const conf = c.url
        ? { uri: fullUrl(c, pw), ...(db ? { database: db } : {}) }
        : { host: c.host || "localhost", port: c.port || 3306, user: c.user, password: pw ?? undefined, database: c.database };
      const ssl = postgresSslConfig(c);
      return mysqlDriver({ ...conf, ...(ssl ? { ssl } : {}) }, ro, onError);
    }
    case "sqlite": {
      const { sqliteDriver } = await import("./drivers/sqlite");
      if (!c.file) throw new Error("Berkas SQLite belum dipilih.");
      return sqliteDriver(c.file, ro);
    }
    case "mongodb": {
      const { mongoDriver } = await import("./drivers/mongo");
      const url = fullUrl(c, pw);
      const db = c.database || extractDbFromUrl(url);
      return mongoDriver(url, db, ro);
    }
    case "redis": {
      const { redisDriver } = await import("./drivers/redis");
      const n = c.database && /^\d+$/.test(c.database) ? Number(c.database) : undefined;
      return redisDriver(fullUrl(c, pw), n, ro, onError);
    }
  }
}

function connection(ctx: Ctx, id: string): DbConnection {
  const c = listConnections(ctx).find((x) => x.id === id);
  if (!c) throw new Error("Koneksi tidak ditemukan.");
  return c;
}

async function driverFor(ctx: Ctx, id: string): Promise<Driver> {
  let d = drivers.get(id);
  if (!d) {
    const conn = connection(ctx, id);
    let evicted = false;
    const onError = (err: Error) => {
      if (evicted) return;
      evicted = true;
      const cur = drivers.get(id);
      if (cur && cur === d) {
        drivers.delete(id);
        void cur.then((drv) => drv.close()).catch(() => {});
      }
      const message = String(err?.message ?? err);
      console.warn(`[db] connection ${id} error:`, message);
      ctx.emit?.("db-error", { id, name: conn.name, message });
    };
    d = makeDriver(ctx, conn, { onError });
    drivers.set(id, d);
    d.catch(() => {
      if (drivers.get(id) === d) drivers.delete(id);
    });
  }
  return d;
}

/** Uji profil (tersimpan atau belum) tanpa menyimpannya; kembalikan versi server. */
function urlOriginKey(raw?: string | null): string {
  if (!raw) return "";
  try {
    const u = new URL(raw);
    return `${u.protocol}//${u.host}${u.pathname}`;
  } catch {
    return raw;
  }
}

export async function testConnection(ctx: Ctx, input: Partial<DbConnection> & { password?: string }): Promise<string> {
  const base = input.id ? listConnections(ctx).find((c) => c.id === input.id) : undefined;
  let c = { ...base, ...input, id: input.id ?? "__test__" } as DbConnection;
  const hostChanged = !!base && (
    (input.host !== undefined && input.host !== base.host) ||
    (input.port !== undefined && input.port !== base.port) ||
    (input.url !== undefined && urlOriginKey(input.url) !== urlOriginKey(base.url))
  );
  let pw = input.password ?? (base && !hostChanged ? getSecret(ctx, secretKey(base.id)) : null);
  if (c.url) {
    const s = splitUrlPassword(c.url);
    c = { ...c, url: s.url };
    if (s.password && !input.password) pw = s.password;
  }
  if (c.kind === "sqlite" && !c.file && c.url) c.file = c.url.replace(/^(file|sqlite):(\/\/)?/i, "");
  const d = await makeDriver(ctx, c, { password: pw ?? null, onError: () => {} });
  try {
    return await d.version();
  } finally {
    await d.close().catch(() => {});
  }
}

export async function disconnect(id: string) {
  await closeDriver(id);
}

export const isConnected = (id: string) => drivers.has(id);

export async function schema(ctx: Ctx, id: string): Promise<DbSchema[]> {
  return (await driverFor(ctx, id)).schema();
}

const riskFor = async (kind: DbKind, text: string): Promise<string | null> => {
  if (kind === "mongodb") return (await import("./drivers/mongo")).mongoRisk(text);
  if (kind === "redis") return (await import("./drivers/redis")).redisRisk(text);
  return riskOf(text, kind as SqlDialect);
};

export const isWriteFor = async (kind: DbKind, text: string): Promise<boolean> => {
  if (kind === "mongodb") return (await import("./drivers/mongo")).mongoIsWrite(text);
  if (kind === "redis") return (await import("./drivers/redis")).redisIsWrite(text);
  return isWrite(text, kind as SqlDialect);
};

export class NeedsConfirm extends Error {
  constructor(public reason: string) {
    super(`CONFIRM:${reason}`);
  }
}

export async function query(ctx: Ctx, id: string, text: string, o: QueryOptions = {}): Promise<QueryResult> {
  const c = connection(ctx, id);
  const t = text.trim();
  if (!t) throw new Error("Query kosong.");
  if (c.readOnly && (await isWriteFor(c.kind, t))) throw new Error("Koneksi read-only: query/perintah yang mengubah data diblokir.");
  const risk = await riskFor(c.kind, t);
  if (risk && !o.confirmed) throw new NeedsConfirm(risk);
  const d = await driverFor(ctx, id);
  const limit = Math.max(1, Math.min(o.limit ?? 1000, 100_000));
  const timeoutMs = Math.max(1000, Math.min(o.timeoutMs ?? 60_000, 3_600_000));
  const t0 = Date.now();
  try {
    const r = await d.query(t, { limit, timeoutMs });
    pushHistory(ctx, id, { text: t, at: t0, ms: r.ms, rows: r.rows.length, ok: true });
    return r;
  } catch (e) {
    pushHistory(ctx, id, { text: t, at: t0, ms: Date.now() - t0, ok: false, error: String((e as Error).message ?? e).slice(0, 300) });
    throw e;
  }
}

export async function cancel(id: string) {
  const d = drivers.get(id);
  if (d) await (await d).cancel();
}

type Dialect = "postgres" | "mysql" | "sqlite";
const dialectOf = (c: DbConnection): Dialect => {
  if (c.kind === "postgres" || c.kind === "mysql" || c.kind === "sqlite") return c.kind;
  throw new Error("Hanya untuk database SQL.");
};
const qualified = (d: Dialect, schemaName: string | null, table: string) => (schemaName && d !== "sqlite" ? `${quoteIdent(d, schemaName)}.${quoteIdent(d, table)}` : quoteIdent(d, table));

export interface BrowseOptions {
  schema: string | null;
  table: string;
  offset?: number;
  limit?: number;
  orderBy?: string | null;
  desc?: boolean;
  /** Filter sederhana per kolom: nilai dicocokkan sebagai teks (LIKE %v%). */
  filters?: Record<string, string>;
}

/** SELECT halaman tabel (identifier dikutip, nilai filter sebagai parameter). */
export function buildBrowse(d: Dialect, o: BrowseOptions): { sql: string; params: unknown[]; countSql: string } {
  const params: unknown[] = [];
  const where = Object.entries(o.filters ?? {})
    .filter(([, v]) => v !== "")
    .map(([k, v]) => {
      params.push(`%${v}%`);
      const col = quoteIdent(d, k);
      const asText = d === "postgres" ? `${col}::text` : d === "mysql" ? `CAST(${col} AS CHAR)` : `CAST(${col} AS TEXT)`;
      return `${asText} LIKE ${placeholder(d, params.length - 1)}`;
    });
  const from = qualified(d, o.schema, o.table) + (where.length ? ` WHERE ${where.join(" AND ")}` : "");
  const order = o.orderBy ? ` ORDER BY ${quoteIdent(d, o.orderBy)} ${o.desc ? "DESC" : "ASC"}` : "";
  const limit = Math.max(1, Math.min(o.limit ?? 200, 5000));
  const offset = Math.max(0, o.offset ?? 0);
  return { sql: `SELECT * FROM ${from}${order} LIMIT ${limit} OFFSET ${offset}`, params, countSql: `SELECT COUNT(*) FROM ${from}` };
}

export async function browse(ctx: Ctx, id: string, o: BrowseOptions): Promise<QueryResult & { total: number | null }> {
  const c = connection(ctx, id);
  const d = await driverFor(ctx, id);
  if (c.kind === "mongodb") {
    // Angka dari renderer dipaksa jadi bilangan bulat sebelum masuk teks perintah.
    const skip = Math.max(0, Math.floor(Number(o.offset) || 0));
    const lim = Math.max(1, Math.min(Math.floor(Number(o.limit) || 200), 5000));
    const r = await d.query(`db.getCollection(${JSON.stringify(o.table)}).find({}).skip(${skip}).limit(${lim})`, { limit: lim, timeoutMs: 30_000 });
    const n = await d.query(`db.getCollection(${JSON.stringify(o.table)}).countDocuments({})`, { limit: 1, timeoutMs: 30_000 }).catch(() => null);
    return { ...r, total: n ? Number(n.rows[0]?.[0]) : null };
  }
  if (c.kind === "redis") return { ...(await d.query(`@key ${o.table}`, { limit: o.limit ?? 500, timeoutMs: 30_000 })), total: null };
  const dialect = dialectOf(c);
  const b = buildBrowse(dialect, o);
  const r = await d.browse!(b.sql, b.params);
  const total = await d.browse!(b.countSql, b.params).then((x) => Number(x.rows[0]?.[0])).catch(() => null);
  return { ...r, total: Number.isFinite(total) ? total : null };
}

export interface RowEdit {
  schema: string | null;
  table: string;
  /** Nilai kolom PK baris yang diubah/dihapus. */
  key: Record<string, unknown>;
  /** UPDATE: kolom → nilai baru. INSERT: semua kolom yang diisi. */
  values?: Record<string, unknown>;
  op: "update" | "insert" | "delete";
}

function validateEditValue(v: unknown, role: "kunci" | "nilai"): void {
  if (isTruncatedBlobDisplay(v)) {
    throw new Error(`Data biner (BLOB) terpotong tidak dapat dipakai sebagai ${role} edit.`);
  }
}

export function buildEdit(d: Dialect, e: RowEdit): { sql: string; params: unknown[] } {
  const params: unknown[] = [];
  const p = (v: unknown) => {
    params.push(v);
    return placeholder(d, params.length - 1);
  };
  const t = qualified(d, e.schema, e.table);
  const keyCols = Object.keys(e.key);
  if (e.op !== "insert" && !keyCols.length) throw new Error("Tabel tanpa primary key tidak bisa diedit dari grid.");
  for (const k of keyCols) validateEditValue(e.key[k], "kunci");
  for (const [, v] of Object.entries(e.values ?? {})) validateEditValue(v, "nilai");
  const where = () => keyCols.map((k) => (e.key[k] === null ? `${quoteIdent(d, k)} IS NULL` : `${quoteIdent(d, k)} = ${p(e.key[k])}`)).join(" AND ");
  if (e.op === "update") {
    const sets = Object.entries(e.values ?? {}).map(([k, v]) => `${quoteIdent(d, k)} = ${p(v)}`);
    if (!sets.length) throw new Error("Tidak ada perubahan.");
    return { sql: `UPDATE ${t} SET ${sets.join(", ")} WHERE ${where()}`, params };
  }
  if (e.op === "delete") return { sql: `DELETE FROM ${t} WHERE ${where()}`, params };
  const cols = Object.keys(e.values ?? {});
  if (!cols.length) return { sql: d === "mysql" ? `INSERT INTO ${t} () VALUES ()` : `INSERT INTO ${t} DEFAULT VALUES`, params };
  return { sql: `INSERT INTO ${t} (${cols.map((k) => quoteIdent(d, k)).join(", ")}) VALUES (${cols.map((k) => p(e.values![k])).join(", ")})`, params };
}

async function normalizeBinaryEdit(driver: Driver, e: RowEdit): Promise<RowEdit> {
  const hasHexCandidate =
    Object.values(e.key).some((v) => typeof v === "string" && v.startsWith("\\x")) ||
    Object.values(e.values ?? {}).some((v) => typeof v === "string" && v.startsWith("\\x"));
  if (!hasHexCandidate) return e;

  const schemas = await driver.schema().catch(() => []);
  const table = schemas
    .find((s) => (e.schema ? s.name === e.schema : true))
    ?.tables.find((t) => t.name === e.table)
    ?? schemas.flatMap((s) => s.tables).find((t) => t.name === e.table);
  if (!table) return e;

  const colTypes = new Map(table.columns.map((c) => [c.name, c.type]));
  const mapRecord = (rec: Record<string, unknown>, role: "kunci" | "nilai") => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rec)) {
      validateEditValue(v, role);
      if (typeof v === "string" && isBinaryColumnType(colTypes.get(k))) {
        const decoded = decodeHexBlobDisplay(v);
        if (!decoded) {
          throw new Error(`Kolom biner '${k}' membutuhkan nilai heksadesimal valid (\\x...) atau data mentah.`);
        }
        out[k] = decoded;
      } else {
        out[k] = v;
      }
    }
    return out;
  };

  return {
    ...e,
    key: mapRecord(e.key, "kunci"),
    ...(e.values ? { values: mapRecord(e.values, "nilai") } : {}),
  };
}

export async function editRow(ctx: Ctx, id: string, e: RowEdit): Promise<{ affected: number }> {
  const c = connection(ctx, id);
  if (c.readOnly) throw new Error("Koneksi read-only.");
  const dialect = dialectOf(c);
  // Validasi awal sebelum menyentuh driver agar BLOB terpotong langsung ditolak.
  buildEdit(dialect, e);
  const driver = await driverFor(ctx, id);
  const normalized = await normalizeBinaryEdit(driver, e);
  const b = buildEdit(dialect, normalized);
  const maxAffected = e.op === "insert" ? undefined : 1;
  try {
    let r: { affected: number };
    if (driver.execTx) {
      r = await driver.execTx(b.sql, b.params, { maxAffected });
    } else {
      await driver.exec("BEGIN", []);
      let rolledBack = false;
      try {
        r = await driver.exec(b.sql, b.params);
        if (maxAffected !== undefined && r.affected > maxAffected) {
          await driver.exec("ROLLBACK", []).catch(() => {});
          rolledBack = true;
          throw new Error(`Peringatan: ${r.affected} baris terpengaruh (PK tidak unik?). Perubahan dibatalkan.`);
        }
        if (maxAffected !== undefined && r.affected === 0) {
          await driver.exec("ROLLBACK", []).catch(() => {});
          rolledBack = true;
          r = { affected: 0 };
        } else {
          await driver.exec("COMMIT", []);
        }
      } catch (err) {
        if (!rolledBack) await driver.exec("ROLLBACK", []).catch(() => {});
        throw err;
      }
    }
    pushHistory(ctx, id, { text: b.sql, at: Date.now(), ms: 0, rows: r.affected, ok: true });
    return r;
  } catch (err) {
    pushHistory(ctx, id, { text: b.sql, at: Date.now(), ms: 0, ok: false, error: String((err as Error).message ?? err).slice(0, 300) });
    throw err;
  }
}

const csvCell = (v: unknown) => {
  if (v === null || v === undefined) return "";
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

function uniqueColumnNames(columns: { name: string }[]): string[] {
  const used = new Set<string>();
  const counts = new Map<string, number>();
  return columns.map((c, idx) => {
    const base = c.name || `col_${idx + 1}`;
    if (!used.has(base)) {
      used.add(base);
      counts.set(base, 1);
      return base;
    }
    let n = (counts.get(base) ?? 1) + 1;
    let candidate = `${base}_${n}`;
    while (used.has(candidate)) {
      n++;
      candidate = `${base}_${n}`;
    }
    counts.set(base, n);
    used.add(candidate);
    return candidate;
  });
}

export function toCsv(r: Pick<QueryResult, "columns" | "rows">): string {
  return [r.columns.map((c) => csvCell(c.name)).join(","), ...r.rows.map((row) => row.map(csvCell).join(","))].join("\n") + "\n";
}

export function toJson(r: Pick<QueryResult, "columns" | "rows">): string {
  const names = uniqueColumnNames(r.columns);
  return JSON.stringify(r.rows.map((row) => Object.fromEntries(names.map((name, i) => [name, row[i]]))), null, 2) + "\n";
}

async function writeChunk(ws: fs.WriteStream, chunk: string): Promise<void> {
  if (ws.errored) throw ws.errored;
  if (ws.destroyed || ws.closed) throw new Error("Stream ekspor telah ditutup.");
  if (!ws.write(chunk)) {
    await new Promise<void>((res, rej) => {
      const cleanup = () => {
        ws.off("drain", onDrain);
        ws.off("error", onErr);
        ws.off("close", onClose);
      };
      const onDrain = () => {
        cleanup();
        res();
      };
      const onErr = (e: Error) => {
        cleanup();
        rej(e);
      };
      const onClose = () => {
        cleanup();
        rej(ws.errored ?? new Error("Stream ekspor ditutup sebelum selesai."));
      };
      ws.once("drain", onDrain);
      ws.once("error", onErr);
      ws.once("close", onClose);
    });
  }
}

const EXPORT_MAX_ROWS = 1_000_000;
const EXPORT_BATCH_SIZE = 2_000;

/** Jalankan query lagi tanpa batas tampilan (maks 1 juta baris) dan tulis ke berkas secara streaming bertahap. */
export async function exportQuery(ctx: Ctx, id: string, text: string, format: "csv" | "json", target: string): Promise<{ rows: number }> {
  const c = connection(ctx, id);
  // Ekspor menjalankan query tanpa konfirmasi: perintah tulis MongoDB/Redis juga ditolak, bukan hanya SQL.
  const writes = await isWriteFor(c.kind, text);
  if (writes) throw new Error("Ekspor hanya untuk query baca.");
  ensureCleanPath(target);
  const drv = await driverFor(ctx, id);
  const ws = fs.createWriteStream(target, { encoding: "utf8" });
  const done = new Promise<void>((res, rej) => {
    ws.once("finish", res);
    ws.once("error", rej);
  });
  // Attach rejection handler early so stream open/write errors before `await done` never trigger UnhandledPromiseRejection.
  done.catch(() => {});
  let totalRows = 0;
  let wroteHeader = false;
  let jsonNames: string[] = [];
  let colsSeen: QueryColumn[] = [];

  const writeBatch = async (columns: QueryColumn[], rows: unknown[][]) => {
    if (columns.length && !colsSeen.length) colsSeen = columns;
    if (format === "csv") {
      if (!wroteHeader && colsSeen.length) {
        await writeChunk(ws, colsSeen.map((col) => csvCell(col.name)).join(",") + "\n");
        wroteHeader = true;
      }
      for (const row of rows) {
        await writeChunk(ws, row.map(csvCell).join(",") + "\n");
        totalRows++;
      }
    } else {
      if (!wroteHeader && colsSeen.length) {
        jsonNames = uniqueColumnNames(colsSeen);
        wroteHeader = true;
      }
      for (const row of rows) {
        if (totalRows === 0) await writeChunk(ws, "[\n");
        const obj = Object.fromEntries(jsonNames.map((name, i) => [name, row[i]]));
        const entry = JSON.stringify(obj, null, 2).replace(/^/gm, "  ");
        await writeChunk(ws, (totalRows > 0 ? ",\n" : "") + entry);
        totalRows++;
      }
    }
  };

  try {
    if (drv.queryStream) {
      const res = await drv.queryStream(
        text,
        { limit: EXPORT_MAX_ROWS, batchSize: EXPORT_BATCH_SIZE, timeoutMs: 600_000 },
        (batch) => writeBatch(batch.columns, batch.rows)
      );
      if (res.columns.length && !colsSeen.length) colsSeen = res.columns;
    } else {
      const r = await drv.query(text, { limit: EXPORT_MAX_ROWS, timeoutMs: 600_000 });
      await writeBatch(r.columns, r.rows);
    }
    if (format === "csv") {
      if (!wroteHeader) await writeChunk(ws, colsSeen.map((col) => csvCell(col.name)).join(",") + "\n");
    } else {
      await writeChunk(ws, totalRows === 0 ? "[]\n" : "\n]\n");
    }
    ws.end();
    await done;
  } catch (e) {
    const closed = ws.closed
      ? Promise.resolve()
      : new Promise<void>((r) => {
          ws.once("close", r);
          setTimeout(r, 200).unref?.();
        });
    ws.destroy();
    await closed;
    await fs.promises.unlink(target).catch(() => {});
    throw e;
  }
  return { rows: totalRows };
}

export interface HistoryEntry {
  text: string;
  at: number;
  ms: number;
  rows?: number;
  ok: boolean;
  error?: string;
}

export function history(ctx: Ctx, id: string): HistoryEntry[] {
  try {
    return JSON.parse(fs.readFileSync(historyFile(ctx, id), "utf8")) as HistoryEntry[];
  } catch {
    return [];
  }
}

const DB_HISTORY_SECRET_PATTERNS: RegExp[] = [
  /\b(PASSWORD|IDENTIFIED\s+BY|PASSWD)\s*(=|\s)\s*'[^']*'/gi,
  /\bAUTH\s+(?:\S+\s+)?\S+/gi,
  /\b(?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{20,}|Bearer\s+[A-Za-z0-9._~+/-]{16,}=*|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g,
  /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|rediss?):\/\/[^\s:@/]+:[^\s@/]+@[^\s/]+/gi,
];

function redactDbHistoryText(raw: string): string {
  let out = raw;
  for (const re of DB_HISTORY_SECRET_PATTERNS) {
    out = out.replace(re, (_m, kw, sep) => (kw ? `${kw}${sep ?? " "}'[REDACTED]'` : "[REDACTED]"));
  }
  return out;
}

function pushHistory(ctx: Ctx, id: string, e: HistoryEntry) {
  try {
    const clean: HistoryEntry = {
      ...e,
      text: redactDbHistoryText(e.text),
      ...(e.error ? { error: redactDbHistoryText(e.error) } : {}),
    };
    const list = [clean, ...history(ctx, id).filter((x) => x.text !== clean.text)].slice(0, 200);
    fs.mkdirSync(path.dirname(historyFile(ctx, id)), { recursive: true, mode: 0o700 });
    fs.writeFileSync(historyFile(ctx, id), JSON.stringify(list), { encoding: "utf8", mode: 0o600 });
  } catch {
    /* riwayat opsional */
  }
}

/** Skema ringkas (tanpa data) untuk prompt AI / konteks agen. */
export function schemaText(kind: DbKind, schemas: DbSchema[], max = 12_000): string {
  const lines: string[] = [`-- ${kind}`];
  for (const s of schemas) {
    for (const t of s.tables) {
      if (kind === "redis") {
        lines.push(`${t.name} (${t.detail ?? "?"})`);
        continue;
      }
      const cols = t.columns.map((c) => `${c.name} ${c.type}${c.pk ? " PK" : ""}${c.nullable ? "" : " NOT NULL"}`).join(", ");
      const fks = t.fks.map((f) => ` FK(${f.columns.join(",")})→${f.refTable}(${f.refColumns.join(",")})`).join("");
      lines.push(`${s.name ? s.name + "." : ""}${t.name}${t.kind === "view" ? " [view]" : ""}(${cols})${fks}`);
    }
    if (lines.join("\n").length > max) break;
  }
  const out = lines.join("\n");
  return out.length > max ? out.slice(0, max) + "\n-- (dipotong)" : out;
}
