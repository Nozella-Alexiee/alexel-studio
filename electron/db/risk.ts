// Deteksi query berisiko yang butuh konfirmasi, dan query yang menulis (diblok di mode read-only).
// Dipakai main process (penegakan) dan renderer (dialog) supaya aturannya satu.

export type SqlDialect = "postgres" | "mysql" | "sqlite";

interface ScannedStmt {
  raw: string;
  stripped: string;
}

/**
 * Pindai skrip SQL sekaligus menjadi statement mentah dan versi tanpa komentar/literal string.
 * Menangani komentar `--` & `/* * /`, escape `\'` (MySQL & Postgres `E'...'`), dollar-quoting
 * PostgreSQL (`$$...$$` / `$tag$...$tag$`), serta penggandaan kutip `''` / `""`.
 */
function scanSql(sql: string, backslashEscape: boolean, allowDollarQuote: boolean): ScannedStmt[] {
  const out: ScannedStmt[] = [];
  let cur = "";
  let stripped = "";
  const flush = () => {
    const raw = cur.trim();
    if (raw) out.push({ raw, stripped: stripped.trim() });
    cur = "";
    stripped = "";
  };
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    const n = sql[i + 1];
    // Komentar baris: -- ...
    if (c === "-" && n === "-") {
      const e = sql.indexOf("\n", i);
      const end = e < 0 ? sql.length : e;
      cur += sql.slice(i, end);
      stripped += " ";
      i = end - 1;
      continue;
    }
    // Komentar blok: /* ... */ (kecuali komentar bersyarat MySQL /*! ... */ yang tetap dieksekusi)
    if (c === "/" && n === "*") {
      if (sql[i + 2] === "!") {
        const m = /^\/\*!\d*/.exec(sql.slice(i));
        const headLen = m ? m[0].length : 3;
        cur += sql.slice(i, i + headLen);
        stripped += " ";
        i += headLen - 1;
        continue;
      }
      const e = sql.indexOf("*/", i + 2);
      const end = e < 0 ? sql.length : e + 2;
      cur += sql.slice(i, end);
      stripped += " ";
      i = end - 1;
      continue;
    }
    if (c === "*" && n === "/") {
      cur += "*/";
      stripped += " ";
      i++;
      continue;
    }
    // PostgreSQL dollar-quoting: $$...$$ atau $tag$...$tag$ (hanya bila tag penutup ditemukan & bukan MySQL/SQLite)
    if (allowDollarQuote && c === "$") {
      const m = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      if (m) {
        const tag = m[0];
        const close = sql.indexOf(tag, i + tag.length);
        if (close >= 0) {
          const end = close + tag.length;
          cur += sql.slice(i, end);
          stripped += "''";
          i = end - 1;
          continue;
        }
      }
    }
    // String kutip tunggal '...' (termasuk E'...' / e'...' di Postgres)
    if (c === "'") {
      const isEscStr = i > 0 && (sql[i - 1] === "E" || sql[i - 1] === "e") && (i === 1 || !/[A-Za-z0-9_$]/.test(sql[i - 2]));
      const esc = isEscStr || backslashEscape;
      let j = i + 1;
      while (j < sql.length) {
        const ch = sql[j];
        if (esc && ch === "\\") {
          j += 2;
          continue;
        }
        if (ch === "'" && sql[j + 1] === "'") {
          j += 2;
          continue;
        }
        if (ch === "'") {
          j++;
          break;
        }
        j++;
      }
      cur += sql.slice(i, j);
      stripped += "''";
      i = j - 1;
      continue;
    }
    // Kutip ganda "..."
    if (c === '"') {
      let j = i + 1;
      while (j < sql.length) {
        const ch = sql[j];
        if (backslashEscape && ch === "\\") {
          j += 2;
          continue;
        }
        if (ch === '"' && sql[j + 1] === '"') {
          j += 2;
          continue;
        }
        if (ch === '"') {
          j++;
          break;
        }
        j++;
      }
      cur += sql.slice(i, j);
      stripped += '""';
      i = j - 1;
      continue;
    }
    // Backtick `...`
    if (c === "`") {
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === "`" && sql[j + 1] === "`") {
          j += 2;
          continue;
        }
        if (sql[j] === "`") {
          j++;
          break;
        }
        j++;
      }
      cur += sql.slice(i, j);
      stripped += "``";
      i = j - 1;
      continue;
    }
    if (c === ";") {
      flush();
      continue;
    }
    cur += c;
    stripped += c;
  }
  flush();
  return out;
}

const useBackslash = (dialect?: SqlDialect) => dialect === "mysql";
const useDollarQuote = (dialect?: SqlDialect) => dialect !== "mysql" && dialect !== "sqlite";

function scanVariants(sql: string, dialect?: SqlDialect): ScannedStmt[][] {
  if (dialect) return [scanSql(sql, useBackslash(dialect), useDollarQuote(dialect))];
  const primary = scanSql(sql, true, true);
  if (sql.includes("\\'")) return [primary, scanSql(sql, false, true)];
  return [primary];
}

/** Buang komentar & isi string supaya kata kunci di dalamnya tidak terhitung. */
export function stripSql(sql: string, dialect?: SqlDialect): string {
  return scanSql(sql, dialect ? useBackslash(dialect) : true, useDollarQuote(dialect))
    .map((s) => s.stripped)
    .join("; ");
}

/** Pecah skrip SQL jadi statement (titik koma di luar string/komentar/dollar-quote). */
export function splitStatements(sql: string, dialect?: SqlDialect): string[] {
  return scanSql(sql, dialect ? useBackslash(dialect) : true, useDollarQuote(dialect)).map((s) => s.raw);
}

/** Pisahkan EXPLAIN [ANALYZE] / EXPLAIN (...) untuk memeriksa apakah query dieksekusi dan apa statement dalamnya. */
function unwrapExplain(s: string): { executes: boolean; inner: string } | null {
  if (!/^EXPLAIN\b/.test(s)) return null;
  let rest = s.slice(7).trim();
  let executes = false;
  if (rest.startsWith("(")) {
    let depth = 0;
    let end = -1;
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === "(") depth++;
      else if (rest[i] === ")" && --depth === 0) {
        end = i;
        break;
      }
    }
    const opts = end >= 0 ? rest.slice(1, end) : rest.slice(1);
    if (/\bANALY[SZ]E\b/.test(opts) && !/\bANALY[SZ]E\s+(?:FALSE|OFF|0)\b/.test(opts)) executes = true;
    rest = end >= 0 ? rest.slice(end + 1).trim() : "";
  } else {
    while (/^(?:ANALY[SZ]E|VERBOSE)\b/.test(rest)) {
      if (/^ANALY[SZ]E\b/.test(rest)) executes = true;
      rest = rest.replace(/^(?:ANALY[SZ]E|VERBOSE)\b\s*/, "");
    }
  }
  return { executes, inner: rest };
}

function norm(s: string): string {
  return s.trim().toUpperCase().replace(/\s+/g, " ");
}

function stmtIsWrite(s: string): boolean {
  const ex = unwrapExplain(s);
  if (ex) return ex.executes && (ex.inner ? stmtIsWrite(ex.inner) : false);
  if (/^SELECT\b/.test(s)) {
    // Postgres `SELECT ... INTO [TEMP|TEMPORARY|UNLOGGED] [TABLE] <table>` and MySQL `SELECT ... INTO OUTFILE/DUMPFILE` mutate state/files,
    // while ignoring column aliases/identifiers named `into` (e.g. `AS into`, `SELECT into FROM t`).
    if (/(?<!\bAS\s)\bINTO\s+(?:OUTFILE|DUMPFILE|(?:(?:TEMP|TEMPORARY|UNLOGGED)\s+)?(?:TABLE\s+)?(?!(?:FROM|WHERE|GROUP|ORDER|HAVING|LIMIT|OFFSET|UNION|INTERSECT|EXCEPT|VALUES|SELECT|AS|END|ELSE|THEN)\b)[A-Z_"])/.test(s)) {
      return true;
    }
    return false;
  }
  if (/^(SHOW|DESCRIBE|DESC|PRAGMA TABLE_INFO|VALUES|TABLE)\b/.test(s)) return false;
  if (/^WITH\b/.test(s)) return /\b(INSERT|UPDATE|DELETE|MERGE)\b/.test(s);
  return true;
}

function stmtRisk(s: string): string | null {
  const ex = unwrapExplain(s);
  if (ex) {
    if (!ex.executes || !ex.inner) return null;
    const innerRisk = stmtRisk(ex.inner);
    if (innerRisk) return innerRisk;
    if (stmtIsWrite(ex.inner)) return "EXPLAIN ANALYZE benar-benar mengeksekusi query tulis ini.";
    return null;
  }
  if (/^DROP\b/.test(s)) return "DROP menghapus objek database secara permanen.";
  if (/^TRUNCATE\b/.test(s)) return "TRUNCATE menghapus semua baris tabel.";
  if (/^ALTER\b/.test(s)) return "ALTER mengubah struktur tabel.";
  if (/^(GRANT|REVOKE)\b/.test(s)) return "Perintah ini mengubah hak akses.";
  if (/^MERGE\b/.test(s)) return "MERGE mengubah atau menghapus baris tabel.";
  if (/^ATTACH\s+DATABASE\b/.test(s)) return "ATTACH DATABASE menautkan berkas database eksternal.";
  if (/^SELECT\b/.test(s) && /\bINTO\s+(?:OUTFILE|DUMPFILE)\b/.test(s)) return "SELECT INTO OUTFILE/DUMPFILE menulis berkas di server database.";
  if (/^DELETE\b/.test(s) && !/\bWHERE\b/.test(s)) return "DELETE tanpa WHERE menghapus semua baris.";
  if (/^UPDATE\b/.test(s) && !/\bWHERE\b/.test(s)) return "UPDATE tanpa WHERE mengubah semua baris.";
  if (/^REPLACE\s+INTO\b/.test(s)) return "REPLACE INTO dapat menghapus dan mengganti baris yang sudah ada.";
  if (/^COPY\b/.test(s) && /\b(?:FROM|TO)\b/.test(s)) return /\bPROGRAM\b/.test(s) ? "COPY ... PROGRAM mengeksekusi perintah sistem di server database." : "COPY membaca atau menulis berkas melalui server database.";
  if (/^(?:CALL|EXEC|EXECUTE)\b/.test(s)) return "Pemanggilan prosedur tersimpan (CALL/EXEC) dapat mengubah data atau menjalankan kode.";
  if (/^WITH\b/.test(s) && /\b(INSERT|UPDATE|DELETE|MERGE)\b/.test(s)) return "CTE menjalankan perintah tulis (INSERT/UPDATE/DELETE/MERGE).";
  if (/^DO\b/.test(s)) return "Blok DO menjalankan skrip yang dapat mengubah database.";
  return null;
}

/** Alasan query perlu konfirmasi, atau null. */
export function riskOf(sql: string, dialect?: SqlDialect): string | null {
  for (const variant of scanVariants(sql, dialect)) {
    for (const st of variant) {
      const r = stmtRisk(norm(st.stripped));
      if (r) return r;
    }
  }
  return null;
}

/** Query mengubah data/struktur (bukan baca saja). */
export function isWrite(sql: string, dialect?: SqlDialect): boolean {
  return scanVariants(sql, dialect).some((variant) => variant.some((st) => stmtIsWrite(norm(st.stripped))));
}

/** Statement pertama adalah query baca (hasilnya tabel). */
export const isReadQuery = (sql: string, dialect?: SqlDialect) => !isWrite(sql, dialect);
