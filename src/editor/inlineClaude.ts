// AI inline (⌘K di editor): seleksi kode → tulis permintaan → agen aktif menulis pengganti →
// setiap blok perubahan tampil merah/hijau dan bisa diterima atau ditolak satu per satu.
// Dokumen tidak diubah sampai pengguna menekan Terima.

import { Prec, StateEffect, StateField, type EditorState, type Extension } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, keymap, type DecorationSet } from "@codemirror/view";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { agentOnceCall, agentOnceCancelCall } from "../claude/agentIpc";
import { activeSessionTab, agentMeta, agentNow, effectiveCwd, ensureConsent, useAgentSessions } from "../claude/claude";
import { ActiveAgentIcon } from "../components/AgentIcon";
import { errMsg } from "../lib/ipc";
import { lineHunks } from "../lib/diff";
import { relative } from "../lib/paths";
import { confirmDialog, getState, setState, toast } from "../state/store";
import { prettyKeys } from "../lib/keys";
import { tl } from "../i18n";
import { stripFences } from "../lib/text";
import { getDoc, shownPath, viewOf } from "./documents";

interface InlineHunk {
  id: number;
  /** Posisi dokumen: awal baris pertama yang diganti (atau titik sisip). */
  from: number;
  /** Akhir baris terakhir yang diganti (== from untuk sisipan murni). */
  to: number;
  oldCount: number;
  newLines: string[];
}

interface InlineState {
  sessionId: number;
  phase: "prompt" | "busy" | "diff";
  /** Awal & akhir wilayah yang diseleksi (baris penuh). */
  from: number;
  to: number;
  prompt: string;
  hunks: InlineHunk[];
  accepted: number;
  runId: string | null;
}

const setInline = StateEffect.define<InlineState | null>();
const dropHunk = StateEffect.define<number>();

let seq = 0;
const activeInlineRuns = new Set<string>();

export const inlineField = StateField.define<InlineState | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setInline)) value = e.value;
    if (value && tr.docChanged) {
      const m = tr.changes;
      value = {
        ...value,
        from: m.mapPos(value.from, -1),
        to: m.mapPos(value.to, 1),
        hunks: value.hunks.map((h) => ({ ...h, from: m.mapPos(h.from, -1), to: m.mapPos(h.to, 1) })),
      };
    }
    for (const e of tr.effects) {
      if (e.is(dropHunk) && value) value = { ...value, hunks: value.hunks.filter((h) => h.id !== e.value) };
    }
    return value;
  },
  provide: (f) => EditorView.decorations.from(f, (v) => (v ? buildDecorations(v) : Decoration.none)),
});

// ---------- Widget ----------

class PanelWidget extends WidgetType {
  constructor(readonly st: InlineState) {
    super();
  }
  eq(o: PanelWidget) {
    return o.st.phase === this.st.phase && o.st.prompt === this.st.prompt && o.st.hunks.length === this.st.hunks.length;
  }
  root: Root | null = null;
  toDOM(view: EditorView) {
    // Pembungkus memakai padding, bukan margin: CodeMirror tidak mengukur margin widget blok,
    // sehingga nomor baris akan bergeser.
    const wrap = document.createElement("div");
    wrap.className = "cm-ai-wrap";
    const box = document.createElement("div");
    box.className = `cm-ai-panel is-${this.st.phase}`;
    wrap.appendChild(box);
    const iconHost = document.createElement("span");
    iconHost.className = "cm-ai-kepi";
    this.root = createRoot(iconHost);
    this.root.render(createElement(ActiveAgentIcon, { size: 20, badge: true }));
    box.appendChild(iconHost);
    if (this.st.phase === "prompt") {
      const input = document.createElement("input");
      input.className = "cm-ai-input";
      input.placeholder = tl("Mau diubah jadi apa? (Enter kirim · Esc batal)");
      input.setAttribute("aria-label", tl("Perintah untuk AI"));
      input.value = this.st.prompt;
      input.addEventListener("keydown", (e) => {
        e.stopPropagation();
        if (e.key === "Enter" && input.value.trim()) void runInline(view, input.value.trim());
        if (e.key === "Escape") cancelInline(view);
      });
      box.appendChild(input);
      box.appendChild(button("Kirim", "cm-ai-btn is-primary", () => input.value.trim() && void runInline(view, input.value.trim())));
      box.appendChild(button("Batal", "cm-ai-btn", () => cancelInline(view)));
      requestAnimationFrame(() => input.focus());
    } else if (this.st.phase === "busy") {
      const t = document.createElement("span");
      t.className = "cm-ai-note";
      t.textContent = tl("AI lagi menulis perubahan untuk: “{prompt}”", { prompt: this.st.prompt });
      box.appendChild(t);
      box.appendChild(button("Batal", "cm-ai-btn", () => cancelInline(view)));
    } else {
      const t = document.createElement("span");
      t.className = "cm-ai-note";
      t.textContent = tl("{n} perubahan menunggu", { n: this.st.hunks.length });
      box.appendChild(t);
      box.appendChild(button("Terima semua", "cm-ai-btn is-primary", () => acceptAll(view), prettyKeys("Mod+Enter")));
      box.appendChild(button("Tolak semua", "cm-ai-btn", () => cancelInline(view), "Esc"));
    }
    return wrap;
  }
  destroy() {
    const r = this.root;
    this.root = null;
    if (r) queueMicrotask(() => r.unmount());
  }
  ignoreEvent() {
    return true;
  }
}

class AddedWidget extends WidgetType {
  constructor(readonly hunk: InlineHunk, readonly index: number, readonly total: number) {
    super();
  }
  eq(o: AddedWidget) {
    return o.hunk.id === this.hunk.id && o.index === this.index && o.total === this.total;
  }
  toDOM(view: EditorView) {
    const box = document.createElement("div");
    box.className = "cm-ai-hunk";
    for (const line of this.hunk.newLines) {
      const el = document.createElement("div");
      el.className = "cm-ai-add";
      el.textContent = line || " ";
      box.appendChild(el);
    }
    const bar = document.createElement("div");
    bar.className = "cm-ai-bar";
    const label = document.createElement("span");
    label.textContent = tl("Perubahan {i} dari {n}", { i: this.index + 1, n: this.total });
    bar.appendChild(label);
    bar.appendChild(button("Terima", "cm-ai-chip is-ok", () => acceptHunk(view, this.hunk.id)));
    bar.appendChild(button("Tolak", "cm-ai-chip is-no", () => rejectHunk(view, this.hunk.id)));
    box.appendChild(bar);
    return box;
  }
  ignoreEvent() {
    return true;
  }
}

function button(text: string, cls: string, run: () => void, kbd?: string) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = cls;
  b.textContent = tl(text);
  if (kbd) b.title = kbd;
  b.addEventListener("mousedown", (e) => e.preventDefault());
  b.addEventListener("click", run);
  return b;
}

function buildDecorations(st: InlineState): DecorationSet {
  const ranges = [];
  ranges.push(Decoration.widget({ widget: new PanelWidget(st), block: true, side: -1 }).range(st.from));
  if (st.phase !== "diff") {
    // Tandai wilayah yang akan diubah; hindari Decoration.mark kosong pada baris kosong.
    if (st.to > st.from) {
      ranges.push(Decoration.mark({ class: "cm-ai-region" }).range(st.from, st.to));
    } else {
      ranges.push(Decoration.line({ class: "cm-ai-region" }).range(st.from));
    }
  }
  st.hunks.forEach((h, i) => {
    if (h.oldCount > 0) {
      if (h.to > h.from) ranges.push(Decoration.mark({ class: "cm-ai-del" }).range(h.from, h.to));
      else ranges.push(Decoration.line({ class: "cm-ai-del" }).range(h.from));
    }
    ranges.push(Decoration.widget({ widget: new AddedWidget(h, i, st.hunks.length), block: true, side: 1 }).range(h.oldCount > 0 ? h.to : h.from));
  });
  return Decoration.set(ranges, true);
}

// ---------- Aksi ----------

const get = (view: EditorView) => view.state.field(inlineField, false) ?? null;

/** Buka kotak prompt untuk seleksi (atau baris kursor) di view ini. */
export function openInline(view: EditorView) {
  if (get(view)) return;
  const sel = view.state.selection.main;
  const from = view.state.doc.lineAt(sel.from).from;
  const to = view.state.doc.lineAt(sel.empty ? sel.from : sel.to - (sel.to > sel.from && view.state.doc.lineAt(sel.to).from === sel.to ? 1 : 0)).to;
  view.dispatch({ effects: setInline.of({ sessionId: ++seq, phase: "prompt", from, to, prompt: "", hunks: [], accepted: 0, runId: null }) });
}

function cancelInline(view: EditorView) {
  const st = get(view);
  if (st?.runId) {
    activeInlineRuns.delete(st.runId);
    void agentOnceCancelCall(st.runId).catch(() => {});
  }
  setState({ inlineClaudeBusy: activeInlineRuns.size > 0 });
  view.dispatch({ effects: setInline.of(null) });
  view.focus();
}

async function runInline(view: EditorView, prompt: string) {
  const st = get(view);
  if (!st) return;
  const s = getState();
  const activeAgent = agentNow();
  const { byokProfileName, byokProfileId } = useAgentSessions.getState();
  const tabByokId = activeSessionTab()?.byokProfileId ?? byokProfileId;
  const meta = agentMeta(activeAgent, byokProfileName);
  const cwd = effectiveCwd() || s.root || "";
  const originGroup = viewOf(0) === view ? 0 : viewOf(1) === view ? 1 : -1;
  const originPath = originGroup >= 0 ? shownPath(originGroup) : null;
  const originDocObj = originPath ? getDoc(originPath) ?? null : null;
  const originSessionId = st.sessionId;
  const tab = s.tabs[originPath || (s.groups[s.focusedGroup]?.active ?? "")];
  const path = originPath || tab?.id || "";
  const rel = cwd ? relative(cwd, path) : path;
  const original = view.state.sliceDoc(st.from, st.to);
  const startLine = view.state.doc.lineAt(st.from).number;
  const endLine = view.state.doc.lineAt(st.to).number;
  const full = view.state.doc.toString();

  type InlineTarget =
    | { kind: "view"; view: EditorView; state: EditorState }
    | { kind: "bg"; doc: NonNullable<typeof originDocObj>; group: number; state: EditorState };

  const locateTarget = (): InlineTarget | null => {
    if (originDocObj && originGroup >= 0) {
      if (getDoc(originDocObj.path) !== originDocObj) return null;
      const curView = viewOf(originGroup);
      if (curView && shownPath(originGroup) === originDocObj.path) {
        const cur = curView.state.field(inlineField, false);
        return cur?.sessionId === originSessionId ? { kind: "view", view: curView, state: curView.state } : null;
      }
      const otherGroup = originGroup === 0 ? 1 : 0;
      const otherView = viewOf(otherGroup);
      if (otherView && shownPath(otherGroup) === originDocObj.path) {
        const cur = otherView.state.field(inlineField, false);
        if (cur?.sessionId === originSessionId) return { kind: "view", view: otherView, state: otherView.state };
      }
      for (const g of [originGroup, otherGroup]) {
        const bg = originDocObj.states[g];
        if (bg?.field(inlineField, false)?.sessionId === originSessionId) {
          return { kind: "bg", doc: originDocObj, group: g, state: bg };
        }
      }
      return null;
    }
    const cur = view.state.field(inlineField, false);
    return cur?.sessionId === originSessionId ? { kind: "view", view, state: view.state } : null;
  };

  const applyToTarget = (target: InlineTarget, next: InlineState | null) => {
    const effects = setInline.of(next);
    if (target.kind === "view") {
      target.view.dispatch({ effects });
    } else {
      target.doc.states[target.group] = target.state.update({ effects }).state;
    }
  };

  if (!(await ensureConsent())) return;
  if (!locateTarget()) return;
  if (s.settings.claudeConfirm && !(await confirmDialog(tl("Kirim ke {name}?", { name: meta.name }), tl("Baris {from}–{to} dari {file} (plus isi berkas sebagai konteks) dan permintaanmu akan dikirim ke {name}. Agen tidak mengubah berkas apa pun; kamu yang memilih perubahan.", { from: startLine, to: endLine, file: rel || tl("berkas ini"), name: meta.name }), tl("Kirim")))) return;

  const beforeBusy = locateTarget();
  const curBefore = beforeBusy?.state.field(inlineField, false) ?? null;
  if (!beforeBusy || !curBefore || curBefore.phase !== "prompt") return;

  const context = full.length > 40_000 ? full.slice(0, 40_000) + "\n…(dipotong)" : full;
  const payload = [
    `You are helping edit the file ${rel || "(untitled)"}. Replace ONLY the marked part, as requested.`,
    "Reply with the replacement code for that part only: no explanation, no ``` fences and no lines outside that part. Keep the indentation style.",
    `### File contents (context)\n${context}`,
    `### Part to replace (lines ${startLine}–${endLine})\n${original}`,
    `### Permintaan\n${prompt}`,
  ].join("\n\n");
  const runId = `inline-${Date.now()}-${++seq}`;
  applyToTarget(beforeBusy, { ...curBefore, phase: "busy", prompt, runId });
  activeInlineRuns.add(runId);
  setState({ inlineClaudeBusy: true });
  const cfg =
    activeAgent === "claude"
      ? { model: s.settings.claudeInlineModel }
      : activeAgent === "acp"
        ? { command: s.settings.acpCommand }
        : activeAgent === "byok" && tabByokId
          ? { profileId: tabByokId }
          : undefined;
  try {
    const result = stripFences(await agentOnceCall(activeAgent, runId, cwd, payload, cfg));
    const afterCall = locateTarget();
    const cur = afterCall?.state.field(inlineField, false) ?? null;
    if (!afterCall || !cur || cur.runId !== runId) return; // dibatalkan atau tab ditutup
    const targetDoc = afterCall.state.doc;
    const curStartLine = targetDoc.lineAt(Math.min(cur.from, targetDoc.length)).number;
    const curEndLine = targetDoc.lineAt(Math.min(cur.to, targetDoc.length)).number;
    const hunks: InlineHunk[] = lineHunks(original, result).map((h) => {
      const first = targetDoc.line(Math.min(curStartLine + h.oldStart, targetDoc.lines));
      if (h.oldCount === 0) {
        // Sisipan murni: sebelum baris oldStart (atau setelah baris terakhir wilayah).
        const at = curStartLine + h.oldStart <= curEndLine ? first.from : targetDoc.line(Math.min(curEndLine, targetDoc.lines)).to;
        return { id: ++seq, from: at, to: at, oldCount: 0, newLines: h.newLines };
      }
      const last = targetDoc.line(Math.min(curStartLine + h.oldStart + h.oldCount - 1, targetDoc.lines));
      return { id: ++seq, from: first.from, to: last.to, oldCount: h.oldCount, newLines: h.newLines };
    });
    if (!hunks.length) {
      toast(tl("{name} tidak menyarankan perubahan untuk bagian ini.", { name: meta.short }));
      applyToTarget(afterCall, null);
    } else {
      applyToTarget(afterCall, { ...cur, phase: "diff", hunks, runId: null });
    }
  } catch (e) {
    const onErr = locateTarget();
    if (onErr?.state.field(inlineField, false)?.runId === runId) {
      toast(`${meta.short}: ${errMsg(e)}`, "error");
      applyToTarget(onErr, null);
    }
  } finally {
    activeInlineRuns.delete(runId);
    setState({ inlineClaudeBusy: activeInlineRuns.size > 0 });
  }
}

function applyHunk(view: EditorView, h: InlineHunk) {
  const doc = view.state.doc;
  const text = h.newLines.join("\n");
  if (h.oldCount === 0) {
    const line = doc.lineAt(h.from);
    // Sisip sebelum baris di posisi itu, atau sesudah baris terakhir bila titiknya di akhir baris.
    if (h.from === line.from) view.dispatch({ changes: { from: h.from, insert: text + "\n" }, effects: dropHunk.of(h.id), userEvent: "input.ai" });
    else view.dispatch({ changes: { from: h.from, insert: "\n" + text }, effects: dropHunk.of(h.id), userEvent: "input.ai" });
  } else if (!h.newLines.length) {
    // Hapus murni: ikut hapus jeda baris.
    const to = Math.min(h.to + 1, doc.length);
    const from = to === h.to && h.from > 0 ? h.from - 1 : h.from;
    view.dispatch({ changes: { from, to }, effects: dropHunk.of(h.id), userEvent: "delete.ai" });
  } else {
    view.dispatch({ changes: { from: h.from, to: h.to, insert: text }, effects: dropHunk.of(h.id), userEvent: "input.ai" });
  }
}

function finish(view: EditorView, total: number) {
  view.dispatch({ effects: setInline.of(null) });
  view.focus();
  if (total) {
    void import("../components/PenguinMascot").then((m) => m.flashPenguin("jempol", 2600));
    toast(tl("{n} perubahan dari AI diterapkan. {keys} untuk membatalkan.", { n: total, keys: prettyKeys("Mod+Z") }), "success");
  }
}

/** Setelah satu blok diputuskan: tutup bila semua sudah diputuskan. */
function afterDecision(view: EditorView, accepted: boolean) {
  const st = get(view);
  if (!st) return;
  const total = st.accepted + (accepted ? 1 : 0);
  if (st.hunks.length) view.dispatch({ effects: setInline.of({ ...st, accepted: total }) });
  else finish(view, total);
}

function acceptHunk(view: EditorView, id: number) {
  const h = get(view)?.hunks.find((x) => x.id === id);
  if (!h) return;
  applyHunk(view, h);
  afterDecision(view, true);
}

function rejectHunk(view: EditorView, id: number) {
  view.dispatch({ effects: dropHunk.of(id) });
  afterDecision(view, false);
}

function acceptAll(view: EditorView) {
  const st = get(view);
  if (!st) return;
  // Dari bawah ke atas supaya posisi blok di atasnya tidak bergeser; posisi dipetakan ulang tiap langkah.
  const ids = [...st.hunks].sort((a, b) => b.from - a.from).map((h) => h.id);
  for (const id of ids) {
    const h = get(view)?.hunks.find((x) => x.id === id);
    if (h) applyHunk(view, h);
  }
  finish(view, st.accepted + ids.length);
}

export function inlineActive(state: EditorState): boolean {
  return !!state.field(inlineField, false);
}

/** Ekstensi editor: field + tombol ⌘↵ (terima semua) dan Esc (batal/tolak semua). */
export function inlineClaude(): Extension {
  return [
    inlineField,
    Prec.highest(
      keymap.of([
        { key: "Mod-Enter", run: (v) => (get(v)?.phase === "diff" ? (acceptAll(v), true) : false) },
        { key: "Escape", run: (v) => (get(v) ? (cancelInline(v), true) : false) },
      ])
    ),
  ];
}

export const _test = { PanelWidget, runInline, cancelInline };
