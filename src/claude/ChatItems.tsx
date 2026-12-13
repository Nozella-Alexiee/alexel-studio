// Isi daftar chat Claude: gelembung pesan, kartu alat, kartu izin (dengan diff), dan daftar to-do.

import DOMPurify from "dompurify";
import { marked } from "marked";
import { AlertCircle, Check, CheckCircle2, ChevronRight, Circle, Copy, FileCode2, FileDiff, ImageIcon, Info, ListChecks, Loader2, RotateCcw, ShieldAlert, TerminalSquare, TextCursorInput, Wrench, X } from "lucide-react";
import { memo, useEffect, useMemo, useState } from "react";
import * as A from "../app/actions";
import * as docs from "../editor/documents";
import { IconButton } from "../components/ui";
import { diffRows, unifiedRows } from "../lib/diff";
import { openExternal } from "../lib/ipc";
import { basename, join, relative, uiPath } from "../lib/paths";
import { getState, useStore, type ChatMessage } from "../state/store";
import { answerPermission, applyCodeToActive, agentMeta, effectiveCwd, proposedEdit, restoreTurn, reviewTurn, toolTarget, useAgentSessions } from "./claude";
import { tl } from "../i18n";

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="chat-code">
      <div className="chat-code-bar">
        <span>{lang || "kode"}</span>
        <span className="spacer" />
        <IconButton
          label={tl("Salin")}
          onClick={() => {
            void navigator.clipboard.writeText(code);
            setCopied(true);
            setTimeout(() => setCopied(false), 1200);
          }}
        >
          {copied ? <Check size={12} /> : <Copy size={12} />}
        </IconButton>
        <IconButton label={tl("Sisipkan di kursor")} onClick={() => docs.insertAtCursor(getState().focusedGroup, code)}>
          <TextCursorInput size={12} />
        </IconButton>
        <IconButton label={tl("Ganti isi berkas aktif (dibandingkan dulu)")} onClick={() => void applyCodeToActive(code)}>
          <FileCode2 size={12} />
        </IconButton>
      </div>
      <pre>
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function Markdown({ text }: { text: string }) {
  const parts = useMemo(() => {
    const out: ({ t: "md"; v: string } | { t: "code"; lang: string; v: string })[] = [];
    const re = /```([\w+#.-]*)[^\n]*\n([\s\S]*?)(?:```|$)/g;
    let last = 0;
    let m;
    while ((m = re.exec(text))) {
      if (m.index > last) out.push({ t: "md", v: text.slice(last, m.index) });
      out.push({ t: "code", lang: m[1], v: m[2].replace(/\n$/, "") });
      last = re.lastIndex;
    }
    if (last < text.length) out.push({ t: "md", v: text.slice(last) });
    return out;
  }, [text]);
  return (
    <>
      {parts.map((p, i) =>
        p.t === "code" ? (
          <CodeBlock key={i} lang={p.lang} code={p.v} />
        ) : (
          <div
            key={i}
            className="chat-md"
            onClick={(e) => {
              const a = (e.target as HTMLElement).closest("a");
              if (a) {
                e.preventDefault();
                void openExternal(a.getAttribute("href") ?? "");
              }
            }}
            dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(marked.parse(p.v, { async: false, gfm: true }) as string, { FORBID_ATTR: ["style"], FORBID_TAGS: ["style", "img", "form", "input"] }) }}
          />
        )
      )}
    </>
  );
}

// ---------------- Diff ringkas ----------------

function DiffView({ before, after, unified }: { before?: string; after?: string; unified?: string }) {
  const d = useMemo(() => (unified !== undefined ? unifiedRows(unified) : diffRows(before ?? "", after ?? "")), [before, after, unified]);
  return (
    <div className="chat-diff" role="group" aria-label={tl("Perubahan: {added} baris ditambah, {removed} dihapus", { added: d.added, removed: d.removed })}>
      {d.rows.map((r, i) => (
        <div key={i} className={`chat-diff-row k-${r.k === "+" ? "add" : r.k === "-" ? "del" : r.k === "…" ? "gap" : "ctx"}`}>
          <span className="chat-diff-sign" aria-hidden>
            {r.k === "…" ? "⋯" : r.k}
          </span>
          <span className="chat-diff-text">{r.t}</span>
        </div>
      ))}
      {d.more > 0 && <div className="chat-diff-more">{tl("+{n} baris lagi", { n: d.more })}</div>}
    </div>
  );
}

function resolveToolFilePath(raw: string, cwd: string): string {
  const p = uiPath(raw);
  if (!p) return "";
  if (p.startsWith("/") || /^[A-Za-z]:/.test(p)) return p;
  return cwd ? join(cwd, p) : p;
}

function useProposed(toolName: string, input: Record<string, unknown>, active: boolean, cwd?: string) {
  const [p, setP] = useState<{ path: string; before: string; after: string } | null>(null);
  useEffect(() => {
    if (!active || !["Edit", "MultiEdit", "Write"].includes(toolName)) return;
    let live = true;
    void proposedEdit(input, toolName, cwd).then((r) => live && setP(r));
    return () => {
      live = false;
    };
  }, [toolName, input, active, cwd]);
  return p;
}

function openDiff(p: { path: string; before: string; after: string }, title: string, onAccept?: () => void) {
  void import("../panels/compare").then((m) =>
    m.openCompare({ title, filename: basename(p.path), leftLabel: tl("Sekarang"), rightLabel: tl("Usulan agen"), left: p.before, right: p.after, acceptLabel: onAccept ? tl("Izinkan") : undefined, onAccept })
  );
}

// ---------------- Alat ----------------

const isEdit = (n: string) => n === "Edit" || n === "MultiEdit" || n === "Write" || n === "ApplyPatch";
/** Diff siap pakai (Codex ApplyPatch mengirim unified diff). */
const patchOf = (input: Record<string, unknown>) => (typeof input.diff === "string" && input.diff ? input.diff : null);
/** Agen ACP mengirim isi lama & baru. */
const pairOf = (input: Record<string, unknown>) => (typeof input.after === "string" ? { before: String(input.before ?? ""), after: input.after } : null);

function ToolCard({ m, tabKey }: { m: ChatMessage; tabKey?: string }) {
  const t = m.tool!;
  const [open, setOpen] = useState(false);
  const cwd = effectiveCwd(tabKey);
  const proposed = useProposed(t.name, t.input, open && isEdit(t.name), cwd);
  const status =
    t.status === "running" ? <Loader2 size={12} className="spin" aria-label={tl("berjalan")} /> : t.status === "ok" ? <Check size={12} aria-label={tl("selesai")} /> : t.status === "denied" ? <X size={12} aria-label={tl("ditolak")} /> : <AlertCircle size={12} aria-label={tl("gagal")} />;
  const icon = t.name === "Bash" ? <TerminalSquare size={12} aria-hidden /> : isEdit(t.name) ? <FileDiff size={12} aria-hidden /> : <Wrench size={12} aria-hidden />;
  const file = typeof t.input.file_path === "string" ? resolveToolFilePath(t.input.file_path, cwd) : null;
  return (
    <div className={`chat-tool is-${t.status}`}>
      <button className="chat-tool-head" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <ChevronRight size={12} className={`chev ${open ? "is-open" : ""}`} aria-hidden />
        {icon}
        <span className="chat-tool-text">{m.text}</span>
        {t.name === "Bash" && <code className="chat-tool-cmd">{String(t.input.command ?? "")}</code>}
        <span className="chat-tool-status">{status}</span>
      </button>
      {m.meta && t.status !== "ok" && <div className="chat-tool-note">{m.meta}</div>}
      {open && (
        <div className="chat-tool-body">
          {patchOf(t.input) && <DiffView unified={patchOf(t.input)!} />}
          {pairOf(t.input) && <DiffView before={pairOf(t.input)!.before} after={pairOf(t.input)!.after} />}
          {isEdit(t.name) && !patchOf(t.input) && !pairOf(t.input) && proposed && t.status !== "ok" && <DiffView before={proposed.before} after={proposed.after} />}
          {isEdit(t.name) && t.name !== "Write" && t.status === "ok" && typeof t.input.old_string === "string" && <DiffView before={String(t.input.old_string)} after={String(t.input.new_string ?? "")} />}
          {t.result && !isEdit(t.name) && <pre className="chat-tool-result">{t.result.slice(0, 3000)}</pre>}
          {file && (
            <button className="btn btn-sm" onClick={() => void A.openFile(file)}>
              {tl("Buka {name}", { name: basename(file) })}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// ---------------- Izin ----------------

function AskQuestions({ m, tabKey }: { m: ChatMessage; tabKey?: string }) {
  const p = m.perm!;
  const qs = (Array.isArray(p.input.questions) ? p.input.questions : []) as { question: string; header?: string; multiSelect?: boolean; options?: { label: string; description?: string }[] }[];
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [other, setOther] = useState<Record<string, string>>({});
  const done = qs.every((q) => (picked[q.question]?.length ?? 0) > 0 || (other[q.question] ?? "").trim());
  const submit = () => {
    const answers: Record<string, string> = {};
    for (const q of qs) answers[q.question] = [...(picked[q.question] ?? []), ...((other[q.question] ?? "").trim() ? [other[q.question].trim()] : [])].join(", ");
    void answerPermission(m.id, "allow", { tabKey, updatedInput: { ...p.input, answers } });
  };
  return (
    <div className="perm-questions">
      {qs.map((q) => (
        <fieldset key={q.question} className="perm-q">
          <legend>{q.question}</legend>
          {(q.options ?? []).map((o) => {
            const on = picked[q.question]?.includes(o.label) ?? false;
            return (
              <button
                key={o.label}
                className={`perm-opt ${on ? "is-on" : ""}`}
                aria-pressed={on}
                onClick={() =>
                  setPicked((s) => {
                    const cur = s[q.question] ?? [];
                    return { ...s, [q.question]: q.multiSelect ? (on ? cur.filter((x) => x !== o.label) : [...cur, o.label]) : [o.label] };
                  })
                }
              >
                <strong>{o.label}</strong>
                {o.description && <span>{o.description}</span>}
              </button>
            );
          })}
          <input className="input" placeholder={tl("Jawaban lain…")} value={other[q.question] ?? ""} onChange={(e) => setOther((s) => ({ ...s, [q.question]: e.target.value }))} aria-label={tl("Jawaban lain untuk: {q}", { q: q.question })} />
        </fieldset>
      ))}
      <div className="perm-actions">
        <button className="btn btn-claude btn-sm" disabled={!done} onClick={submit}>
          {tl("Kirim jawaban")}
        </button>
        <button className="btn btn-sm" onClick={() => void answerPermission(m.id, "deny", { tabKey, reason: "The user chose not to answer." })}>
          {tl("Lewati")}
        </button>
      </div>
    </div>
  );
}

function PermissionCard({ m, tabKey }: { m: ChatMessage; tabKey?: string }) {
  const p = m.perm!;
  const pending = p.state === "pending";
  const [reason, setReason] = useState("");
  const [denying, setDenying] = useState(false);
  const root = effectiveCwd(tabKey) || getState().root || "";
  const proposed = useProposed(p.toolName, p.input, isEdit(p.toolName), root);
  const activeAgent = useAgentSessions((s) => (tabKey ? s.tabs.find((t) => t.key === tabKey)?.agent : s.tabs.find((t) => t.key === s.activeTabKey)?.agent) ?? getState().settings.agent);
  const byokName = useAgentSessions((s) => s.byokProfileName);
  const agentShort = agentMeta(activeAgent, byokName).short;
  const target = toolTarget(p.toolName, p.input, root);
  const canAlways = Array.isArray(p.suggestions) && p.suggestions.length > 0;
  const done =
    p.state === "allowed" ? tl("Diizinkan") : p.state === "always" ? tl("Diizinkan selama sesi ini") : p.state === "denied" ? `${tl("Ditolak")}${p.reason ? `: ${p.reason}` : ""}` : p.state === "expired" ? tl("Kedaluwarsa") : null;

  if (p.toolName === "ExitPlanMode")
    return (
      <div className={`chat-perm is-plan ${pending ? "is-pending" : ""}`}>
        <div className="chat-perm-head">
          <ListChecks size={14} aria-hidden /> {tl("Rencana {name}", { name: agentShort })}
        </div>
        <div className="chat-perm-plan">
          <Markdown text={String(p.input.plan ?? "")} />
        </div>
        {pending ? (
          <div className="perm-actions">
            <button className="btn btn-claude btn-sm" onClick={() => void answerPermission(m.id, "allow", { tabKey, mode: "acceptEdits" })}>
              {tl("Setujui, edit otomatis")}
            </button>
            <button className="btn btn-sm" onClick={() => void answerPermission(m.id, "allow", { tabKey, mode: "default" })}>
              {tl("Setujui, tanya tiap edit")}
            </button>
            <button className="btn btn-sm" onClick={() => setDenying(true)}>
              {tl("Terus merencanakan")}
            </button>
          </div>
        ) : (
          <div className="chat-perm-done">{done}</div>
        )}
        {pending && denying && <DenyBox reason={reason} setReason={setReason} onSend={() => void answerPermission(m.id, "deny", { tabKey, reason: reason || "Not approved yet. Keep planning." })} />}
      </div>
    );

  if (p.toolName === "AskUserQuestion")
    return (
      <div className={`chat-perm is-question ${pending ? "is-pending" : ""}`}>
        <div className="chat-perm-head">
          <Info size={14} aria-hidden /> {tl("{name} bertanya", { name: agentShort })}
        </div>
        {pending ? <AskQuestions m={m} tabKey={tabKey} /> : <div className="chat-perm-done">{p.state === "allowed" ? tl("Terjawab") : done}</div>}
      </div>
    );

  return (
    <div className={`chat-perm ${pending ? "is-pending" : `is-${p.state}`}`} role={pending ? "alertdialog" : undefined} aria-label={pending ? `${tl("Izin")}: ${m.text}` : undefined}>
      <div className="chat-perm-head">
        <ShieldAlert size={14} aria-hidden />
        <span>
          {p.toolName === "Bash"
            ? tl("Jalankan perintah?")
            : p.toolName === "ApplyPatch"
              ? tl("Ubah {target}?", { target: Array.isArray(p.input.changes) && p.input.changes.length > 1 ? tl("{n} berkas", { n: p.input.changes.length }) : target ? relative(root, resolveToolFilePath(String(p.input.file_path ?? target), root)) : tl("berkas") })
              : isEdit(p.toolName)
                ? tl(p.toolName === "Write" ? "Tulis {target}?" : "Edit {target}?", { target: target ? relative(root, resolveToolFilePath(String(p.input.file_path ?? target), root)) : tl("berkas") })
                : tl("Izinkan {what}?", { what: m.text })}
        </span>
      </div>
      {p.toolName === "Bash" && (
        <>
          <pre className="chat-perm-cmd">{String(p.input.command ?? "")}</pre>
          {typeof p.input.description === "string" && <div className="chat-perm-desc">{p.input.description}</div>}
        </>
      )}
      {patchOf(p.input) && <DiffView unified={patchOf(p.input)!} />}
      {pairOf(p.input) && <DiffView before={pairOf(p.input)!.before} after={pairOf(p.input)!.after} />}
      {isEdit(p.toolName) && !patchOf(p.input) && !pairOf(p.input) && proposed && (
        <>
          <DiffView before={proposed.before} after={proposed.after} />
          <button className="link-btn" onClick={() => openDiff(proposed, tl("Usulan agen untuk {file}", { file: basename(proposed.path) }), pending ? () => void answerPermission(m.id, "allow", { tabKey }) : undefined)}>
            {tl("Buka diff lengkap")}
          </button>
        </>
      )}
      {typeof p.input.description === "string" && p.toolName !== "Bash" && <div className="chat-perm-desc">{p.input.description}</div>}
      {!isEdit(p.toolName) && p.toolName !== "Bash" && Object.keys(p.input).length > 0 && <pre className="chat-perm-cmd">{JSON.stringify(p.input, null, 2).slice(0, 1500)}</pre>}
      {pending ? (
        <>
          <div className="perm-actions">
            <button className="btn btn-claude btn-sm" onClick={() => void answerPermission(m.id, "allow", { tabKey })} autoFocus>
              {tl("Izinkan")}
            </button>
            {canAlways && (
              <button className="btn btn-sm" onClick={() => void answerPermission(m.id, "always", { tabKey })} title={tl("Jangan tanya lagi untuk jenis ini sampai percakapan selesai")}>
                {tl("Izinkan selama sesi")}
              </button>
            )}
            <button className="btn btn-sm btn-ghost-danger" onClick={() => setDenying((v) => !v)}>
              {tl("Tolak")}
            </button>
          </div>
          {denying && <DenyBox reason={reason} setReason={setReason} onSend={() => void answerPermission(m.id, "deny", { tabKey, reason })} />}
        </>
      ) : (
        <div className="chat-perm-done">{done}</div>
      )}
    </div>
  );
}

function DenyBox({ reason, setReason, onSend }: { reason: string; setReason: (v: string) => void; onSend: () => void }) {
  return (
    <form
      className="perm-deny"
      onSubmit={(e) => {
        e.preventDefault();
        onSend();
      }}
    >
      <input
        className="input"
        autoFocus
        placeholder={tl("Beri tahu agen apa yang sebaiknya dilakukan (opsional)")}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            onSend();
          }
        }}
        aria-label={tl("Alasan menolak")}
      />
      <button className="btn btn-sm" type="submit">
        {tl("Kirim")}
      </button>
    </form>
  );
}

// ---------------- To-do ----------------

function TodoCard({ m }: { m: ChatMessage }) {
  const todos = useMemo(() => {
    try {
      return JSON.parse(m.text) as { content: string; status: string; activeForm?: string }[];
    } catch {
      return [];
    }
  }, [m.text]);
  const done = todos.filter((t) => t.status === "completed").length;
  const pct = todos.length ? Math.round((done / todos.length) * 100) : 0;
  return (
    <div className="chat-todo">
      <div className="chat-todo-head">
        <ListChecks size={13} aria-hidden /> {tl("Rencana kerja")} <span className="hint">{done}/{todos.length}</span>
        {todos.length > 0 && <span className="spacer" />}
        {todos.length > 0 && <span className="hint">{pct}%</span>}
      </div>
      {todos.length > 0 && (
        <div className="ag-todo-bar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
          <div className="ag-todo-bar-fill" style={{ width: `${pct}%` }} />
        </div>
      )}
      <ul>
        {todos.map((t, i) => (
          <li key={i} className={`is-${t.status}`}>
            {t.status === "completed" ? (
              <CheckCircle2 size={12} aria-label={tl("selesai")} />
            ) : t.status === "in_progress" ? (
              <Loader2 size={12} className="spin" aria-label={tl("dikerjakan")} />
            ) : (
              <Circle size={12} aria-label={tl("belum")} />
            )}
            <span>{t.status === "in_progress" && t.activeForm ? t.activeForm : t.content}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ---------------- Checkpoint ----------------

/** Ada berkas yang diubah agen sejak pesan pengguna ini (giliran ini atau sesudahnya). */
function useChangedSince(id: string): boolean {
  return useStore((s) => {
    const i = s.chat.findIndex((x) => x.id === id);
    return i >= 0 && s.chat.slice(i).some((x) => x.role === "user" && !!x.turn && (s.chatTouched[x.turn.id]?.length ?? 0) > 0);
  });
}

function RestoreButton({ m }: { m: ChatMessage }) {
  const changed = useChangedSince(m.id);
  const running = useStore((s) => !!s.chatRunning);
  if (!m.turn || !changed) return null;
  return (
    <button className="chat-restore" disabled={running} onClick={() => void restoreTurn(m.turn!)} title={tl("Kembalikan berkas yang diubah agen sejak pesan ini")}>
      <RotateCcw size={11} aria-hidden /> {tl("Pulihkan berkas ke sebelum pesan ini")}
    </button>
  );
}

function ChangesCard({ m }: { m: ChatMessage }) {
  const c = m.changes!;
  const storeRoot = useStore((s) => s.root) ?? "";
  const tabCwd = useAgentSessions(
    (s) => s.tabs.find((t) => t.key === c.key || t.previousKeys?.includes(c.key))?.worktree?.path
  );
  const root = tabCwd || storeRoot;
  const running = useStore((s) => !!s.chatRunning);
  return (
    <div className={`chat-changes ${c.restored ? "is-restored" : ""}`}>
      <div className="chat-changes-head">
        <FileDiff size={13} aria-hidden />
        <span>{c.restored ? tl("{n} berkas dipulihkan", { n: c.files.length }) : tl("{n} berkas diubah agen", { n: c.files.length })}</span>
      </div>
      <ul>
        {c.files.map((f) => (
          <li key={f.path}>
            <button className="link-btn" onClick={() => void A.openFile(uiPath(f.path))} title={uiPath(f.path)}>
              {relative(root, uiPath(f.path))}
            </button>
            {f.created && <span className="chat-changes-tag">{tl("baru")}</span>}
          </li>
        ))}
      </ul>
      {!c.restored && (
        <div className="perm-actions">
          <button className="btn btn-sm" onClick={() => void reviewTurn(c.files, c.key)}>
            <FileDiff size={12} aria-hidden /> {tl("Tinjau di editor")}
          </button>
          <button className="btn btn-sm" disabled={running} onClick={() => void restoreTurn({ id: c.turnId, key: c.key }, c.files.map((f) => f.path))}>
            <RotateCcw size={12} aria-hidden /> {tl("Batalkan perubahan ini")}
          </button>
        </div>
      )}
    </div>
  );
}

// ---------------- Pesan ----------------

// memo: pesan lama tidak di-render ulang (marked + DOMPurify) setiap ada pesan baru.
export const Message = memo(function Message({ m, tabKey }: { m: ChatMessage; tabKey?: string }) {
  if (m.role === "tool" && m.tool) return <ToolCard m={m} tabKey={tabKey} />;
  if (m.role === "permission" && m.perm) return <PermissionCard m={m} tabKey={tabKey} />;
  if (m.role === "todo") return <TodoCard m={m} />;
  if (m.role === "changes" && m.changes) return <ChangesCard m={m} />;
  if (m.role === "info") return <div className="chat-info">{m.text}</div>;
  if (m.role === "tool")
    return (
      <div className="chat-tool-line">
        <Wrench size={12} aria-hidden /> {m.text}
      </div>
    );
  if (m.role === "error")
    return (
      <div className="chat-msg chat-error" role="alert">
        <AlertCircle size={14} aria-hidden />
        <div>
          <Markdown text={m.text} />
          {m.meta && <div className="chat-meta">{m.meta}</div>}
        </div>
      </div>
    );
  if (m.role === "user")
    return (
      <div className="chat-msg chat-user">
        <div className="chat-user-text">{m.text}</div>
        {(m.context || m.images) && (
          <div className="chat-ctx">
            {m.images ? (
              <span>
                <ImageIcon size={11} aria-hidden /> {m.images}
              </span>
            ) : null}
            {m.context && <span>+ {m.context}</span>}
          </div>
        )}
        <RestoreButton m={m} />
      </div>
    );
  if (!m.text) return null;
  return (
    <div className="chat-msg chat-assistant">
      <Markdown text={m.text} />
      {m.meta && <div className="chat-meta">{m.meta}</div>}
    </div>
  );
});
