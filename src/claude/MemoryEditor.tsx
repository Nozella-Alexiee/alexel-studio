import { ArrowLeft, Brain, FolderOpen, Plus, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import * as A from "../app/actions";
import { IconButton } from "../components/ui";
import { tl } from "../i18n";
import { api, errMsg } from "../lib/ipc";
import { setState, toast, useStore } from "../state/store";

type Category = "architecture" | "convention" | "preference" | "decision";

interface MemEntry {
  id: string;
  category: Category;
  title: string;
  content: string;
  enabled: boolean;
  updatedAt: number;
}

export function MemoryEditor({ onClose }: { onClose: () => void }) {
  const root = useStore((s) => s.root);
  const autoMap = useStore((s) => s.settings.memoryAutoInject ?? {});
  const autoInject = root ? autoMap[root] !== false : true;
  const [entries, setEntries] = useState<MemEntry[]>([]);
  const [trusted, setTrusted] = useState(true);
  const [loading, setLoading] = useState(false);
  const [category, setCategory] = useState<Category>("architecture");
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");

  const reload = useCallback(async () => {
    if (!root) {
      setEntries([]);
      return;
    }
    setLoading(true);
    try {
      const res = await api.agentMemoryList(root);
      setEntries(res.entries);
      setTrusted(res.trusted);
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setLoading(false);
    }
  }, [root]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const addEntry = async () => {
    if (!root) return;
    if (!title.trim() || !content.trim()) {
      toast(tl("Judul dan isi memori wajib diisi."), "info");
      return;
    }
    try {
      await api.agentMemorySave(root, { category, title: title.trim(), content: content.trim(), enabled: true });
      setTitle("");
      setContent("");
      await reload();
      toast(tl("Memori proyek disimpan."), "success");
    } catch (e) {
      toast(errMsg(e), "error");
    }
  };

  const toggleEntry = async (e: MemEntry) => {
    if (!root) return;
    try {
      await api.agentMemorySave(root, { ...e, enabled: !e.enabled });
      await reload();
    } catch (err) {
      toast(errMsg(err), "error");
    }
  };

  const removeEntry = async (id: string) => {
    if (!root) return;
    try {
      await api.agentMemoryDelete(root, id);
      await reload();
    } catch (err) {
      toast(errMsg(err), "error");
    }
  };

  return (
    <div className="claude-history">
      <div className="claude-history-head">
        <IconButton label={tl("Kembali ke percakapan")} onClick={onClose}>
          <ArrowLeft size={14} />
        </IconButton>
        <Brain size={14} aria-hidden />
        <strong>{tl("Project Memory")}</strong>
      </div>
      {!root ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 8, alignItems: "flex-start" }}>
          <p className="hint" style={{ margin: 0 }}>{tl("Buka folder project untuk mengelola memori proyek (.alexel/memory/).")}</p>
          <button type="button" className="btn btn-sm" onClick={() => void A.openProjectDialog()}>
            <FolderOpen size={12} aria-hidden /> {tl("Buka Folder")}
          </button>
        </div>
      ) : !trusted ? (
        <p className="tone-danger-fg">{tl("Workspace belum dipercaya. Percayai folder terlebih dahulu untuk memakai Project Memory.")}</p>
      ) : (
        <>
          <label style={{ display: "flex", alignItems: "flex-start", gap: 8, marginBottom: 8, fontSize: 12, cursor: "pointer" }}>
            <input
              type="checkbox"
              style={{ marginTop: 2, flexShrink: 0 }}
              checked={autoInject}
              onChange={(e) =>
                setState((s) => ({
                  settings: { ...s.settings, memoryAutoInject: { ...autoMap, [root]: e.target.checked } },
                }))
              }
            />
            <span style={{ lineHeight: 1.35 }}>{tl("Suntikkan ringkasan memori otomatis ke prompt (maks 6 KB)")}</span>
          </label>
          <div style={{ display: "grid", gap: 6, marginBottom: 10 }}>
            <div style={{ display: "flex", gap: 6 }}>
              <select className="input select" value={category} onChange={(e) => setCategory(e.target.value as Category)} aria-label={tl("Kategori")}>
                <option value="architecture">Architecture</option>
                <option value="convention">Convention</option>
                <option value="decision">Decision</option>
                <option value="preference">Preference</option>
              </select>
              <input className="input" placeholder={tl("Judul singkat…")} aria-label={tl("Judul memori")} value={title} onChange={(e) => setTitle(e.target.value)} />
            </div>
            <textarea className="input" rows={3} placeholder={tl("Keputusan arsitektur, konvensi, atau preferensi repo…")} aria-label={tl("Isi memori proyek")} value={content} onChange={(e) => setContent(e.target.value)} />
            <button type="button" className="btn btn-sm btn-claude" onClick={() => void addEntry()}>
              <Plus size={12} aria-hidden /> {tl("Simpan memori")}
            </button>
          </div>
          {loading && <p className="hint">{tl("Memuat…")}</p>}
          {!loading && !entries.length && <p className="hint">{tl("Belum ada memori tersimpan. Gunakan juga @memory di prompt.")}</p>}
          <ul className="claude-history-list">
            {entries.map((e) => (
              <li key={e.id} className="claude-history-item" style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                <input type="checkbox" checked={e.enabled} onChange={() => void toggleEntry(e)} aria-label={tl("Aktifkan memori")} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="claude-history-title">
                    [{e.category}] {e.title}
                  </div>
                  <div className="hint" style={{ whiteSpace: "pre-wrap", fontSize: 11 }}>{e.content}</div>
                </div>
                <IconButton label={tl("Hapus memori")} onClick={() => void removeEntry(e.id)}>
                  <Trash2 size={12} />
                </IconButton>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
