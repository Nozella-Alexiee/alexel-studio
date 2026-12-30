// Render syntax-highlighted code snippets to PNG using Monaco's tokenizer and a direct <canvas> painter.

export interface SnapshotOptions {
  title: string;
  lineNumbers: boolean;
  chrome: boolean;
  padding: number;
  fontSize: number;
  background: "design" | "accent" | "transparent";
  scale: number;
}

interface Span {
  text: string;
  color: string;
}

function css(name: string, fallback: string) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

/** Clamp snapshot lines to at most 400 lines so canvas dimensions stay within browser limits. */
export function clampSnapshotLines(
  text: string,
  selectionRange?: { startLine: number; endLine: number } | null
): { lines: string[]; firstLine: number; endLine: number } {
  const allLines = text.replace(/\r\n/g, "\n").split("\n");
  const firstLine = selectionRange ? Math.max(1, Math.min(selectionRange.startLine, allLines.length)) : 1;
  const rawEnd = selectionRange ? Math.max(firstLine, Math.min(allLines.length, selectionRange.endLine)) : allLines.length;
  const endLine = Math.min(rawEnd, firstLine + 399);
  return { lines: allLines.slice(firstLine - 1, endLine), firstLine, endLine };
}

function monacoTokenColor(type: string, fg: string): string {
  const t0 = type.toLowerCase();
  if (t0.includes("comment")) return css("--syn-comment", fg);
  if (t0.includes("keyword")) return css("--syn-keyword", fg);
  if (t0.includes("string")) return css("--syn-string", fg);
  if (t0.includes("regexp")) return css("--syn-regexp", fg);
  if (t0.includes("number")) return css("--syn-number", fg);
  if (t0.includes("type") || t0.includes("class")) return css("--syn-type", fg);
  if (t0.includes("function") || t0.includes("method")) return css("--syn-function", fg);
  if (t0.includes("operator")) return css("--syn-operator", fg);
  if (t0.includes("delimiter") || t0.includes("bracket")) return css("--syn-punct", fg);
  if (t0.includes("tag")) return css("--syn-tag", fg);
  if (t0.includes("attribute.name")) return css("--syn-attr", fg);
  return fg;
}

function drawSnapshotCanvas(lines: Span[][], firstLine: number, o: SnapshotOptions): HTMLCanvasElement {
  while (lines.length > 1 && !lines[lines.length - 1].some((sp) => sp.text.trim())) lines.pop();
  const indents = lines.filter((l) => l.map((s) => s.text).join("").trim()).map((l) => (l.map((s) => s.text).join("").match(/^ */)?.[0].length ?? 0));
  const common = indents.length ? Math.min(...indents) : 0;
  if (common > 0) {
    for (const l of lines) {
      let cut = common;
      while (cut > 0 && l.length) {
        const sp = l[0];
        const n = Math.min(cut, sp.text.length);
        sp.text = sp.text.slice(n);
        cut -= n;
        if (!sp.text) l.shift();
      }
    }
  }

  const font = css("--font-mono", "Menlo, monospace");
  const lh = Math.round(o.fontSize * 1.6);
  const measure = document.createElement("canvas").getContext("2d")!;
  measure.font = `${o.fontSize}px ${font}`;
  const charW = measure.measureText("M").width;
  const gutterW = o.lineNumbers ? String(firstLine + lines.length).length * charW + 24 : 0;
  const maxCols = Math.min(160, Math.max(20, ...lines.map((l) => l.reduce((a, s) => a + s.text.length, 0))));
  const chromeH = o.chrome ? 40 : 0;
  const cardW = Math.ceil(gutterW + maxCols * charW + 48);
  const cardH = Math.ceil(chromeH + lines.length * lh + 36);
  const outer = o.background === "transparent" ? 0 : o.padding;
  const W = cardW + outer * 2;
  const Hh = cardH + outer * 2;

  const canvas = document.createElement("canvas");
  canvas.width = Math.round(W * o.scale);
  canvas.height = Math.round(Hh * o.scale);
  const ctx = canvas.getContext("2d")!;
  ctx.scale(o.scale, o.scale);

  if (o.background === "design") {
    ctx.fillStyle = css("--snap-bg", css("--bg", "#111"));
    ctx.fillRect(0, 0, W, Hh);
  } else if (o.background === "accent") {
    ctx.fillStyle = css("--accent", "#7aa2f7");
    ctx.fillRect(0, 0, W, Hh);
  }

  const r = 12;
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(outer, outer, cardW, cardH, r);
  if (o.background !== "transparent") {
    ctx.shadowColor = "rgba(0,0,0,.35)";
    ctx.shadowBlur = 30;
    ctx.shadowOffsetY = 10;
  }
  ctx.fillStyle = css("--ed-bg", "#161923");
  ctx.fill();
  ctx.restore();
  ctx.strokeStyle = css("--border", "rgba(255,255,255,.08)");
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(outer + 0.5, outer + 0.5, cardW - 1, cardH - 1, r);
  ctx.stroke();

  if (o.chrome) {
    ["#ff5f57", "#febc2e", "#28c840"].forEach((c, i) => {
      ctx.fillStyle = c;
      ctx.beginPath();
      ctx.arc(outer + 20 + i * 18, outer + 20, 6, 0, Math.PI * 2);
      ctx.fill();
    });
    ctx.fillStyle = css("--fg-muted", "#888");
    ctx.font = `500 12px ${css("--font-ui", "-apple-system, sans-serif")}`;
    ctx.textAlign = "center";
    ctx.fillText(o.title, outer + cardW / 2, outer + 24);
    ctx.textAlign = "left";
  }

  ctx.font = `${o.fontSize}px ${font}`;
  ctx.textBaseline = "middle";
  const x0 = outer + 24 + gutterW;
  lines.forEach((spans, i) => {
    const y = outer + chromeH + 18 + i * lh + lh / 2;
    if (o.lineNumbers) {
      ctx.fillStyle = css("--ed-gutter-fg", "#555");
      ctx.textAlign = "right";
      ctx.fillText(String(firstLine + i), x0 - 14, y);
      ctx.textAlign = "left";
    }
    let x = x0;
    for (const s of spans) {
      ctx.fillStyle = s.color;
      const txt = s.text.length + (x - x0) / charW > maxCols ? s.text.slice(0, Math.max(0, maxCols - Math.round((x - x0) / charW))) : s.text;
      ctx.fillText(txt, x, y);
      x += txt.length * charW;
    }
  });
  return canvas;
}

/** Render a syntax-highlighted PNG snapshot using Monaco's built-in tokenizer. */
export async function renderMonacoSnapshot(
  text: string,
  monacoLangId: string,
  selectionRange: { startLine: number; endLine: number } | null,
  o: SnapshotOptions
): Promise<HTMLCanvasElement> {
  const { lines: rawSlice, firstLine } = clampSnapshotLines(text, selectionRange);
  const slice = rawSlice.join("\n");
  const fg = css("--ed-fg", "#ddd");
  let lines: Span[][] = rawSlice.map((ln) => [{ text: ln.replace(/\t/g, "  "), color: fg }]);
  try {
    const { monaco } = await import("./monacoSetup");
    const tokenized = monaco.editor.tokenize(slice, monacoLangId || "plaintext");
    if (tokenized.length === rawSlice.length) {
      lines = rawSlice.map((raw, i) => {
        const toks = tokenized[i];
        if (!toks.length) return [{ text: raw.replace(/\t/g, "  "), color: fg }];
        const spans: Span[] = [];
        for (let tIdx = 0; tIdx < toks.length; tIdx++) {
          const from = toks[tIdx].offset;
          const to = tIdx + 1 < toks.length ? toks[tIdx + 1].offset : raw.length;
          if (to <= from) continue;
          spans.push({ text: raw.slice(from, to).replace(/\t/g, "  "), color: monacoTokenColor(toks[tIdx].type, fg) });
        }
        return spans.length ? spans : [{ text: raw.replace(/\t/g, "  "), color: fg }];
      });
    }
  } catch {
    /* fallback to plain foreground color lines */
  }
  return drawSnapshotCanvas(lines, firstLine, o);
}
