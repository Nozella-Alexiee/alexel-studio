// Penanganan permintaan (`ui/*` yang butuh jawaban) dan peristiwa dari extension host.

import { COMMANDS, openPalette } from "../app/commands";
import * as A from "../app/actions";
import * as E from "../app/editorCommands";
import { runTarget, toggleTerminal } from "../app/run";
import { clearOutput, logOutput, useOutput } from "../app/output";
import * as docs from "../editor/documents";
import { uriToPath } from "../editor/lsp";
import { convertSnippetBody } from "../extensions/registry";
import { api, openExternal } from "../lib/ipc";
import { basename } from "../lib/paths";
import { ask, getState, promptDialog, setLayout, setProblemsFrom, setState, stickyToast, toast, type Problem } from "../state/store";
import { tl } from "../i18n";
import { applyHostDecorations, clearHostDecorations, defineDecorationType, removeDecorationType, refreshHostDiagnostics } from "./features";
import { hostNotify } from "./client";
import { useExtHost, type HostChatParticipant, type HostExtMcpDef, type HostLmTool, type HostNotebookController, type HostProvider, type InputBoxSessionState, type QuickPickSessionState, type StatusItem } from "./state";
import * as wv from "./webview";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const SEVERITY: Problem["severity"][] = ["error", "warning", "info", "info"];

/** Perintah bawaan VS Code yang sering dipanggil ekstensi → padanannya di Alexel Studio. */
async function builtinCommand(command: string, args: Any[]): Promise<unknown> {
  const first = args[0] as Any;
  const asPath = (v: Any): string | null => (v && typeof v === "object" && "$uri" in v ? uriToPath(String(v.$uri)) : typeof v === "string" ? v : null);
  switch (command) {
    case "vscode.open":
    case "vscode.openWith": {
      const p = asPath(first);
      if (p && /^https?:/i.test(String(first?.$uri ?? first))) return openExternal(String(first.$uri ?? first));
      if (p) await A.openFile(p);
      return undefined;
    }
    case "vscode.openFolder": {
      const p = asPath(first);
      if (p) await A.openProject(p);
      return undefined;
    }
    case "vscode.diff": {
      const leftArg = args[0] as { $uri?: string; fsPath?: string; text?: string; label?: string } | string | undefined;
      const rightArg = args[1] as { $uri?: string; fsPath?: string; text?: string; label?: string } | string | undefined;
      const titleArg = typeof args[2] === "string" ? args[2] : undefined;
      const resolveSide = async (arg: typeof leftArg): Promise<{ text: string; path: string | null; label: string }> => {
        if (typeof arg === "string") {
          const p = uriToPath(arg);
          const openText = docs.currentText(p);
          if (openText !== null) return { text: openText, path: p, label: basename(p) };
          const text = await api.readText(p).then((r) => r.content).catch(() => "");
          return { text, path: p, label: basename(p) };
        }
        const p = arg?.fsPath ?? (arg?.$uri ? uriToPath(String(arg.$uri)) : null);
        const label = arg?.label ?? (p ? basename(p) : tl("Dokumen"));
        if (typeof arg?.text === "string") return { text: arg.text, path: p, label };
        if (p) {
          const openText = docs.currentText(p);
          if (openText !== null) return { text: openText, path: p, label };
          const text = await api.readText(p).then((r) => r.content).catch(() => "");
          return { text, path: p, label };
        }
        return { text: "", path: null, label };
      };
      const [left, right] = await Promise.all([resolveSide(leftArg), resolveSide(rightArg)]);
      const filename = right.path ? basename(right.path) : left.path ? basename(left.path) : undefined;
      const title = titleArg ?? (filename ? `${left.label} ↔ ${right.label}` : tl("Bandingkan"));
      (await import("../panels/compare")).openCompare({
        title,
        filename,
        leftLabel: left.label,
        rightLabel: right.label,
        left: left.text,
        right: right.text,
      });
      return undefined;
    }
    case "editor.action.formatDocument":
    case "editor.action.format":
      return E.format();
    case "editor.action.rename":
      return E.rename();
    case "editor.action.revealDefinition":
    case "editor.action.goToDeclaration":
      return E.definition();
    case "editor.action.goToReferences":
    case "editor.action.referenceSearch.trigger":
      return E.references();
    case "editor.action.triggerSuggest": {
      const { startCompletion } = await import("@codemirror/autocomplete");
      const v = docs.viewOf(getState().focusedGroup);
      if (v) startCompletion(v);
      return undefined;
    }
    case "workbench.action.newGroupRight":
    case "workbench.action.splitEditor":
    case "workbench.action.splitEditorRight":
      return A.splitEditor();
    case "workbench.action.reloadWindow":
      location.reload();
      return undefined;
    case "workbench.action.openSettings":
    case "workbench.action.openSettings2":
    case "workbench.action.openGlobalSettings":
      return A.openSettings();
    case "workbench.action.openSettingsJson":
      return A.openSettingsJson();
    case "workbench.action.showCommands":
      return openPalette(">");
    case "workbench.action.quickOpen":
      return openPalette("");
    case "workbench.action.files.save":
      return getState().groups[getState().focusedGroup]?.active ? docs.saveDocument(getState().groups[getState().focusedGroup].active!) : undefined;
    case "workbench.action.files.saveAll":
      return A.saveAll();
    case "workbench.action.closeActiveEditor": {
      const id = getState().groups[getState().focusedGroup]?.active;
      return id ? A.closeTab(id, getState().focusedGroup) : undefined;
    }
    case "workbench.view.explorer":
      return A.toggleSidebar("files");
    case "workbench.view.extensions":
      return A.toggleSidebar("ext");
    case "workbench.view.scm":
      return A.toggleSidebar("git");
    case "workbench.view.search":
      return A.toggleSidebar("search");
    case "workbench.action.terminal.toggleTerminal":
    case "workbench.action.terminal.new":
      return toggleTerminal();
    case "workbench.extensions.installExtension": {
      const id = String(first ?? "");
      const [ns, ...rest] = id.split(".");
      if (!ns || !rest.length) throw new Error("ID ekstensi tidak valid");
      return (await import("../extensions/install")).installExtension(ns, rest.join("."));
    }
    case "workbench.action.openWalkthrough":
    case "workbench.action.focusActiveEditorGroup":
    case "workbench.action.output.toggleOutput":
      return undefined;
  }
  // Perintah Alexel Studio sendiri (id registry).
  const own = COMMANDS.find((c) => c.id === command);
  if (own) return own.run();
  throw new Error(`command '${command}' not found`);
}

const pathOf = (uri: string) => uriToPath(uri);

export async function handleRequest(m: string, p: Any): Promise<unknown> {
  switch (m) {
    case "ui/message": {
      const kind = p.level === "error" ? "error" : p.level === "warn" ? "info" : "info";
      const text = String(p.text);
      const items: string[] = p.items ?? [];
      if (!items.length) {
        toast(text, kind);
        return null;
      }
      if (items.length === 1 && !p.modal) {
        return new Promise((resolve) => {
          let done = false;
          const finish = (v: number | null) => !done && ((done = true), resolve(v));
          toast(text, kind, { label: items[0], run: () => finish(0) });
          setTimeout(() => finish(null), 9500);
        });
      }
      const r = await ask({ kind: "choice", title: p.source ? String(p.source) : tl("Pesan dari ekstensi"), message: text, danger: p.level === "error", choices: items.map((label, i) => ({ id: String(i), label })), cancelLabel: tl("Tutup") });
      return typeof r === "string" ? Number(r) : null;
    }
    case "ui/quickPick":
      getState().quickPick?.resolve(null);
      return new Promise((resolve) => setState({ quickPick: { items: p.items, canPickMany: !!p.canPickMany, placeHolder: p.placeHolder, title: p.title, resolve } }));
    case "ui/inputBox": {
      let first = true;
      const r = await promptDialog(String(p.title ?? p.prompt ?? tl("Masukkan nilai")), {
        message: p.title && p.prompt ? String(p.prompt) : undefined,
        defaultValue: p.value,
        placeholder: p.placeHolder,
        password: Boolean(p.password),
        validate: () => (first && p.error ? ((first = false), String(p.error)) : null),
      });
      return r;
    }
    case "ui/applyEdit": {
      let ok = true;
      for (const f of p.files as { uri: string; edits: docs.WireEdit[] }[]) ok = (await docs.applyTextEdits(pathOf(f.uri), f.edits)) && ok;
      return ok;
    }
    case "ui/saveAll":
      await A.saveAll();
      return null;
    case "ui/showDocument": {
      const sel = p.selection as { s: { l: number; c: number } } | null;
      await A.openFile(pathOf(p.uri), { line: sel ? sel.s.l + 1 : undefined, col: sel ? sel.s.c + 1 : undefined });
      return null;
    }
    case "ui/setSelections":
      docs.setSelectionsAt(pathOf(p.uri), p.selections);
      return null;
    case "ui/insertSnippet": {
      const path = pathOf(p.uri);
      const g = [0, 1].find((i) => docs.shownPath(i) === path);
      const v = g === undefined ? null : docs.viewOf(g);
      if (!v) return false;
      const { snippet } = await import("@codemirror/autocomplete");
      const at = (pos: { l: number; c: number }) => Math.min(v.state.doc.line(Math.max(1, Math.min(pos.l + 1, v.state.doc.lines))).from + Math.max(0, pos.c), v.state.doc.length);
      const from = p.range ? at(p.range.s) : v.state.selection.main.from;
      const to = p.range ? Math.max(from, at(p.range.e)) : v.state.selection.main.to;
      snippet(convertSnippetBody(p.snippet))(v, { label: "snippet" }, from, to);
      return true;
    }
    case "ui/executeCommand":
      return builtinCommand(String(p.command), p.args ?? []);
    case "ui/configUpdate": {
      const cur = getState().settings.extSettings ?? {};
      const next = { ...cur };
      if (p.value === null) delete next[p.key];
      else next[p.key] = p.value;
      A.updateSettings({ extSettings: next });
      return null;
    }
    case "ui/runTask": {
      await runTarget({ id: `ext-task:${p.label}`, label: String(p.label), command: String(p.command), cwd: String(p.cwd), kind: "task", detail: tl("Task ekstensi") });
      return null;
    }
    case "ui/terminalCreate": {
      const { newTerminal } = await import("../terminal/terminals");
      const { platform } = await import("../lib/ipc");
      const isWin = platform === "win32";
      const quoteArg = (arg: string) =>
        isWin
          ? /^[\w@%+=:,./\\-]+$/.test(arg) ? arg : `"${arg.replace(/"/g, '""')}"`
          : /^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, "'\\''")}'`;
      const env =
        p.env && typeof p.env === "object"
          ? Object.fromEntries(Object.entries(p.env as Record<string, unknown>).filter(([, v]) => typeof v === "string" || v === null).map(([k, v]) => [k, v === null ? "" : (v as string)]))
          : undefined;
      const argsList = Array.isArray(p.shellArgs)
        ? p.shellArgs.map(String)
        : typeof p.shellArgs === "string" && p.shellArgs.trim()
          ? [p.shellArgs]
          : [];
      const cmd = p.shellPath ? [quoteArg(String(p.shellPath)), ...argsList.map(quoteArg)].join(" ") : undefined;
      const key = await newTerminal({
        kind: "shell",
        title: p.name || "Terminal",
        cwd: p.cwd,
        command: cmd,
        env,
        focus: false,
      });
      terminalKeys.set(p.id, key);
      const pid = getState().terminals.find((t) => t.key === key)?.pid ?? undefined;
      return { key, pid };
    }
    case "ui/startDebugging": {
      const [dbg, dbgState] = await Promise.all([import("../debug/debug"), import("../debug/state")]);
      await dbg.startDebug(p.config);
      return dbgState.isDebugging();
    }
    case "ui/stopDebugging": {
      const dbg = await import("../debug/debug");
      await dbg.stopDebug();
      return true;
    }
    case "ui/debugCustomRequest": {
      const dbg = await import("../debug/debug");
      return dbg.debugCustomRequest(String(p.command ?? ""), p.args);
    }
    case "ui/ptyVirtualCreate": {
      const { createVirtualTerminal } = await import("../terminal/terminals");
      const id = Number(p.id);
      const res = await createVirtualTerminal({
        title: String(p.name ?? "Custom Task"),
        focus: false,
        onInput: (data) => hostNotify("pty/virtualInput", { id, data }),
        onResize: (columns, rows) => hostNotify("pty/virtualResize", { id, columns, rows }),
        onClose: () => {
          virtualTerminalKeys.delete(id);
          hostNotify("pty/virtualClose", { id });
        },
      });
      virtualTerminalKeys.set(id, res.key);
      return { columns: res.columns, rows: res.rows };
    }
    case "ui/showNotebookDocument": {
      await A.openFile(pathOf(String(p.uri ?? "")));
      return true;
    }
    case "ui/closeTabs": {
      const ids = Array.isArray(p.ids) ? (p.ids as string[]) : [];
      const st = getState();
      for (const id of ids) {
        const gIdx = st.groups.findIndex((g) => g.tabs.includes(id));
        if (gIdx >= 0) A.closeTab(id, gIdx);
      }
      return ids.length > 0;
    }
  }
  throw new Error(`permintaan host tidak dikenal: ${m}`);
}

const terminalKeys = new Map<number, string>();
const virtualTerminalKeys = new Map<number, string>();
const channelOwners = new Map<string, string>();
const progressToasts = new Map<number, () => void>();

export function handleEvent(e: string, p: Any) {
  const host = useExtHost;
  switch (e) {
    case "ui/output": {
      const name = String(p.channel ?? "Extension Host");
      if (p.source) channelOwners.set(name, p.source);
      if (p.clear) clearOutput(name);
      if (p.text) logOutput(name, String(p.text));
      break;
    }
    case "ui/outputShow":
      useOutput.setState({ channel: String(p.channel) });
      A.togglePanel("output");
      break;
    case "ui/statusItem":
      host.setState((s) => {
        const status = { ...s.status };
        if (p.removed) delete status[p.id];
        else status[p.id] = { ...(status[p.id] ?? {}), ...p } as StatusItem;
        return { status };
      });
      break;
    case "ui/diagnostics": {
      const items = (p.items as Any[]).map((d): Problem => ({ line: d.range.s.l + 1, col: d.range.s.c + 1, message: String(d.message), severity: SEVERITY[d.severity] ?? "error", source: d.source ?? String(p.owner).split(":")[0] }));
      const path = pathOf(p.uri);
      setProblemsFrom(`host:${p.owner}`, path, items);
      hostDiagRaw.set(`${p.owner}|${path}`, p.items);
      if (!p.items.length) hostDiagRaw.delete(`${p.owner}|${path}`);
      refreshHostDiagnostics(path);
      break;
    }
    case "ui/decorationType":
      if (p.removed) removeDecorationType(p.key);
      else defineDecorationType(p.key, p.options);
      break;
    case "ui/decorations":
      applyHostDecorations(pathOf(p.uri), p.type, p.items);
      break;
    case "ui/providerRegistered":
      host.setState((s) => {
        const providers = { ...s.providers };
        if (p.removed) delete providers[p.id];
        else providers[p.id] = p as HostProvider;
        return { providers };
      });
      break;
    case "ui/commandRegistered":
      host.setState((s) => ({ commands: { ...s.commands, [p.id]: { id: p.id, owner: p.owner } } }));
      break;
    case "ui/setContext":
      host.setState((s) => ({ contexts: { ...s.contexts, [p.key]: p.value } }));
      break;
    case "ui/languageConfiguration":
      host.setState((s) => ({ languageConfigs: { ...s.languageConfigs, [p.language]: p.configuration } }));
      break;
    case "ui/extensionActivated":
      host.setState((s) => ({ activated: { ...s.activated, [p.id]: p.ms }, failed: Object.fromEntries(Object.entries(s.failed).filter(([k]) => k !== p.id)) }));
      break;
    case "ui/extensionFailed":
      host.setState((s) => ({ failed: { ...s.failed, [p.id]: p.error } }));
      toast(tl("Ekstensi {id} gagal aktif: {error}", { id: p.id, error: p.error }), "error");
      break;
    case "ui/progress": {
      if (p.done) {
        progressToasts.get(p.id)?.();
        progressToasts.delete(p.id);
        host.setState((s) => {
          const progress = { ...s.progress };
          delete progress[p.id];
          return { progress };
        });
        break;
      }
      host.setState((s) => ({ progress: { ...s.progress, [p.id]: { title: p.title ?? s.progress[p.id]?.title, message: p.message ?? s.progress[p.id]?.message, percent: p.percent ?? s.progress[p.id]?.percent, location: p.location ?? s.progress[p.id]?.location ?? 15 } } }));
      if (!progressToasts.has(p.id) && p.location !== 10 && p.location !== 1) progressToasts.set(p.id, stickyToast(`${p.title ?? ""}${p.message ? ` — ${p.message}` : ""}`));
      break;
    }
    case "ui/terminalSend": {
      const key = p.key ?? terminalKeys.get(p.id);
      if (key) void import("../terminal/terminals").then((m) => m.writeToKey?.(key, p.text + (p.newline ? "\r" : "")));
      break;
    }
    case "ui/terminalShow": {
      const key = p.key ?? terminalKeys.get(p.id);
      if (key) {
        setLayout({ panel: true, panelTab: "terminal" });
        setState({ activeTerminal: key });
        if (!p.preserveFocus) {
          void import("../terminal/terminals").then((m) => m.focusTerminal(key));
        }
      }
      break;
    }
    case "ui/terminalDispose": {
      const key = p.key ?? terminalKeys.get(p.id);
      if (p.id !== undefined) terminalKeys.delete(p.id);
      if (key) void import("../terminal/terminals").then((m) => m.closeTerminal(key));
      break;
    }
    case "ui/webviewViewRegistered":
      host.setState((s) => {
        const webviewViews = { ...s.webviewViews };
        if (p.removed) delete webviewViews[p.viewId];
        else webviewViews[p.viewId] = { owner: p.owner };
        return { webviewViews };
      });
      break;
    case "ui/treeRegistered":
      host.setState((s) => {
        const treeViews = { ...s.treeViews };
        if (p.removed) delete treeViews[p.viewId];
        else treeViews[p.viewId] = { owner: p.owner, version: 0 };
        return { treeViews };
      });
      break;
    case "ui/treeChanged":
      host.setState((s) => (s.treeViews[p.viewId] ? { treeViews: { ...s.treeViews, [p.viewId]: { ...s.treeViews[p.viewId], version: s.treeViews[p.viewId].version + 1 } } } : {}));
      break;
    case "ui/treeViewMeta":
      host.setState((s) =>
        s.treeViews[p.viewId]
          ? {
              treeViews: {
                ...s.treeViews,
                [p.viewId]: {
                  ...s.treeViews[p.viewId],
                  ...(p.title !== undefined ? { title: String(p.title) } : {}),
                  ...(p.description !== undefined ? { description: String(p.description) } : {}),
                  ...(p.message !== undefined ? { message: String(p.message) } : {}),
                },
              },
            }
          : {}
      );
      break;
    case "ui/webview": {
      if (p.op === "create" && p.viewId) wv.registerViewWebview(p.id, p.viewId, p.title, p.viewType, p.owner, p.host, p.retainContextWhenHidden !== false);
      else if (p.op === "create") wv.openWebviewTab(p.id, p.title, p.viewType, p.owner, p.column, p.host, Boolean(p.retainContextWhenHidden));
      else if (p.op === "html") {
        const curRev = wv.useWebviews.getState().panels[p.id]?.rev ?? 0;
        const nextRev = curRev + 1;
        wv.markWebviewReloading(p.id, nextRev);
        wv.useWebviews.setState((s) => (s.panels[p.id] ? { panels: { ...s.panels, [p.id]: { ...s.panels[p.id], rev: nextRev, hasHtml: true } } } : {}));
      } else if (p.op === "title") {
        wv.useWebviews.setState((s) => (s.panels[p.id] ? { panels: { ...s.panels, [p.id]: { ...s.panels[p.id], title: p.title } } } : {}));
        const tid = wv.webviewTabId(p.id);
        setState((s) => (s.tabs[tid] ? { tabs: { ...s.tabs, [tid]: { ...s.tabs[tid], name: p.title } } } : {}));
      } else if (p.op === "post") wv.postToWebview(p.id, p.message);
      else if (p.op === "icon") wv.useWebviews.setState((s) => (s.panels[p.id] ? { panels: { ...s.panels, [p.id]: { ...s.panels[p.id], icon: p.icon ?? undefined, iconLight: p.iconLight ?? undefined } } } : {}));
      else if (p.op === "reveal") A.showTab(wv.webviewTabId(p.id));
      else if (p.op === "dispose") wv.closeWebviewTab(p.id);
      break;
    }
    case "ui/tests":
      void import("./tests").then((t) => t.onTestsSnapshot(p.controllers));
      break;
    case "ui/testRun":
      void import("./tests").then((t) => t.onTestRun(p));
      break;
    case "ui/revealView": {
      const viewId = String(p.viewId ?? "");
      void import("../extensions/registry").then(({ useExtensions }) => {
        let containerId: string | undefined;
        let location = "secondarySidebar";
        if (viewId) {
          for (const e of useExtensions.getState().list) {
            const views = (e.contributes?.views ?? {}) as Record<string, { id?: string }[]>;
            for (const [cid, list] of Object.entries(views)) {
              if (Array.isArray(list) && list.some((v) => v?.id === viewId)) {
                containerId = cid;
                break;
              }
            }
            if (containerId) {
              const vcs = (e.contributes?.viewsContainers ?? {}) as Record<string, { id?: string }[]>;
              for (const [loc, list] of Object.entries(vcs)) {
                if (Array.isArray(list) && list.some((c) => c?.id === containerId)) {
                  location = loc;
                  break;
                }
              }
              break;
            }
          }
        }
        if (containerId && location === "activitybar") {
          setLayout({ sidebar: true, sideView: `ext:${containerId}` });
        } else if (containerId) {
          setLayout({ right: true, rightView: "extviews", extContainer: containerId });
        } else {
          setLayout({ right: true, rightView: "extviews" });
        }
      });
      break;
    }
    case "ui/reveal": {
      const sel = p.range as { s: { l: number; c: number } };
      void A.openFile(pathOf(p.uri), { line: sel.s.l + 1, col: sel.s.c + 1 });
      break;
    }
    case "ui/fileDecorationsChanged":
      host.setState((s) => ({
        fileDecorationsVersion: s.fileDecorationsVersion + 1,
        fileDecorations: {},
      }));
      break;
    case "ui/scmUpdated":
      host.setState((s) => {
        const next = { ...s.scmControllers };
        const id = String(p.key ?? p.id ?? "");
        if (!id) return {};
        if (p.removed) delete next[id];
        else next[id] = { id: String(p.id ?? id), label: p.label, owner: p.owner, count: p.count, groups: p.groups };
        return { scmControllers: next };
      });
      break;
    case "ui/commentThreadUpdated":
      host.setState((s) => {
        const next = { ...s.commentThreads };
        const id = String(p.threadId ?? p.id ?? "");
        if (!id) return {};
        if (p.removed) delete next[id];
        else next[id] = { id, uri: p.uri, range: p.range, comments: p.comments ?? [], label: p.label, canReply: p.canReply, owner: p.owner };
        return { commentThreads: next };
      });
      break;
    case "ui/debugProviderRegistered":
      host.setState((s) => {
        const next = { ...s.debugProviders };
        const id = Number(p.id);
        if (!Number.isFinite(id)) return {};
        if (p.removed) delete next[id];
        else next[id] = { id, kind: String(p.kind ?? ""), debugType: String(p.debugType ?? ""), owner: p.owner };
        return { debugProviders: next };
      });
      break;
    case "ui/envCollectionChanged":
      host.setState((s) => {
        const extId = String(p.extId ?? "");
        if (!extId) return {};
        const next = { ...s.envCollections };
        const entries = Array.isArray(p.entries) ? p.entries : [];
        if (!entries.length) delete next[extId];
        else next[extId] = { persistent: !!p.persistent, description: p.description, entries };
        return { envCollections: next };
      });
      break;
    case "ui/inputBoxSession":
      host.setState((s) => {
        const id = Number(p.id);
        if (p.op === "dispose") {
          return s.inputBoxSession?.id === id ? { inputBoxSession: null } : {};
        }
        const st = (p.state ?? {}) as Omit<InputBoxSessionState, "id" | "owner">;
        return {
          inputBoxSession: {
            id,
            owner: p.owner,
            ...st,
          },
        };
      });
      break;
    case "ui/quickPickSession":
      host.setState((s) => {
        const id = Number(p.id);
        if (p.op === "dispose") {
          return s.quickPickSession?.id === id ? { quickPickSession: null } : {};
        }
        const st = (p.state ?? {}) as Omit<QuickPickSessionState, "id" | "owner">;
        return {
          quickPickSession: {
            id,
            owner: p.owner,
            ...st,
          },
        };
      });
      break;
    case "ui/ptyVirtualWrite": {
      const key = virtualTerminalKeys.get(Number(p.id));
      if (key) void import("../terminal/terminals").then((m) => m.writeVirtualTerminal(key, String(p.data ?? "")));
      break;
    }
    case "ui/ptyVirtualName": {
      const key = virtualTerminalKeys.get(Number(p.id));
      if (key) void import("../terminal/terminals").then((m) => m.renameVirtualTerminal(key, String(p.name ?? "")));
      break;
    }
    case "ui/ptyVirtualShow": {
      const key = virtualTerminalKeys.get(Number(p.id));
      if (key) void import("../terminal/terminals").then((m) => m.showVirtualTerminal(key, !!p.preserveFocus));
      break;
    }
    case "ui/ptyVirtualClose": {
      const id = Number(p.id);
      const key = virtualTerminalKeys.get(id);
      virtualTerminalKeys.delete(id);
      if (key) void import("../terminal/terminals").then((m) => m.closeVirtualTerminal(key, typeof p.exitCode === "number" ? p.exitCode : undefined));
      break;
    }
    case "ui/lmToolRegistered":
      host.setState((s) => {
        const name = String(p.name ?? "");
        if (!name) return {};
        return {
          lmTools: {
            ...s.lmTools,
            [name]: {
              name,
              owner: p.owner,
              displayName: p.displayName,
              description: p.description,
              inputSchema: p.inputSchema,
              tags: Array.isArray(p.tags) ? p.tags : [],
            } as HostLmTool,
          },
        };
      });
      break;
    case "ui/lmToolDisposed":
      host.setState((s) => {
        const name = String(p.name ?? "");
        if (!name || !(name in s.lmTools)) return {};
        const next = { ...s.lmTools };
        delete next[name];
        return { lmTools: next };
      });
      break;
    case "ui/extMcpDefinitions":
      host.setState((s) => {
        const id = String(p.id ?? "");
        if (!id) return {};
        const next = { ...s.extMcpDefinitions };
        if (p.removed || !Array.isArray(p.definitions) || !p.definitions.length) delete next[id];
        else next[id] = p.definitions as HostExtMcpDef[];
        return { extMcpDefinitions: next };
      });
      break;
    case "ui/chatParticipantRegistered":
      host.setState((s) => {
        const id = String(p.id ?? "");
        if (!id) return {};
        const next = { ...s.chatParticipants };
        if (p.removed) delete next[id];
        else next[id] = { id, owner: p.owner, name: p.name, fullName: p.fullName, description: p.description, commands: p.commands } as HostChatParticipant;
        return { chatParticipants: next };
      });
      break;
    case "ui/notebookControllerRegistered":
      host.setState((s) => {
        const id = String(p.id ?? "");
        if (!id) return {};
        const next = { ...s.notebookControllers };
        if (p.removed) delete next[id];
        else {
          next[id] = {
            id,
            notebookType: String(p.notebookType ?? "jupyter-notebook"),
            label: String(p.label ?? id),
            description: p.description,
            detail: p.detail,
            supportedLanguages: Array.isArray(p.supportedLanguages) ? p.supportedLanguages : undefined,
            owner: p.owner,
          } as HostNotebookController;
        }
        return { notebookControllers: next };
      });
      break;
    case "ui/notebookCellOutput":
      void import("../notebook/kernel").then((k) =>
        k.handleExtNotebookOutput({
          uri: String(p.uri ?? ""),
          path: pathOf(String(p.uri ?? "")),
          cellIndex: Number(p.cellIndex),
          cellId: typeof p.cellId === "string" ? p.cellId : undefined,
          op: String(p.op ?? "replace") as "start" | "end" | "clear" | "replace" | "append",
          outputs: Array.isArray(p.outputs) ? p.outputs : undefined,
          executionOrder: typeof p.executionOrder === "number" ? p.executionOrder : undefined,
        })
      );
      break;
  }
}

let uiGeneration = 0;

/** Bersihkan semua sisa UI milik host lama secara sinkron (bebas race saat host mulai ulang). */
export function clearHostUi() {
  const gen = ++uiGeneration;
  wv.clearAllWebviews();
  clearHostDecorations();
  const paths = new Set<string>();
  for (const k of hostDiagRaw.keys()) paths.add(k.slice(k.indexOf("|") + 1));
  const owners = new Set<string>();
  for (const k of hostDiagRaw.keys()) owners.add(k.slice(0, k.indexOf("|")));
  hostDiagRaw.clear();
  for (const o of owners) for (const path of paths) setProblemsFrom(`host:${o}`, path, []);
  for (const path of paths) refreshHostDiagnostics(path);
  for (const done of progressToasts.values()) done();
  progressToasts.clear();
  terminalKeys.clear();
  virtualTerminalKeys.clear();
  channelOwners.clear();
  useExtHost.setState({ inputBoxSession: null, quickPickSession: null });
  void import("./tests").then((t) => {
    if (gen === uiGeneration) t.resetTests();
  });
}

/** Diagnostik mentah dari host (untuk ditampilkan sebagai garis bergelombang di editor). */
export const hostDiagRaw = new Map<string, Any[]>();
