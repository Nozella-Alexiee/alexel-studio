// Minimap kanvas dengan virtual scrolling, cache variabel CSS, slider viewport drag,
// indikator kursor aktif, penanda error, dan perubahan git.

import { forEachDiagnostic } from "@codemirror/lint";
import { EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { gitField } from "./gitGutter";

const WIDTH = 72;
const MIN_EDITOR_WIDTH_FOR_MINIMAP = 420;
const MIN_LINE_H = 1.25;
const MAX_LINE_H = 2.4;

function cssVar(style: CSSStyleDeclaration, name: string, fallback: string) {
  return style.getPropertyValue(name).trim() || fallback;
}

/**
 * Ikuti drag pointer di `el` sampai selesai. Selesai = pointerup, pointercancel (mis. sentuhan
 * dibatalkan OS), atau lostpointercapture; semua listener dilepas sekali saja. Mengembalikan
 * fungsi untuk mengakhiri drag secara manual (mis. plugin dihancurkan di tengah drag).
 */
export function trackPointerDrag(el: EventTarget, onMove: (ev: PointerEvent) => void, onEnd?: () => void): () => void {
  const ENDS = ["pointerup", "pointercancel", "lostpointercapture"] as const;
  const move = (ev: Event) => onMove(ev as PointerEvent);
  let done = false;
  const end = () => {
    if (done) return;
    done = true;
    el.removeEventListener("pointermove", move);
    for (const t of ENDS) el.removeEventListener(t, end);
    onEnd?.();
  };
  el.addEventListener("pointermove", move);
  for (const t of ENDS) el.addEventListener(t, end);
  return end;
}

interface MinimapMetrics {
  h: number;
  lines: number;
  lineH: number;
  startLine: number;
  visibleLines: number;
  sliderY: number;
  sliderH: number;
}

/** Compute virtual-scroll metrics so huge files (5k–50k+ lines) stay fully navigable. */
export function computeMinimapMetrics(h: number, lines: number, topLine: number, bottomLine: number): MinimapMetrics {
  const safeH = Math.max(1, h);
  const safeLines = Math.max(1, lines);
  const rawLineH = safeH / safeLines;
  const lineH = Math.min(MAX_LINE_H, Math.max(MIN_LINE_H, rawLineH));
  const visibleLines = Math.max(1, Math.floor(safeH / lineH));
  const l1 = Math.min(safeLines, Math.max(1, topLine));
  const l2 = Math.min(safeLines, Math.max(l1, bottomLine));
  let startLine = 1;
  if (safeLines > visibleLines) {
    const viewSpan = Math.max(1, l2 - l1 + 1);
    const maxScrollTopLine = Math.max(1, safeLines - viewSpan + 1);
    const ratio = maxScrollTopLine > 1 ? Math.min(1, Math.max(0, (l1 - 1) / (maxScrollTopLine - 1))) : 0;
    startLine = 1 + Math.round(ratio * (safeLines - visibleLines));
  }
  const sliderY = (l1 - startLine) * lineH;
  const sliderH = Math.min(safeH, Math.max(18, (l2 - l1 + 1) * lineH));
  return { h: safeH, lines: safeLines, lineH, startLine, visibleLines, sliderY, sliderH };
}

const plugin = ViewPlugin.fromClass(
  class {
    canvas: HTMLCanvasElement;
    raf = 0;
    timer = 0;
    endDrag: (() => void) | null = null;
    dragOffsetY = 0;
    grabbedSlider = false;
    ro: ResizeObserver;
    lastMetrics: MinimapMetrics | null = null;
    hovering = false;

    constructor(readonly view: EditorView) {
      this.canvas = document.createElement("canvas");
      this.canvas.className = "cm-alexel-minimap";
      this.canvas.setAttribute("aria-hidden", "true");
      view.dom.appendChild(this.canvas);
      this.canvas.addEventListener("pointerdown", this.onDown);
      this.canvas.addEventListener("pointerenter", this.onEnter);
      this.canvas.addEventListener("pointerleave", this.onLeave);
      this.ro = new ResizeObserver(() => this.schedule());
      this.ro.observe(view.dom);
      view.scrollDOM.addEventListener("scroll", this.schedule, { passive: true });
      this.schedule();
    }

    onEnter = () => {
      this.hovering = true;
      this.schedule();
    };

    onLeave = () => {
      this.hovering = false;
      this.schedule();
    };

    update(u: ViewUpdate) {
      if (u.docChanged) {
        clearTimeout(this.timer);
        this.timer = window.setTimeout(() => this.schedule(), 140);
      } else if (u.viewportChanged || u.geometryChanged || u.selectionSet || u.transactions.some((t) => t.effects.length)) {
        this.schedule();
      }
    }

    schedule = () => {
      if (this.raf) return;
      this.raf = requestAnimationFrame(() => {
        this.raf = 0;
        this.draw();
      });
    };

    metrics(): MinimapMetrics {
      const { view } = this;
      const doc = view.state.doc;
      const h = view.dom.clientHeight;
      const top = view.lineBlockAtHeight(view.scrollDOM.scrollTop);
      const bottom = view.lineBlockAtHeight(view.scrollDOM.scrollTop + view.scrollDOM.clientHeight);
      const l1 = doc.lineAt(top.from).number;
      const l2 = doc.lineAt(bottom.to).number;
      return computeMinimapMetrics(h, doc.lines, l1, l2);
    }

    draw() {
      const { view, canvas } = this;
      const tooNarrow = view.dom.clientWidth > 0 && view.dom.clientWidth < MIN_EDITOR_WIDTH_FOR_MINIMAP;
      view.dom.classList.toggle("cm-alexel-minimap-hidden", tooNarrow);
      if (tooNarrow) return;
      const dpr = window.devicePixelRatio || 1;
      const m = this.metrics();
      if (view.dom.clientHeight <= 0) return;
      this.lastMetrics = m;
      const { h, lines, lineH, startLine, visibleLines, sliderY, sliderH } = m;
      if (canvas.width !== WIDTH * dpr || canvas.height !== Math.round(h * dpr)) {
        canvas.width = WIDTH * dpr;
        canvas.height = Math.round(h * dpr);
        canvas.style.height = `${h}px`;
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, WIDTH, h);

      // Cache resolved CSS vars once per frame instead of inside per-hunk / per-diagnostic loops.
      const style = getComputedStyle(view.dom);
      const cFg = cssVar(style, "--minimap-fg", "rgba(150,160,180,.35)");
      const cGitAdd = cssVar(style, "--git-add", "#3fb950");
      const cGitMod = cssVar(style, "--git-mod", "#d29922");
      const cGitDel = cssVar(style, "--git-del", "#f85149");
      const cDanger = cssVar(style, "--danger", "#f43");
      const cWarning = cssVar(style, "--warning", "#f59e0b");
      const cView = cssVar(style, "--minimap-view", "rgba(120,140,200,.14)");
      const cAccent = cssVar(style, "--accent", "#58a6ff");

      const doc = view.state.doc;
      const endLine = Math.min(lines, startLine + visibleLines);
      const barH = Math.max(1, lineH * 0.72);
      ctx.fillStyle = cFg;
      for (let i = startLine; i <= endLine; i++) {
        const text = doc.line(i).text;
        const trimmed = text.trim();
        if (!trimmed) continue;
        const indent = text.length - text.trimStart().length;
        const x = 6 + Math.min(indent, 40) * 0.9;
        const w = Math.min(WIDTH - x - 5, trimmed.length * 0.9);
        ctx.fillRect(x, (i - startLine) * lineH, Math.max(w, 1.5), barH);
      }

      // Git markers on left edge.
      const git = view.state.field(gitField, false);
      if (git) {
        for (const c of git.changes) {
          ctx.fillStyle = c.type === "add" ? cGitAdd : c.type === "mod" ? cGitMod : cGitDel;
          if (c.type === "del") {
            if (c.at >= startLine && c.at <= endLine) ctx.fillRect(0, (c.at - startLine) * lineH - 1, 3, 2);
          } else if (c.to >= startLine && c.from <= endLine) {
            const from = Math.max(startLine, c.from);
            const to = Math.min(endLine, c.to);
            ctx.fillRect(0, (from - startLine) * lineH, 3, Math.max(2, (to - from + 1) * lineH));
          }
        }
      }

      // Diagnostics markers on right edge.
      forEachDiagnostic(view.state, (d, from) => {
        const ln = doc.lineAt(Math.min(from, doc.length)).number;
        if (ln < startLine || ln > endLine) return;
        ctx.fillStyle = d.severity === "error" ? cDanger : cWarning;
        ctx.fillRect(WIDTH - 5, (ln - startLine) * lineH - 1, 5, Math.max(3, lineH));
      });

      // Active cursor line indicator.
      const cursorLine = doc.lineAt(view.state.selection.main.head).number;
      if (cursorLine >= startLine && cursorLine <= endLine) {
        ctx.fillStyle = cAccent;
        ctx.fillRect(0, (cursorLine - startLine) * lineH, WIDTH, 1.5);
      }

      // Draggable viewport slider.
      ctx.fillStyle = cView;
      ctx.fillRect(0, sliderY, WIDTH, sliderH);
      ctx.globalAlpha = this.hovering || this.endDrag ? 0.55 : 0.25;
      ctx.strokeStyle = cAccent;
      ctx.lineWidth = 1;
      ctx.strokeRect(0.5, sliderY + 0.5, WIDTH - 1, Math.max(1, sliderH - 1));
      ctx.globalAlpha = 1;
    }

    scrollTo(clientY: number) {
      const rect = this.canvas.getBoundingClientRect();
      const m = this.lastMetrics ?? this.metrics();
      const targetY = clientY - rect.top - (this.grabbedSlider ? this.dragOffsetY : 0);
      let line: number;
      if (m.lines > m.visibleLines) {
        const trackH = Math.max(1, m.h - m.sliderH);
        const ratio = Math.min(1, Math.max(0, targetY / trackH));
        line = Math.min(m.lines, Math.max(1, Math.round(1 + ratio * (m.lines - 1))));
      } else {
        line = Math.min(m.lines, Math.max(1, Math.round(m.startLine + targetY / m.lineH)));
      }
      const pos = this.view.state.doc.line(line).from;
      this.view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: this.grabbedSlider ? "start" : "center" }) });
    }

    onDown = (e: PointerEvent) => {
      e.preventDefault();
      this.endDrag?.();
      const rect = this.canvas.getBoundingClientRect();
      const y = e.clientY - rect.top;
      const m = this.lastMetrics ?? this.metrics();
      this.grabbedSlider = y >= m.sliderY && y <= m.sliderY + m.sliderH;
      this.dragOffsetY = this.grabbedSlider ? y - m.sliderY : 0;
      this.canvas.classList.add("is-dragging");
      this.canvas.setPointerCapture(e.pointerId);
      this.endDrag = trackPointerDrag(
        this.canvas,
        (ev) => this.scrollTo(ev.clientY),
        () => {
          this.canvas.classList.remove("is-dragging");
          this.endDrag = null;
          this.grabbedSlider = false;
          this.schedule();
        }
      );
      this.scrollTo(e.clientY);
    };

    destroy() {
      this.endDrag?.();
      this.endDrag = null;
      cancelAnimationFrame(this.raf);
      clearTimeout(this.timer);
      this.ro.disconnect();
      this.view.scrollDOM.removeEventListener("scroll", this.schedule);
      this.canvas.removeEventListener("pointerenter", this.onEnter);
      this.canvas.removeEventListener("pointerleave", this.onLeave);
      this.view.dom.classList.remove("cm-alexel-minimap-hidden");
      this.canvas.remove();
    }
  }
);

export const minimap = [
  plugin,
  EditorView.theme({ ".cm-scroller": { marginRight: `${WIDTH}px` } }),
];
