// Antarmuka driver database dan helper bersama (serialisasi nilai, kutip identifier).

import type { DbSchema, QueryColumn, QueryResult } from "./types";

export interface QueryStreamBatch {
  columns: QueryColumn[];
  rows: unknown[][];
}

export interface Driver {
  /** Versi server (dipakai "Uji koneksi"). */
  version(): Promise<string>;
  schema(): Promise<DbSchema[]>;
  /** Jalankan teks query (bisa beberapa statement; hasil statement terakhir). */
  query(text: string, o: { limit: number; timeoutMs: number }): Promise<QueryResult>;
  /** Jalankan query baca secara bertahap (batch cursor) agar ekspor besar tidak memuat semua baris ke RAM. */
  queryStream?(
    text: string,
    o: { limit: number; batchSize: number; timeoutMs: number },
    onBatch: (batch: QueryStreamBatch) => Promise<void> | void
  ): Promise<{ columns: QueryColumn[]; rowCount: number; truncated: boolean }>;
  /** Statement berparameter (dipakai edit sel / tambah / hapus baris). */
  exec(sql: string, params: unknown[]): Promise<{ affected: number }>;
  /** Jalankan mutasi dalam satu transaksi atomik; rollback otomatis bila error atau melebihi `maxAffected`. */
  execTx?(sql: string, params: unknown[], opts?: { maxAffected?: number }): Promise<{ affected: number }>;
  /** SELECT berparameter (halaman tabel); hanya driver SQL. */
  browse?(sql: string, params: unknown[]): Promise<QueryResult>;
  cancel(): Promise<void>;
  close(): Promise<void>;
}

/** Nilai dari driver → nilai yang aman dikirim lewat IPC & ditampilkan di grid. */
export function cell(v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (typeof v === "bigint") return v.toString();
  if (v instanceof Date) return isNaN(v.getTime()) ? String(v) : v.toISOString();
  if (Buffer.isBuffer(v) || v instanceof Uint8Array) {
    const b = Buffer.from(v as Uint8Array);
    return b.length > 64 ? `\\x${b.subarray(0, 64).toString("hex")}… (${b.length} B)` : `\\x${b.toString("hex")}`;
  }
  if (typeof v === "object") {
    try {
      return JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x));
    } catch {
      return String(v);
    }
  }
  return v;
}

export const TRUNCATED_BLOB_RE = /^\\x[0-9a-fA-F]*… \(\d+ B\)$/;
export const HEX_BLOB_RE = /^\\x([0-9a-fA-F]{2})*$/;

export function isTruncatedBlobDisplay(v: unknown): boolean {
  return typeof v === "string" && TRUNCATED_BLOB_RE.test(v);
}

export function decodeHexBlobDisplay(v: string): Buffer | null {
  if (!HEX_BLOB_RE.test(v)) return null;
  return v.length <= 2 ? Buffer.alloc(0) : Buffer.from(v.slice(2), "hex");
}

export function isBinaryColumnType(typeName?: string | null): boolean {
  if (!typeName) return false;
  return /\b(blob|bytea|binary|varbinary|tinyblob|mediumblob|longblob|raw)\b/i.test(typeName);
}

export const quoteIdent = (dialect: "postgres" | "mysql" | "sqlite", name: string) =>
  dialect === "mysql" ? `\`${name.replace(/`/g, "``")}\`` : `"${name.replace(/"/g, '""')}"`;

export const placeholder = (dialect: "postgres" | "mysql" | "sqlite", i: number) => (dialect === "postgres" ? `$${i + 1}` : "?");

/** Jalankan janji dengan batas waktu; `onTimeout` dipanggil (mis. batalkan query) sebelum gagal. */
export async function withTimeout<T>(p: Promise<T>, ms: number, onTimeout: () => Promise<void> | void): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const t = new Promise<never>((_r, rej) => {
    timer = setTimeout(() => {
      void Promise.resolve(onTimeout()).catch(() => {});
      rej(new Error(`Query dihentikan: melewati batas waktu ${Math.round(ms / 1000)} detik.`));
    }, ms);
  });
  try {
    return await Promise.race([p, t]);
  } finally {
    clearTimeout(timer);
  }
}
