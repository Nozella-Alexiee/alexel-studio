// Type Hierarchy Modal: displays LSP or local fallback supertypes and subtypes,
// allowing instant navigation to any declaration.

import { EditorView } from "@codemirror/view";
import { GitFork, X } from "lucide-react";
import { useRef } from "react";
import * as A from "../app/actions";
import { useFocusTrap } from "../components/Overlays";
import * as docs from "../editor/documents";
import { closeTypeHierarchy, setTypeHierarchyDirection, useTypeHierarchy, type TypeHierarchyNode } from "../editor/typeHierarchy";
import { tl } from "../i18n";
import { basename } from "../lib/paths";
import { getState } from "../state/store";

export function TypeHierarchyView() {
  const st = useTypeHierarchy();
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef, closeTypeHierarchy, st.open);
  if (!st.open) return null;

  const list = st.direction === "supertypes" ? st.supertypes : st.subtypes;

  const jump = (n: TypeHierarchyNode) => {
    closeTypeHierarchy();
    if (n.path) {
      void A.openFile(n.path, { line: n.line, col: n.col });
      return;
    }
    const v = docs.viewOf(getState().focusedGroup);
    if (!v) return;
    const line = Math.min(v.state.doc.lines, Math.max(1, n.line));
    const pos = Math.min(v.state.doc.line(line).from + Math.max(0, n.col - 1), v.state.doc.length);
    v.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: "center" }) });
    v.focus();
  };

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && closeTypeHierarchy()}>
      <div ref={dialogRef} className="dialog type-hierarchy-modal" role="dialog" aria-modal="true" aria-label={tl("Type Hierarchy")}>
        <header className="modal-head">
          <GitFork size={15} aria-hidden />
          <h2>
            {tl("Type Hierarchy")}
            {st.root ? `: ${st.root.name}` : ""}
          </h2>
          <span className="count-badge">{st.source === "lsp" ? "LSP" : tl("Lokal")}</span>
          <span className="spacer" />
          <button className="icon-btn" aria-label={tl("Tutup")} onClick={closeTypeHierarchy}>
            <X size={15} />
          </button>
        </header>
        <div className="th-tabs" role="tablist">
          <button
            role="tab"
            aria-selected={st.direction === "supertypes"}
            className={`panel-tab ${st.direction === "supertypes" ? "is-active" : ""}`}
            onClick={() => setTypeHierarchyDirection("supertypes")}
          >
            {tl("Supertypes")} <span className="count-badge">{st.supertypes.length}</span>
          </button>
          <button
            role="tab"
            aria-selected={st.direction === "subtypes"}
            className={`panel-tab ${st.direction === "subtypes" ? "is-active" : ""}`}
            onClick={() => setTypeHierarchyDirection("subtypes")}
          >
            {tl("Subtypes")} <span className="count-badge">{st.subtypes.length}</span>
          </button>
        </div>
        <div className="th-body">
          {st.loading ? (
            <p className="hint pad">{tl("Memuat hierarki tipe…")}</p>
          ) : !list.length ? (
            <p className="hint pad">{tl("Tidak ada relasi tipe yang ditemukan.")}</p>
          ) : (
            <ul className="th-list">
              {list.map((n, i) => (
                <li key={`${n.name}-${n.path}-${n.line}-${i}`}>
                  <button type="button" className="th-item" onClick={() => jump(n)}>
                    <span className="count-badge">{n.kind}</span>
                    <strong className="mono">{n.name}</strong>
                    <span className="hint ellipsis">
                      {n.path ? `${basename(n.path)}:${n.line}` : `:${n.line}`}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
