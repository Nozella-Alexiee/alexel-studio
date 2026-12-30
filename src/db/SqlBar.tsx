// Bilah di atas berkas query (.sql, .mongodb, .redis): pilih koneksi, Jalankan (Mod+Enter = statement di
// kursor atau seleksi), dan autocomplete nama tabel/kolom dari skema koneksi terpilih.

import { Database, Play, Square } from "lucide-react";
import { useEffect } from "react";
import { openSideView } from "../app/actions";
import { IconButton } from "../components/ui";
import * as docs from "../editor/documents";
import { getState } from "../state/store";
import { tl } from "../i18n";
import { clearSqlSchema, kindHint, setSqlSchema, statementAt } from "./sqlText";
import { cancelQuery, connById, isSql, loadSchema, refreshConns, runQuery, setFileConn, useDb } from "./state";

/** Jalankan statement di kursor/seleksi berkas di grup ini. */
export function runFileQuery(path: string, group: number) {
  const id = useDb.getState().fileConn[path];
  const c = id ? connById(id) : undefined;
  if (!c) return false;
  const full = docs.currentText(path);
  if (full == null) return false;
  const sel = docs.selectionText(group);
  const text = sel ? sel : statementAt(full, docs.cursorOffset(group), c.kind);
  if (text.trim()) void runQuery(c.id, text.trim());
  return true;
}

export function SqlBar({ path, group }: { path: string; group: number }) {
  const conns = useDb((s) => s.conns);
  const sel = useDb((s) => s.fileConn[path]);
  const schemas = useDb((s) => (sel ? s.schemas[sel] : undefined));
  const running = useDb((s) => s.results.some((r) => r.running && r.connId === sel));
  const hint = kindHint(path);
  const usable = conns.filter((c) => (hint ? c.kind === hint : isSql(c.kind)));
  const conn = sel ? conns.find((c) => c.id === sel) : undefined;

  useEffect(() => {
    if (!useDb.getState().conns.length) void refreshConns();
  }, []);
  // Pilih otomatis bila hanya ada satu koneksi yang cocok.
  const onlyId = usable.length === 1 ? usable[0].id : null;
  useEffect(() => {
    if (!sel && onlyId) setFileConn(path, onlyId);
  }, [sel, onlyId, path]);
  useEffect(() => {
    if (sel) void loadSchema(sel);
  }, [sel]);
  const connId = conn?.id;
  const connKind = conn?.kind;
  useEffect(() => {
    if (!connId || !connKind || !isSql(connKind)) {
      clearSqlSchema(path);
      return;
    }
    setSqlSchema(path, connKind, schemas);
  }, [connId, connKind, schemas, path]);
  useEffect(() => () => clearSqlSchema(path), [path]);

  // Mod+Enter in this file editor (capture phase: before Monaco keybindings).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return;
      if (!docs.hasEditorFocus(group) || docs.shownPath(group) !== path) return;
      if (runFileQuery(path, group)) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [path, group]);

  return (
    <div className="db-sqlbar">
      <Database size={12} aria-hidden />
      <select
        className="input select"
        value={sel ?? ""}
        aria-label={tl("Koneksi untuk berkas ini")}
        onChange={(e) => {
          if (e.target.value === "__new") {
            useDb.setState({ editing: {} });
            openSideView("db");
            return;
          }
          setFileConn(path, e.target.value);
        }}
      >
        <option value="">{tl("Pilih koneksi…")}</option>
        {usable.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
            {c.env === "prod" ? ` (${tl("produksi")})` : ""}
          </option>
        ))}
        <option value="__new">{tl("+ Koneksi baru…")}</option>
      </select>
      {conn?.env === "prod" && <span className="db-env db-env-prod">{tl("produksi")}</span>}
      <button className="btn btn-sm" onClick={() => runFileQuery(path, group)} disabled={!conn} title={tl("Jalankan statement di kursor / seleksi (Mod+Enter)")}>
        <Play size={11} /> {tl("Jalankan")}
      </button>
      {running && conn && (
        <IconButton label={tl("Batalkan query")} onClick={() => void cancelQuery(conn.id)}>
          <Square size={11} />
        </IconButton>
      )}
      <span className="hint db-sqlbar-hint">{conn ? `Mod+Enter` : getState().root ? tl("Hubungkan berkas ini ke database untuk menjalankan query") : ""}</span>
    </div>
  );
}
