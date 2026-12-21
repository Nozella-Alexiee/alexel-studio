// Snippet Manager Modal: list/filter/add/edit/delete user snippets across languages
// plus JSON import/export, stored in settings.userSnippets.

import { Plus, Trash2, X, Download, Upload } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { create } from "zustand";
import * as A from "../app/actions";
import { useFocusTrap } from "../components/Overlays";
import { tl } from "../i18n";
import { toast, useStore, type UserSnippet } from "../state/store";

export const useSnippetManager = create<{ open: boolean }>(() => ({ open: false }));
export const openSnippetManager = () => useSnippetManager.setState({ open: true });
export const closeSnippetManager = () => useSnippetManager.setState({ open: false });

const LANG_OPTIONS = ["*", "js", "ts", "tsx", "jsx", "html", "css", "py", "rs", "php", "go", "json", "sql", "md"];

export function SnippetManagerModal() {
  const open = useSnippetManager((s) => s.open);
  const snippets = useStore((s) => s.settings.userSnippets ?? []);
  const [filter, setFilter] = useState("");
  const [langFilter, setLangFilter] = useState("all");
  const [editing, setEditing] = useState<UserSnippet | null>(null);
  const [draft, setDraft] = useState<UserSnippet>({ id: "", lang: "ts", prefix: "", body: "", description: "" });
  const fileRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef, closeSnippetManager, open);

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return snippets.filter((s) => {
      if (langFilter !== "all" && s.lang !== langFilter) return false;
      if (!q) return true;
      return s.prefix.toLowerCase().includes(q) || (s.description ?? "").toLowerCase().includes(q) || s.body.toLowerCase().includes(q);
    });
  }, [snippets, filter, langFilter]);

  if (!open) return null;

  const startNew = () => {
    const next: UserSnippet = { id: `sn-${Date.now().toString(36)}`, lang: langFilter === "all" ? "ts" : langFilter, prefix: "", body: "", description: "" };
    setEditing(next);
    setDraft(next);
  };

  const selectEdit = (s: UserSnippet) => {
    setEditing(s);
    setDraft({ ...s, description: s.description ?? "" });
  };

  const saveDraft = () => {
    const prefix = draft.prefix.trim();
    if (!prefix || !draft.body.trim()) {
      toast(tl("Isi prefix dan isi snippet terlebih dahulu."), "error");
      return;
    }
    const clean: UserSnippet = {
      id: draft.id || `sn-${Date.now().toString(36)}`,
      lang: draft.lang.trim().toLowerCase() || "*",
      prefix,
      body: draft.body,
      ...(draft.description?.trim() ? { description: draft.description.trim() } : {}),
    };
    const exists = snippets.some((x) => x.id === clean.id);
    const next = exists ? snippets.map((x) => (x.id === clean.id ? clean : x)) : [clean, ...snippets];
    A.updateSettings({ userSnippets: next });
    setEditing(clean);
    toast(tl("Snippet disimpan."), "success");
  };

  const remove = (id: string) => {
    A.updateSettings({ userSnippets: snippets.filter((x) => x.id !== id) });
    if (editing?.id === id) setEditing(null);
  };

  const exportJson = () => {
    const blob = new Blob([JSON.stringify(snippets, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "alexel-snippets.json";
    a.click();
    URL.revokeObjectURL(url);
  };

  const importJson = (file: File | null) => {
    if (!file) return;
    void file.text().then((txt) => {
      try {
        const parsed = JSON.parse(txt);
        if (!Array.isArray(parsed)) throw new Error("Expected JSON array");
        const valid: UserSnippet[] = parsed
          .filter((x) => x && typeof x.prefix === "string" && x.prefix.trim().length > 0 && typeof x.body === "string")
          .map((x, i) => ({
            id: typeof x.id === "string" && x.id.trim() ? x.id.trim() : `imp-${Date.now().toString(36)}-${i}`,
            lang: typeof x.lang === "string" && x.lang.trim() ? x.lang.trim().toLowerCase() : "*",
            prefix: x.prefix.trim(),
            body: x.body,
            ...(typeof x.description === "string" && x.description.trim() ? { description: x.description.trim() } : {}),
          }));
        const seen = new Set<string>();
        const merged = [...valid, ...snippets].filter((item) => {
          if (seen.has(item.id)) return false;
          seen.add(item.id);
          return true;
        }).slice(0, 200);
        A.updateSettings({ userSnippets: merged });
        toast(tl("{n} snippet diimpor.", { n: valid.length }), "success");
      } catch (e) {
        toast(e instanceof Error ? e.message : String(e), "error");
      }
    });
  };

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && closeSnippetManager()}>
      <div ref={dialogRef} className="dialog snippet-modal" role="dialog" aria-modal="true" aria-label={tl("Kelola Snippet Pengguna")}>
        <header className="modal-head">
          <h2>{tl("Kelola Snippet Pengguna")}</h2>
          <span className="spacer" />
          <button className="btn btn-sm" onClick={exportJson} disabled={!snippets.length}>
            <Download size={12} /> {tl("Ekspor")}
          </button>
          <button type="button" className="btn btn-sm" onClick={() => fileRef.current?.click()}>
            <Upload size={12} /> {tl("Impor")}
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            hidden
            onChange={(e) => {
              importJson(e.target.files?.[0] ?? null);
              e.target.value = "";
            }}
          />
          <button className="btn btn-sm btn-primary" onClick={startNew}>
            <Plus size={12} /> {tl("Snippet baru")}
          </button>
          <button className="icon-btn" aria-label={tl("Tutup")} onClick={closeSnippetManager}>
            <X size={15} />
          </button>
        </header>
        <div className="snippet-layout">
          <aside className="snippet-list-col">
            <div className="snippet-filters">
              <input className="input" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={tl("Cari snippet…")} aria-label={tl("Cari snippet")} />
              <select className="input select" value={langFilter} onChange={(e) => setLangFilter(e.target.value)} aria-label={tl("Filter bahasa")}>
                <option value="all">{tl("Semua bahasa")}</option>
                {LANG_OPTIONS.map((l) => (
                  <option key={l} value={l}>
                    {l === "*" ? tl("Semua (*)") : l}
                  </option>
                ))}
              </select>
            </div>
            <div className="snippet-items">
              {!filtered.length && <p className="hint pad">{tl("Belum ada snippet kustom.")}</p>}
              {filtered.map((s) => (
                <div key={s.id} className={`snippet-item ${editing?.id === s.id ? "is-active" : ""}`}>
                  <button type="button" className="snippet-item-main" onClick={() => selectEdit(s)}>
                    <strong className="mono">{s.prefix}</strong>
                    <span className="count-badge">{s.lang}</span>
                    {s.description && <span className="hint ellipsis">{s.description}</span>}
                  </button>
                  <button type="button" className="icon-btn" aria-label={tl("Hapus")} onClick={() => remove(s.id)}>
                    <Trash2 size={12} />
                  </button>
                </div>
              ))}
            </div>
          </aside>
          <main className="snippet-edit-col">
            {editing ? (
              <>
                <div className="snippet-row">
                  <label>
                    {tl("Bahasa")}
                    <select className="input select" value={draft.lang} onChange={(e) => setDraft({ ...draft, lang: e.target.value })}>
                      {LANG_OPTIONS.map((l) => (
                        <option key={l} value={l}>
                          {l === "*" ? tl("Semua (*)") : l}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label style={{ flex: 1 }}>
                    Prefix
                    <input className="input mono" value={draft.prefix} placeholder="myfn" onChange={(e) => setDraft({ ...draft, prefix: e.target.value })} />
                  </label>
                </div>
                <label>
                  {tl("Deskripsi")}
                  <input className="input" value={draft.description ?? ""} placeholder={tl("Opsional")} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
                </label>
                <label style={{ flex: 1, display: "flex", flexDirection: "column" }}>
                  <span>
                    {tl("Isi snippet")} <span className="hint">(${"{1:placeholder}"})</span>
                  </span>
                  <textarea
                    className="input mono snippet-body"
                    value={draft.body}
                    placeholder={"export function ${1:name}(${2:args}) {\n\t${3}\n}"}
                    onChange={(e) => setDraft({ ...draft, body: e.target.value })}
                  />
                </label>
                <div className="snippet-actions">
                  <button className="btn btn-primary" onClick={saveDraft}>
                    {tl("Simpan snippet")}
                  </button>
                </div>
              </>
            ) : (
              <div className="pad hint">{tl("Pilih snippet untuk mengedit atau buat snippet baru.")}</div>
            )}
          </main>
        </div>
      </div>
    </div>
  );
}
