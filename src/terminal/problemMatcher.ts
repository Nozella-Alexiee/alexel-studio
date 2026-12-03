// Parser & matcher output compiler/linter/test di stream terminal/Run
// (tsc, eslint, vite/esbuild/rollup/vitest, pytest/python/mypy/ruff, go, cargo/rustc, gcc/clang, php)
// untuk masuk ke daftar Problems di store & panel Masalah.

import { stripAnsi } from "../lib/format";
import { extname, join, normalizePath, uiPath } from "../lib/paths";
import type { Problem } from "../state/store";

const MAX_PROBLEMS = 300;

// Deteksi layar dibersihkan di terminal (Ctrl+L, clear, reset watch).
// eslint-disable-next-line no-control-regex
const CLEAR_SCREEN_RE = /(?:\x1b\[(?:2|3)J|\x1bc)/g;

const WATCH_RESET_RE =
  /^(?:File change detected\.\s*Starting incremental compilation|Starting compilation in watch mode|\[watch\]\s*build started|(?:RERUN|Re-running)\b|\[Running\s+'cargo\b|\[vite\]\s+(?:hmr update|page reload)|vite\s+v[\d.]+\s+building)/i;

const NOISE_PATH_RE = /(?:^|\/)(?:node_modules|site-packages|\.cargo\/registry|\.rustup)\/|^(?:node:|<)/;

function isLikelyFilePath(raw: string): boolean {
  const s = raw.trim().replace(/^['"]|['"]$/g, "");
  if (!s || s.length > 500) return false;
  if (/^[a-z]+:\/\//i.test(s)) return false;
  if (/^\d+(?:\.\d+)+$/.test(s)) return false;
  if (/^(?:error|warning|info|note|help|http|https)$/i.test(s)) return false;
  return /\.[A-Za-z][A-Za-z0-9]{0,10}$/.test(s) || /[\\/]/.test(s);
}

export function resolveProblemPath(rawPath: string, cwd: string, root: string): string {
  let p = uiPath(rawPath.trim().replace(/^['"]|['"]$/g, "")).replace(/\\/g, "/");
  if (p.startsWith("file://")) {
    p = p.slice(7);
    if (/^\/[A-Za-z]:\//.test(p)) p = p.slice(1);
  }
  if (p.startsWith("/") || /^[A-Za-z]:\//.test(p)) return normalizePath(p);
  p = p.replace(/^\.\//, "");
  const base = (cwd || root || "").replace(/\\/g, "/");
  return normalizePath(base ? join(base, p) : p);
}

function sourceByExt(filePath: string): string {
  const ext = extname(filePath);
  if (ext === "rs") return "cargo";
  if (ext === "go") return "go";
  if (ext === "py" || ext === "pyi") return "python";
  if (ext === "php") return "php";
  if (["c", "cc", "cpp", "cxx", "h", "hpp"].includes(ext)) return "clang/gcc";
  return "terminal";
}

function cleanTerminalLine(raw: string): string {
  // Handle `\r` progress overwrites (keep content after last standalone `\r`).
  const cr = raw.replace(/\r+$/, "");
  const lastCr = cr.lastIndexOf("\r");
  const segment = lastCr >= 0 ? cr.slice(lastCr + 1) : cr;
  return stripAnsi(segment);
}

export interface MatchedProblem {
  path: string;
  problem: Problem;
}

export interface ProblemSink {
  onProblem: (absPath: string, list: Problem[]) => void;
  onClear: () => void;
}

export class TerminalProblemMatcher {
  private buf = "";
  private total = 0;
  private files = new Map<string, Problem[]>();
  private seen = new Set<string>();

  // Multi-line parser state
  private eslintFile: string | null = null;
  private pendingCargo: { severity: Problem["severity"]; message: string; age: number } | null = null;
  private pendingEsbuild: { severity: Problem["severity"]; message: string; age: number } | null = null;
  private pendingViteMsg: { message: string; age: number } | null = null;
  private pendingTestErr: { message: string; age: number } | null = null;
  private pendingPyTest: { path: string; line: number; age: number } | null = null;
  private pendingPyTrace: { path: string; line: number; age: number } | null = null;

  constructor(
    private getContext: () => { cwd: string; root: string },
    private sink: ProblemSink
  ) {}

  feed(chunk: string) {
    if (!chunk) return;
    const clearMatches = [...chunk.matchAll(CLEAR_SCREEN_RE)];
    if (clearMatches.length) {
      const last = clearMatches[clearMatches.length - 1];
      this.reset();
      chunk = chunk.slice((last.index ?? 0) + last[0].length);
    }
    this.buf += chunk;
    for (;;) {
      const nl = this.buf.indexOf("\n");
      if (nl < 0) break;
      const line = this.buf.slice(0, nl);
      this.buf = this.buf.slice(nl + 1);
      this.processLine(cleanTerminalLine(line));
    }
    // Lindungi memori bila program mencetak baris sangat panjang tanpa newline.
    if (this.buf.length > 64 * 1024) this.buf = this.buf.slice(-16 * 1024);
  }

  flush() {
    if (this.buf) {
      const rest = cleanTerminalLine(this.buf);
      this.buf = "";
      if (rest) this.processLine(rest);
    }
    this.clearPending();
  }

  reset() {
    this.buf = "";
    this.total = 0;
    this.files.clear();
    this.seen.clear();
    this.eslintFile = null;
    this.clearPending();
    this.sink.onClear();
  }

  snapshot(): Record<string, Problem[]> {
    const out: Record<string, Problem[]> = {};
    for (const [p, list] of this.files) out[p] = [...list];
    return out;
  }

  private clearPending() {
    this.pendingCargo = null;
    this.pendingEsbuild = null;
    this.pendingViteMsg = null;
    this.pendingTestErr = null;
    this.pendingPyTest = null;
    this.pendingPyTrace = null;
  }

  private agePending() {
    if (this.pendingCargo && ++this.pendingCargo.age > 3) this.pendingCargo = null;
    if (this.pendingEsbuild && ++this.pendingEsbuild.age > 3) this.pendingEsbuild = null;
    if (this.pendingViteMsg && ++this.pendingViteMsg.age > 4) this.pendingViteMsg = null;
    if (this.pendingTestErr && ++this.pendingTestErr.age > 6) this.pendingTestErr = null;
    if (this.pendingPyTest && ++this.pendingPyTest.age > 5) this.pendingPyTest = null;
    if (this.pendingPyTrace && ++this.pendingPyTrace.age > 6) this.pendingPyTrace = null;
  }

  private add(rawPath: string, line: number, col: number, severity: Problem["severity"], message: string, source: string) {
    if (this.total >= MAX_PROBLEMS || !isLikelyFilePath(rawPath)) return;
    const msg = message.trim();
    if (!msg) return;
    const { cwd, root } = this.getContext();
    const abs = resolveProblemPath(rawPath, cwd, root);
    const ln = Math.max(1, Math.floor(line) || 1);
    const cl = Math.max(1, Math.floor(col) || 1);
    const key = `${abs}|${ln}|${cl}|${severity}|${source}|${msg}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.total++;
    const next = [...(this.files.get(abs) ?? []), { line: ln, col: cl, message: msg, severity, source }];
    this.files.set(abs, next);
    this.sink.onProblem(abs, next);
  }

  private processLine(rawLine: string) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      this.eslintFile = null;
      this.pendingCargo = null;
      this.pendingEsbuild = null;
      return;
    }

    if (WATCH_RESET_RE.test(trimmed)) {
      this.reset();
      return;
    }

    // Abaikan baris prompt shell.
    if (/^(?:\$|%|❯)\s+\S/.test(trimmed) && !/[\\/.].*:\d+/.test(trimmed)) return;

    this.agePending();

    // --- 1. TypeScript (tsc): `file(line,col): error TS1234: msg` & `file:line:col - error TS1234: msg` ---
    let m = /^(.+?)\((\d+),(\d+)\):\s*(error|warning|info)\s+(TS\d+):\s*(.+)$/.exec(trimmed);
    if (m) {
      this.eslintFile = null;
      this.add(m[1], Number(m[2]), Number(m[3]), m[4] as Problem["severity"], `${m[5]}: ${m[6]}`, "tsc");
      return;
    }
    m = /^(.+?):(\d+):(\d+)\s+-\s+(error|warning|info)\s+(TS\d+):\s*(.+)$/.exec(trimmed);
    if (m) {
      this.eslintFile = null;
      this.add(m[1], Number(m[2]), Number(m[3]), m[4] as Problem["severity"], `${m[5]}: ${m[6]}`, "tsc");
      return;
    }

    // --- 2. Cargo / rustc multi-line: `error[E0308]: ...` + ` --> src/main.rs:5:9` ---
    m = /^\s*-->\s*(.+?):(\d+):(\d+)\s*$/.exec(rawLine);
    if (m && this.pendingCargo) {
      this.add(m[1], Number(m[2]), Number(m[3]), this.pendingCargo.severity, this.pendingCargo.message, "cargo");
      this.pendingCargo = null;
      return;
    }
    m = /^(error|warning)(?:\[(E\d+)\])?:\s+(.+)$/.exec(trimmed);
    if (m) {
      const msg = m[3];
      if (!/^could not compile\b|^aborting due to\b|^process didn't exit\b|\bgenerated \d+ warning/i.test(msg)) {
        this.pendingCargo = {
          severity: m[1] === "warning" ? "warning" : "error",
          message: m[2] ? `[${m[2]}] ${msg}` : msg,
          age: 0,
        };
      }
      return;
    }

    // --- 3. esbuild / Vite multi-line & single-line ---
    m = /^[✘✗×]?\s*\[(ERROR|WARNING)\]\s+(.+)$/.exec(trimmed);
    if (m) {
      this.pendingEsbuild = { severity: m[1] === "WARNING" ? "warning" : "error", message: m[2], age: 0 };
      return;
    }
    if (this.pendingEsbuild) {
      m = /^\s+(.+?):(\d+):(\d+):\s*$/.exec(rawLine);
      if (m) {
        this.add(m[1], Number(m[2]), Number(m[3]), this.pendingEsbuild.severity, this.pendingEsbuild.message, "vite");
        this.pendingEsbuild = null;
        return;
      }
    }
    m = /^(?:\[vite[^\]]*\]\s*)?(.+?\.[A-Za-z0-9]{1,8})\s+\((\d+):(\d+)\):\s*(.+)$/.exec(trimmed);
    if (m) {
      this.add(m[1], Number(m[2]), Number(m[3]), "error", m[4], "vite");
      this.pendingViteMsg = null;
      return;
    }
    m = /^(.+?):(\d+):(\d+):\s*(ERROR|WARNING):\s*(.+)$/.exec(trimmed);
    if (m) {
      this.add(m[1], Number(m[2]), Number(m[3]), m[4] === "WARNING" ? "warning" : "error", m[5], "vite");
      return;
    }
    m = /^(?:error during build:|RollupError:|\[vite(?::[^\]]+)?\]\s*(?:Internal server error:)?)\s*(.+)$/i.exec(trimmed);
    if (m) {
      this.pendingViteMsg = { message: m[1], age: 0 };
      return;
    }
    m = /^\s*file:\s*(.+?):(\d+)(?::(\d+))?\s*$/i.exec(rawLine);
    if (m && this.pendingViteMsg) {
      this.add(m[1], Number(m[2]), Number(m[3]) || 1, "error", this.pendingViteMsg.message, "vite");
      this.pendingViteMsg = null;
      return;
    }

    // --- 4. ESLint stylish & compact/unix ---
    if (this.eslintFile) {
      m = /^\s+(\d+):(\d+)\s+(error|warning)\s+(.+?)(?:\s{2,}([\w@/-]+))?\s*$/.exec(rawLine);
      if (m) {
        const msg = m[5] ? `${m[4].trim()} (${m[5]})` : m[4].trim();
        this.add(this.eslintFile, Number(m[1]), Number(m[2]), m[3] as Problem["severity"], msg, "eslint");
        return;
      }
    }
    // Header berkas ESLint stylish (tidak diawali spasi, punya ekstensi berkas)
    if (!/^\s/.test(rawLine) && /^((?:[A-Za-z]:[\\/]|[./~])?[^\s:]+\.[A-Za-z0-9]{1,8})$/.test(trimmed) && isLikelyFilePath(trimmed)) {
      const { cwd, root } = this.getContext();
      this.eslintFile = resolveProblemPath(trimmed, cwd, root);
      return;
    }
    if (!/^\s/.test(rawLine)) this.eslintFile = null;

    m = /^(.+?):\s*line\s+(\d+),\s*col\s+(\d+),\s*(Error|Warning)\s*-\s*(.+)$/i.exec(trimmed);
    if (m) {
      this.add(m[1], Number(m[2]), Number(m[3]), m[4].toLowerCase() === "warning" ? "warning" : "error", m[5], "eslint");
      return;
    }
    m = /^(.+?):(\d+):(\d+):\s*(.+?)\s+\[(Error|Warning)(?:\/([^\]]+))?\]\s*$/.exec(trimmed);
    if (m) {
      const msg = m[6] ? `${m[4]} (${m[6]})` : m[4];
      this.add(m[1], Number(m[2]), Number(m[3]), m[5].toLowerCase() === "warning" ? "warning" : "error", msg, "eslint");
      return;
    }

    // --- 5. Vitest / Jest ---
    m = /^\s*[❯>]\s+(.+?):(\d+):(\d+)\s*$/.exec(rawLine);
    if (m) {
      this.add(m[1], Number(m[2]), Number(m[3]), "error", this.pendingTestErr?.message || "Test failed", "vitest");
      this.pendingTestErr = null;
      return;
    }
    m = /^(?:FAIL\s+\S+\s*>\s*(.+)|(?:AssertionError|TypeError|ReferenceError|SyntaxError|Error):\s*(.+))$/.exec(trimmed);
    if (m) {
      this.pendingTestErr = { message: (m[2] ?? m[1] ?? trimmed).trim(), age: 0 };
      return;
    }
    if (this.pendingTestErr) {
      m = /^\s+at\s+(?:.+?\s+\()?(.+?):(\d+):(\d+)\)?\s*$/.exec(rawLine);
      if (m && !NOISE_PATH_RE.test(m[1].replace(/\\/g, "/"))) {
        this.add(m[1], Number(m[2]), Number(m[3]), "error", this.pendingTestErr.message, "vitest");
        this.pendingTestErr = null;
        return;
      }
    }

    // --- 6. Python (pytest, traceback, mypy, ruff, flake8) ---
    m = /^(.+?\.pyi?):(\d+):\s+in\s+\S+/.exec(trimmed);
    if (m) {
      this.pendingPyTest = { path: m[1], line: Number(m[2]), age: 0 };
      return;
    }
    if (this.pendingPyTest) {
      m = /^E\s{2,}(.+)$/.exec(rawLine);
      if (m) {
        this.add(this.pendingPyTest.path, this.pendingPyTest.line, 1, "error", m[1], "pytest");
        this.pendingPyTest = null;
        return;
      }
    }
    m = /^(.+?\.pyi?):(\d+):\s+((?:[A-Z]\w*(?:Error|Exception|Warning)|FAILED).*)$/.exec(trimmed);
    if (m) {
      const sev: Problem["severity"] = /Warning\b/.test(m[3]) ? "warning" : "error";
      this.add(m[1], Number(m[2]), 1, sev, m[3], "pytest");
      this.pendingPyTest = null;
      return;
    }
    m = /^\s*File "([^"]+)", line (\d+)(?:, in .*)?$/.exec(rawLine);
    if (m) {
      if (!NOISE_PATH_RE.test(m[1].replace(/\\/g, "/"))) this.pendingPyTrace = { path: m[1], line: Number(m[2]), age: 0 };
      return;
    }
    if (this.pendingPyTrace) {
      m = /^([A-Z]\w*(?:Error|Exception|Warning)):\s*(.+)$/.exec(trimmed);
      if (m) {
        const sev: Problem["severity"] = /Warning$/.test(m[1]) ? "warning" : "error";
        this.add(this.pendingPyTrace.path, this.pendingPyTrace.line, 1, sev, `${m[1]}: ${m[2]}`, "python");
        this.pendingPyTrace = null;
        return;
      }
    }
    m = /^(.+?\.pyi?):(\d+):(\d+):\s*([A-Z]+\d+)\s+(?:\[\*\]\s+)?(.+)$/.exec(trimmed);
    if (m) {
      const sev: Problem["severity"] = m[4].startsWith("W") ? "warning" : "error";
      this.add(m[1], Number(m[2]), Number(m[3]), sev, `${m[4]} ${m[5]}`, "ruff");
      return;
    }
    m = /^(.+?\.pyi?):(\d+)(?::(\d+))?:\s*(error|warning):\s*(.+)$/i.exec(trimmed);
    if (m) {
      this.add(m[1], Number(m[2]), Number(m[3]) || 1, m[4].toLowerCase() === "warning" ? "warning" : "error", m[5], "python");
      return;
    }

    // --- 7. Go (`go build` / `go vet` / `go test` / `golangci-lint`) ---
    m = /^\s*(.+?\.go):(\d+)(?::(\d+))?:\s+(.+)$/.exec(rawLine);
    if (m) {
      const msg = m[4].trim();
      const sev: Problem["severity"] = /^warning:/i.test(msg) ? "warning" : "error";
      this.add(m[1], Number(m[2]), Number(m[3]) || 1, sev, msg, "go");
      return;
    }

    // --- 8. PHP & Compiler umum (`file:line:col: error|warning: msg`) ---
    m = /^(?:PHP\s+)?(Parse error|Fatal error|Warning):\s*(.+?)\s+in\s+(.+?)\s+on line\s+(\d+)\s*$/i.exec(trimmed);
    if (m) {
      const sev: Problem["severity"] = /warning/i.test(m[1]) ? "warning" : "error";
      this.add(m[3], Number(m[4]), 1, sev, `${m[1]}: ${m[2]}`, "php");
      return;
    }
    m = /^(.+?):(\d+)(?::(\d+))?:\s*(fatal error|error|warning|info):\s*(.+)$/i.exec(trimmed);
    if (m) {
      const rawSev = m[4].toLowerCase();
      const sev: Problem["severity"] = rawSev === "warning" ? "warning" : rawSev === "info" ? "info" : "error";
      this.add(m[1], Number(m[2]), Number(m[3]) || 1, sev, m[5], sourceByExt(m[1]));
    }
  }
}
