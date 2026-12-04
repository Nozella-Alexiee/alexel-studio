import { ArrowLeft, BookText, Check, ExternalLink, FilePlus2, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { openFile } from "../app/actions";
import { IconButton } from "../components/ui";
import { tl } from "../i18n";
import { errMsg } from "../lib/ipc";
import { confirmDialog, promptDialog, toast, useStore } from "../state/store";
import { rulesList, rulesSave, type ProjectRuleFile } from "./agentIpc";

const DEFAULT_TEMPLATE = `# Project Rules

- Ikuti konvensi kode yang sudah ada di repositori.
- Jalankan unit test dan typecheck sebelum menyelesaikan perubahan.
`;

export function RulesEditor({ onClose, cwd }: { onClose: () => void; cwd?: string }) {
  const storeRoot = useStore((s) => s.root);
  const root = cwd || storeRoot;
  const [rules, setRules] = useState<ProjectRuleFile[]>([]);
  const [activeRel, setActiveRel] = useState<string>("CLAUDE.md");
  const activeRelRef = useRef(activeRel);
  activeRelRef.current = activeRel;
  const [draft, setDraft] = useState("");
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);

  const confirmDiscard = async (): Promise<boolean> => {
    if (!dirty) return true;
    return await confirmDialog(
      tl("Buang perubahan yang belum disimpan?"),
      tl("Perubahan pada {file} belum disimpan dan akan hilang.", { file: activeRel }),
      tl("Buang"),
      true
    );
  };

  const load = useCallback(async (preferredRel?: string) => {
    if (!root) {
      setRules([]);
      return;
    }
    try {
      const list = await rulesList(root);
      setRules(list);
      const want = preferredRel ?? activeRelRef.current;
      const target = list.find((r) => r.rel === want) ?? list[0];
      if (target) {
        setActiveRel(target.rel);
        setDraft(target.content);
        setDirty(false);
      }
    } catch (e) {
      toast(errMsg(e), "error");
    }
  }, [root]);

  useEffect(() => {
    void load();
  }, [load]);

  const selectFile = async (r: ProjectRuleFile) => {
    if (r.rel === activeRel) return;
    if (!(await confirmDiscard())) return;
    setActiveRel(r.rel);
    setDraft(r.content);
    setDirty(false);
  };

  const handleClose = async () => {
    if (!(await confirmDiscard())) return;
    onClose();
  };

  const handleReload = async () => {
    if (!(await confirmDiscard())) return;
    await load();
  };

  const save = async () => {
    if (!root || !activeRel) return;
    setSaving(true);
    try {
      const saved = await rulesSave(root, activeRel, draft);
      setRules((cur) => {
        const has = cur.some((r) => r.rel === saved.rel);
        return has ? cur.map((r) => (r.rel === saved.rel ? saved : r)) : [...cur, saved];
      });
      setActiveRel(saved.rel);
      setDirty(false);
      toast(tl("Aturan {file} disimpan.", { file: saved.rel }), "success");
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setSaving(false);
    }
  };

  const addCustomRule = async () => {
    if (!root) return;
    if (!(await confirmDiscard())) return;
    const name = await promptDialog(tl("Buat aturan di .alexel/rules/"), {
      placeholder: "typescript.md",
      validate: (v) => (/^[\w.-]+\.(md|txt|rules)$/i.test(v.trim()) ? null : tl("Nama berkas harus berakhiran .md, .txt, atau .rules")),
    });
    if (!name) return;
    const rel = `.alexel/rules/${name.trim()}`;
    try {
      const created = await rulesSave(root, rel, DEFAULT_TEMPLATE);
      await load(created.rel);
      setDraft(created.content);
      setDirty(false);
    } catch (e) {
      toast(errMsg(e), "error");
    }
  };

  const cur = rules.find((r) => r.rel === activeRel);

  return (
    <div className="ag-subpanel">
      <div className="ag-subhead">
        <IconButton label={tl("Kembali ke percakapan")} onClick={() => void handleClose()}>
          <ArrowLeft size={14} />
        </IconButton>
        <BookText size={14} aria-hidden />
        <strong>{tl("Project Rules")}</strong>
        <span className="spacer" />
        {root && (
          <>
            <IconButton label={tl("Tambah berkas aturan (.alexel/rules)")} onClick={() => void addCustomRule()}>
              <FilePlus2 size={13} />
            </IconButton>
            <IconButton label={tl("Muat ulang")} onClick={() => void handleReload()}>
              <RefreshCw size={13} />
            </IconButton>
          </>
        )}
      </div>

      {!root ? (
        <div className="ag-empty">
          <BookText size={28} aria-hidden />
          <p>{tl("Buka folder project untuk mengelola CLAUDE.md, AGENTS.md, dan .alexel/rules.")}</p>
        </div>
      ) : (
        <div className="ag-subbody ag-rules-body">
          <div className="ag-rule-tabs" role="tablist" aria-label={tl("Berkas aturan project")}>
            {rules.map((r) => (
              <button
                key={r.rel}
                role="tab"
                aria-selected={r.rel === activeRel}
                className={`ag-rule-tab ${r.rel === activeRel ? "is-on" : ""}`}
                onClick={() => void selectFile(r)}
              >
                <span className={`ag-dot ${r.exists ? "is-live" : ""}`} aria-hidden />
                <span>{r.rel}</span>
              </button>
            ))}
          </div>

          <textarea
            className="input textarea mono ag-rule-area"
            value={draft}
            placeholder={DEFAULT_TEMPLATE}
            onChange={(e) => {
              setDraft(e.target.value);
              setDirty(true);
            }}
            aria-label={tl("Isi aturan {file}", { file: activeRel })}
          />

          <div className="ag-form-actions">
            {!draft.trim() && (
              <button
                className="btn btn-sm"
                onClick={() => {
                  setDraft(DEFAULT_TEMPLATE);
                  setDirty(true);
                }}
              >
                {tl("Isi templat")}
              </button>
            )}
            {cur?.exists && (
              <button className="btn btn-sm" onClick={() => void openFile(cur.path)}>
                <ExternalLink size={12} aria-hidden /> {tl("Buka di editor")}
              </button>
            )}
            <span className="spacer" />
            <button className="btn btn-sm btn-primary" onClick={() => void save()} disabled={saving || (!dirty && !!cur?.exists)}>
              <Check size={12} aria-hidden /> {dirty ? tl("Simpan*") : tl("Simpan")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
