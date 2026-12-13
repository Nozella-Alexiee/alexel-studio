// Interactive AST Call Hierarchy tree powered by the isolated SQLite FTS5/AST worker.
// Supports Incoming Calls (callers) and Outgoing Calls (callees) with lazy recursive expansion.

import { ArrowDownLeft, ArrowUpRight, ChevronDown, ChevronRight, RefreshCw, Search } from "lucide-react";
import React, { useCallback, useEffect, useRef, useState } from "react";
import * as A from "../app/actions";
import { tl } from "../i18n";
import { api, errMsg, type CallHierarchyItem, type CallHierarchyResult, type WorkspaceSymbolHit } from "../lib/ipc";
import { setState, toast, useStore } from "../state/store";

const ancestorKey = (filePath: string | null | undefined, name: string) => `${filePath ?? ""}:${name}`;

function CallTreeNode({
  item,
  root,
  direction,
  depth,
  ancestors,
}: {
  item: CallHierarchyItem;
  root: string;
  direction: "incoming" | "outgoing";
  depth: number;
  ancestors: Set<string>;
}) {
  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [children, setChildren] = useState<CallHierarchyItem[] | null>(item.children ?? null);

  const selfKey = ancestorKey(item.path, item.name);
  const isCycle = ancestors.has(selfKey);
  const canExpand = depth < 4 && !isCycle && item.kind !== "unknown";

  const loadChildren = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.codebaseCallHierarchy(root, item.name, item.path, 1);
      setChildren(direction === "incoming" ? res.incoming : res.outgoing);
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setLoading(false);
    }
  };

  const toggleExpand = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!canExpand) return;
    if (expanded) {
      setExpanded(false);
      return;
    }
    setExpanded(true);
    if (children !== null && !error) return;
    await loadChildren();
  };

  const nextAncestors = new Set(ancestors);
  nextAncestors.add(selfKey);

  return (
    <li className="ch-node">
      <div
        className="ch-row"
        style={{ paddingLeft: 6 + depth * 12 }}
        onClick={() => void A.openFile(item.path, { line: direction === "incoming" ? item.callSiteLine : item.line })}
        title={`${item.signature}\n${item.rel}:${item.callSiteLine}`}
      >
        <button
          type="button"
          className="ch-toggle"
          disabled={!canExpand}
          aria-label={expanded ? tl("Tutup") : tl("Buka")}
          onClick={(e) => void toggleExpand(e)}
        >
          {canExpand ? expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} /> : <span className="ch-dot" />}
        </button>
        <span className="ch-kind">{item.kind === "unknown" ? "fn" : item.kind.slice(0, 3)}</span>
        <span className="ch-name">{item.name}</span>
        <span className="ch-loc">
          {item.rel}:{direction === "incoming" ? item.callSiteLine : item.line}
        </span>
      </div>
      {expanded && (
        <ul className="ch-list">
          {loading ? (
            <li className="ch-empty" style={{ paddingLeft: 20 + depth * 12 }}>
              {tl("Memuat…")}
            </li>
          ) : error ? (
            <li className="ch-empty tone-danger-fg" role="alert" style={{ paddingLeft: 20 + depth * 12 }}>
              <span>{error}</span>{" "}
              <button
                type="button"
                className="link-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  void loadChildren();
                }}
              >
                {tl("Coba lagi")}
              </button>
            </li>
          ) : children && children.length > 0 ? (
            children.map((c, idx) => (
              <CallTreeNode
                key={`${c.path}:${c.name}:${c.callSiteLine}:${idx}`}
                item={c}
                root={root}
                direction={direction}
                depth={depth + 1}
                ancestors={nextAncestors}
              />
            ))
          ) : (
            <li className="ch-empty" style={{ paddingLeft: 20 + depth * 12 }}>
              {direction === "incoming" ? tl("Tidak ada pemanggil lain.") : tl("Tidak ada panggilan keluar.")}
            </li>
          )}
        </ul>
      )}
    </li>
  );
}

export function CallHierarchyView() {
  const root = useStore((s) => s.root);
  const req = useStore((s) => s.callHierarchy);
  const [query, setQuery] = useState(req?.symbol ?? "");
  const [direction, setDirection] = useState<"incoming" | "outgoing">(req?.direction ?? "incoming");
  const [result, setResult] = useState<CallHierarchyResult | null>(null);
  const [suggestions, setSuggestions] = useState<WorkspaceSymbolHit[]>([]);
  const [loading, setLoading] = useState(false);
  const [reindexing, setReindexing] = useState(false);
  const aliveRef = useRef(true);
  const reqSeqRef = useRef(0);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const loadHierarchy = useCallback(
    async (symbol: string, filePath?: string | null) => {
      const seq = ++reqSeqRef.current;
      if (!root || !symbol.trim()) {
        setResult(null);
        setLoading(false);
        return;
      }
      setLoading(true);
      try {
        const res = await api.codebaseCallHierarchy(root, symbol.trim(), filePath ?? null, 1);
        if (!aliveRef.current || reqSeqRef.current !== seq) return;
        setResult(res);
      } catch (e) {
        if (!aliveRef.current || reqSeqRef.current !== seq) return;
        toast(errMsg(e), "error");
        setResult(null);
      } finally {
        if (aliveRef.current && reqSeqRef.current === seq) setLoading(false);
      }
    },
    [root]
  );

  useEffect(() => {
    if (!req) return;
    setQuery(req.symbol);
    if (req.direction) setDirection(req.direction);
    if (req.symbol) void loadHierarchy(req.symbol, req.filePath);
  }, [req, loadHierarchy]);

  useEffect(() => {
    if (!root || !query.trim()) {
      setSuggestions([]);
      return;
    }
    let live = true;
    const t = setTimeout(() => {
      void api
        .codebaseSymbols(root, query.trim(), 12)
        .then((list) => {
          if (live) setSuggestions(list);
        })
        .catch(() => {});
    }, 120);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [root, query]);

  if (!root) {
    return <div className="hint pad-x">{tl("Buka folder project dulu.")}</div>;
  }

  const pickSymbol = (sym: string, filePath?: string | null) => {
    setQuery(sym);
    setSuggestions([]);
    setState({ callHierarchy: { symbol: sym, filePath: filePath ?? null, direction } });
  };

  const reindex = async () => {
    setReindexing(true);
    try {
      const r = await api.codebaseReindex(root);
      toast(tl("Indeks codebase diperbarui ({files} berkas, {symbols} simbol)", { files: r.files, symbols: r.symbols }), "success");
      if (query.trim()) await loadHierarchy(query.trim(), req?.filePath);
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setReindexing(false);
    }
  };

  const activeItems = result ? (direction === "incoming" ? result.incoming : result.outgoing) : [];

  return (
    <div className="ch-root">
      <div className="ch-bar">
        <div className="ch-search">
          <Search size={12} aria-hidden />
          <input
            className="ch-input"
            value={query}
            placeholder={tl("Nama simbol…")}
            aria-label={tl("Cari simbol Call Hierarchy")}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && query.trim()) {
                e.preventDefault();
                pickSymbol(query.trim());
              }
            }}
          />
        </div>
        <button
          type="button"
          className="icon-btn"
          title={tl("Indeks ulang codebase")}
          aria-label={tl("Indeks ulang codebase")}
          disabled={reindexing}
          onClick={() => void reindex()}
        >
          <RefreshCw size={13} className={reindexing ? "spin" : ""} />
        </button>
      </div>

      {suggestions.length > 0 && query.trim() !== result?.symbol && (
        <div className="ch-suggest">
          {suggestions.slice(0, 6).map((s) => (
            <button
              key={`${s.path}:${s.line}:${s.name}`}
              type="button"
              className="ch-suggest-item"
              onClick={() => pickSymbol(s.name, s.path)}
            >
              <span className="ch-name">{s.name}</span>
              <span className="ch-loc">
                {s.rel}:{s.line}
              </span>
            </button>
          ))}
        </div>
      )}

      <div className="ch-dir" role="tablist" aria-label={tl("Arah Call Hierarchy")}>
        <button
          type="button"
          role="tab"
          aria-selected={direction === "incoming"}
          className={`ch-dir-btn ${direction === "incoming" ? "is-on" : ""}`}
          onClick={() => setDirection("incoming")}
        >
          <ArrowDownLeft size={12} aria-hidden />
          <span>{tl("Dipanggil oleh")}</span>
          {result && <span className="ch-count">{result.incoming.length}</span>}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={direction === "outgoing"}
          className={`ch-dir-btn ${direction === "outgoing" ? "is-on" : ""}`}
          onClick={() => setDirection("outgoing")}
        >
          <ArrowUpRight size={12} aria-hidden />
          <span>{tl("Memanggil")}</span>
          {result && <span className="ch-count">{result.outgoing.length}</span>}
        </button>
      </div>

      {loading ? (
        <div className="hint pad-x">{tl("Menganalisis graf panggilan…")}</div>
      ) : !result ? (
        <div className="hint pad-x">
          {tl("Ketik nama fungsi/metode atau klik kanan simbol di editor → Tampilkan Call Hierarchy.")}
        </div>
      ) : (
        <div className="ch-body">
          {result.definitions.length > 0 && (
            <div className="ch-defs">
              {result.definitions.slice(0, 3).map((d) => (
                <button
                  key={`${d.path}:${d.line}`}
                  type="button"
                  className="ch-def-pill"
                  onClick={() => void A.openFile(d.path, { line: d.line, col: d.col })}
                  title={d.signature}
                >
                  <span className="ch-kind">{d.kind.slice(0, 3)}</span>
                  <span className="ch-name">{d.name}</span>
                  <span className="ch-loc">
                    {d.rel}:{d.line}
                  </span>
                </button>
              ))}
            </div>
          )}

          {activeItems.length === 0 ? (
            <div className="hint pad-x">
              {direction === "incoming" ? tl("Tidak ditemukan pemanggil di workspace.") : tl("Tidak ditemukan panggilan keluar di simbol ini.")}
            </div>
          ) : (
            <ul className="ch-list" role="tree" aria-label="Call Hierarchy">
              {(() => {
                const rootAncestors = new Set<string>();
                for (const d of result.definitions) rootAncestors.add(ancestorKey(d.path, d.name));
                if (req?.filePath) rootAncestors.add(ancestorKey(req.filePath, result.symbol));
                if (rootAncestors.size === 0) rootAncestors.add(ancestorKey("", result.symbol));
                return activeItems.map((it, idx) => (
                  <CallTreeNode
                    key={`${it.path}:${it.name}:${it.callSiteLine}:${idx}`}
                    item={it}
                    root={root}
                    direction={direction}
                    depth={0}
                    ancestors={rootAncestors}
                  />
                ));
              })()}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
