// Tampilan pohon dari ekstensi (vscode.window.registerTreeDataProvider / createTreeView), mis. Todo Tree.
// Setiap tampilan jadi satu bagian yang bisa dilipat; isinya diambil lazy dari extension host.

import { ChevronDown, ChevronRight, File, Folder, Layers } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Empty, Spinner } from "../components/ui";
import { hostCall } from "../exthost/client";
import { evalWhen, whenContext } from "../exthost/commands";
import { useExtHost } from "../exthost/state";
import { isExtDisabled, useExtensions } from "../extensions/registry";
import { useActiveContainer } from "./ExtContainerTabs";
import { useExtContainers, type ExtViewEntry } from "../exthost/views";
import { useWebviews } from "../exthost/webviewState";
import WebviewFrame from "./WebviewFrame";
import { toast, setLayout, setState } from "../state/store";
import { tl } from "../i18n";

interface Node {
  key: string;
  label: string;
  description?: string;
  collapsible: number;
  command?: { command: string; arguments?: unknown[] };
  contextValue?: string;
  tooltip?: string;
  icon?: string;
  resource?: string;
}

function ViewTitleActions({ viewId }: { viewId: string }) {
  const list = useExtensions((s) => s.list);
  const contexts = useExtHost((s) => s.contexts);
  const ctx = { ...whenContext(), ...contexts, view: viewId };
  const actions: { command: string; title: string }[] = [];
  for (const e of list) {
    if (isExtDisabled(e.id)) continue;
    const menus = (e.contributes?.menus ?? {}) as Record<string, { command?: string; when?: string; group?: string }[]>;
    const entries = menus["view/title"];
    if (!Array.isArray(entries)) continue;
    for (const m of entries) {
      if (!m?.command || (m.when && !evalWhen(m.when, ctx))) continue;
      if (!m.group || !m.group.startsWith("navigation")) continue;
      const decl = e.commands?.find((c) => c.command === m.command);
      if (decl && !actions.some((a) => a.command === decl.command)) {
        actions.push({ command: decl.command, title: decl.title });
      }
    }
  }
  if (!actions.length) return null;
  return (
    <span className="row" style={{ gap: 2, marginLeft: "auto" }}>
      {actions.slice(0, 4).map((a) => (
        <button
          key={a.command}
          type="button"
          className="btn btn-xs"
          title={a.title}
          onClick={(e) => {
            e.stopPropagation();
            void hostCall("command/execute", { id: a.command, args: [] }).catch((err) => toast(String(err instanceof Error ? err.message : err), "error"));
          }}
        >
          {a.title.length > 12 ? a.title.slice(0, 11) + "…" : a.title}
        </button>
      ))}
    </span>
  );
}

function ViewsWelcome({ viewId }: { viewId: string }) {
  const list = useExtensions((s) => s.list);
  const contexts = useExtHost((s) => s.contexts);
  const ctx = { ...whenContext(), ...contexts, view: viewId };
  const lines: string[] = [];
  for (const e of list) {
    if (isExtDisabled(e.id)) continue;
    const arr = (e.contributes?.viewsWelcome ?? []) as { view?: string; contents?: string; when?: string }[];
    if (!Array.isArray(arr)) continue;
    for (const w of arr) {
      if (w?.view === viewId && w.contents && (!w.when || evalWhen(w.when, ctx))) {
        lines.push(w.contents);
      }
    }
  }
  if (!lines.length) return <div className="hint pad-x">{tl("Kosong.")}</div>;
  return (
    <div className="hint pad" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      {lines.map((line, i) => {
        const m = line.match(/\[([^\]]+)\]\(command:([^)\s]+)\)/);
        if (m) {
          const [full, label, cmd] = m;
          const [before, after] = line.split(full);
          return (
            <div key={i} style={{ fontSize: 12 }}>
              {before}
              <button
                type="button"
                className="link-btn"
                onClick={() => void hostCall("command/execute", { id: cmd, args: [] }).catch((err) => toast(String(err instanceof Error ? err.message : err), "error"))}
              >
                {label}
              </button>
              {after}
            </div>
          );
        }
        return <div key={i} style={{ fontSize: 12 }}>{line}</div>;
      })}
    </div>
  );
}

function Children({ viewId, parent, depth, version }: { viewId: string; parent?: string; depth: number; version: number }) {
  const [nodes, setNodes] = useState<Node[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    hostCall<Node[]>("tree/children", { viewId, element: parent })
      .then((n) => alive && (setErr(null), setNodes(n)))
      .catch((e) => alive && setErr(e instanceof Error ? e.message : String(e)));
    return () => {
      alive = false;
    };
  }, [viewId, parent, version]);
  if (err) return <div className="hint pad-x">{err}</div>;
  if (!nodes) return <div style={{ paddingLeft: 12 + depth * 12 }}><Spinner size={11} /></div>;
  if (!nodes.length && depth === 0) return <ViewsWelcome viewId={viewId} />;
  return (
    <>
      {nodes.map((n) => (
        <TreeNode key={n.key} viewId={viewId} node={n} depth={depth} version={version} />
      ))}
    </>
  );
}

function TreeNode({ viewId, node, depth, version }: { viewId: string; node: Node; depth: number; version: number }) {
  const [open, setOpen] = useState(node.collapsible === 2);
  const expandable = node.collapsible > 0;
  const click = useCallback(() => {
    if (expandable) setOpen((o) => !o);
    if (node.command) void hostCall("command/execute", { id: node.command.command, args: node.command.arguments ?? [] }).catch((e) => toast(String(e instanceof Error ? e.message : e), "error"));
  }, [expandable, node.command]);
  return (
    <>
      <button className="tree-row ext-tree-row" style={{ paddingLeft: 8 + depth * 12 }} onClick={click} title={node.tooltip ?? node.label}>
        <span className="tree-chev">{expandable ? open ? <ChevronDown size={12} aria-hidden /> : <ChevronRight size={12} aria-hidden /> : null}</span>
        {node.resource ? <File size={13} aria-hidden /> : expandable ? <Folder size={13} aria-hidden /> : null}
        <span className="ext-tree-label">{node.label}</span>
        {node.description && <span className="ext-tree-desc">{node.description}</span>}
      </button>
      {expandable && open && <Children viewId={viewId} parent={node.key} depth={depth + 1} version={version} />}
    </>
  );
}

function WebviewResolver({ viewId, title, onError }: { viewId: string; title: string; onError: (viewId: string, msg: string | null) => void }) {
  const id = useWebviews((s) => s.views[viewId]);
  const onErrRef = useRef(onError);
  onErrRef.current = onError;
  const attemptedRef = useRef<string | null>(null);
  useEffect(() => {
    if (id !== undefined) {
      attemptedRef.current = null;
      onErrRef.current(viewId, null);
      return;
    }
    if (attemptedRef.current === viewId) return;
    attemptedRef.current = viewId;
    onErrRef.current(viewId, null);
    let alive = true;
    hostCall("webviewView/resolve", { viewId, title }).catch((e) => {
      if (alive) onErrRef.current(viewId, e instanceof Error ? e.message : String(e));
    });
    return () => {
      alive = false;
    };
  }, [viewId, title, id]);
  if (id !== undefined) return null;
  return <div className="pad"><Spinner size={12} /></div>;
}

export default function ExtViewsPanel({ containerId, all = false }: { containerId?: string; all?: boolean }) {
  const active = useActiveContainer(all);
  const containers = useExtContainers();
  const container = containerId ? containers.find((c) => c.id === containerId) ?? null : active;
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [wvErrs, setWvErrs] = useState<Record<string, string | null>>({});
  const rootRef = useRef<HTMLDivElement>(null);
  const [slotRects, setSlotRects] = useState<Record<number, { top: number; left: number; width: number; height: number }>>({});
  const setWvErr = useCallback((viewId: string, msg: string | null) => {
    setWvErrs((p) => (p[viewId] === msg ? p : { ...p, [viewId]: msg }));
  }, []);
  const views = useExtHost((s) => s.treeViews);
  const resolvedWebviews = useWebviews((s) => s.views);

  // Scope retained sidebar webviews STRICTLY to containers owned by THIS panel location
  // so left (activitybar) and right panels NEVER mount duplicate iframes that hijack `frames`.
  const ownedContainers = containerId
    ? containers.filter((c) => c.id === containerId)
    : containers.filter((c) => all || c.location !== "activitybar");
  const ownedWebviewViews: ExtViewEntry[] = ownedContainers.flatMap((c) => c.views.filter((v) => v.kind === "webview"));
  const ownedWebviewIds = [...new Set(ownedWebviewViews.map((v) => resolvedWebviews[v.id]).filter((x): x is number => x !== undefined))];
  const activeWebviewIds = new Set(
    container
      ? container.views
          .filter((v) => v.kind === "webview" && !closed.has(v.id))
          .map((v) => resolvedWebviews[v.id])
          .filter((x): x is number => x !== undefined)
      : []
  );

  const single = Boolean(container && container.views.length === 1);
  const singleWebview = Boolean(container && single && container.views[0].kind === "webview");
  const activeSlotSig = [...activeWebviewIds].sort((a, b) => a - b).join(",");
  const closedSig = [...closed].sort().join(",");

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root || singleWebview) {
      setSlotRects((prev) => (Object.keys(prev).length ? {} : prev));
      return;
    }
    const measure = () => {
      const base = root.getBoundingClientRect();
      const next: Record<number, { top: number; left: number; width: number; height: number }> = {};
      for (const slot of root.querySelectorAll<HTMLElement>("[data-wv-slot]")) {
        const id = Number(slot.dataset.wvSlot);
        if (!Number.isFinite(id)) continue;
        const r = slot.getBoundingClientRect();
        next[id] = {
          top: Math.round(r.top - base.top),
          left: Math.round(r.left - base.left),
          width: Math.max(0, Math.round(r.width)),
          height: Math.max(0, Math.round(r.height)),
        };
      }
      setSlotRects((prev) => {
        const pk = Object.keys(prev);
        const nk = Object.keys(next);
        if (pk.length === nk.length && nk.every((k) => {
          const a = prev[Number(k)];
          const b = next[Number(k)];
          return a && b && a.top === b.top && a.left === b.left && a.width === b.width && a.height === b.height;
        })) {
          return prev;
        }
        return next;
      });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(root);
    for (const slot of root.querySelectorAll<HTMLElement>("[data-wv-slot]")) ro.observe(slot);
    root.addEventListener("scroll", measure, true);
    return () => {
      ro.disconnect();
      root.removeEventListener("scroll", measure, true);
    };
  }, [container?.id, singleWebview, activeSlotSig, closedSig]);

  if (!container) {
    return (
      <Empty icon={<Layers size={24} />} title={tl("Tampilan ekstensi")}>
        <p>{tl("Belum ada tampilan dari ekstensi. Pasang ekstensi dari Open VSX atau .vsix.")}</p>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => {
            setState({
              ecosystemTab: "extensions",
              ...(typeof window !== "undefined" && window.innerWidth < 960 ? { narrowPanel: "side" as const } : {}),
            });
            setLayout({ sidebar: true, sideView: "ext" });
          }}
        >
          {tl("Pasang ekstensi dari Open VSX atau .vsix")}
        </button>
      </Empty>
    );
  }
  const entries = container.views;

  // Keep all resolved owned webviews mounted in a single stable keyed layer so switching tabs
  // NEVER unmounts/reloads iframes and hidden views keep real dimensions (visibility: hidden, NOT display: none).
  return (
    <div ref={rootRef} className={single ? "ext-views ext-views-single" : "ext-views"} style={{ position: "relative" }}>
      {!single && (
        <div className="side-head">
          <span className="side-title">{container.title}</span>
          {entries.length > 0 && <ViewTitleActions viewId={entries[0].id} />}
        </div>
      )}
      {singleWebview && (
        <>
          <WebviewResolver
            viewId={entries[0].id}
            title={entries[0].name}
            onError={setWvErr}
          />
          {wvErrs[entries[0].id] && <div className="hint pad-x">{wvErrs[entries[0].id]}</div>}
        </>
      )}
      {!single && (
        <div className="ext-views-body">
          {entries.map(({ id, name, kind }) => {
            const isClosed = closed.has(id);
            const wvId = kind === "webview" ? resolvedWebviews[id] : undefined;
            return (
              <section key={id} className={kind === "webview" && !isClosed ? "ext-view-web" : ""}>
                <button className="git-section-head ext-view-head" onClick={() => setClosed((c) => { const n = new Set(c); if (n.has(id)) n.delete(id); else n.add(id); return n; })} aria-expanded={!isClosed}>
                  {isClosed ? <ChevronRight size={12} aria-hidden /> : <ChevronDown size={12} aria-hidden />}
                  <span>{name}</span>
                  <ViewTitleActions viewId={id} />
                </button>
                {!isClosed && kind === "tree" && (
                  <div className="side-scroll">
                    <Children viewId={id} depth={0} version={views[id]?.version ?? 0} />
                  </div>
                )}
                {!isClosed && kind === "webview" && (
                  <>
                    <WebviewResolver
                      viewId={id}
                      title={name}
                      onError={setWvErr}
                    />
                    {wvErrs[id] && <div className="hint pad-x">{wvErrs[id]}</div>}
                    {wvId !== undefined && <div style={{ flex: 1, minHeight: 120 }} data-wv-slot={wvId} />}
                  </>
                )}
              </section>
            );
          })}
        </div>
      )}
      {single && !singleWebview && (
        <div className="side-scroll">
          <Children viewId={entries[0].id} depth={0} version={views[entries[0].id]?.version ?? 0} />
        </div>
      )}
      <div
        className="ext-wv-layer"
        style={{ position: "absolute", inset: 0, pointerEvents: "none" }}
      >
        {ownedWebviewIds.map((id) => {
          const rect = slotRects[id];
          const isVis = activeWebviewIds.has(id) && (singleWebview || Boolean(rect && rect.width > 0 && rect.height > 0));
          return (
            <div
              key={id}
              aria-hidden={!isVis}
              style={
                singleWebview && isVis
                  ? { position: "absolute", inset: 0, display: "flex", flexDirection: "column", pointerEvents: "auto", visibility: "visible", zIndex: 1 }
                  : isVis && rect
                    ? { position: "absolute", top: rect.top, left: rect.left, width: rect.width, height: rect.height, display: "flex", flexDirection: "column", pointerEvents: "auto", visibility: "visible", zIndex: 1 }
                    : { position: "absolute", inset: 0, display: "flex", flexDirection: "column", visibility: "hidden", pointerEvents: "none", zIndex: -1 }
              }
            >
              <WebviewFrame id={id} className="webview-frame webview-side" visible={isVis} />
            </div>
          );
        })}
      </div>
    </div>
  );
}
