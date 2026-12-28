// Built-in Test Runner (100% lokal): deteksi Vitest, Jest, Pytest, Go test, Cargo test,
// eksekusi aman tanpa interpolasi shell (trust-gated), parser hasil terstruktur, dan penyimpanan
// kegagalan terakhir untuk konteks AI `@test-fail`.

import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { childEnv, findExecutable, isRealPathWithin, isTrustedWorkspace, killTree, spawnable, type Ctx } from "./util";

export type TestFramework = "vitest" | "jest" | "pytest" | "go" | "cargo";

export interface DetectedTestFramework {
  framework: TestFramework;
  label: string;
  configPath?: string;
}

export interface TestCaseResult {
  name: string;
  file?: string;
  line?: number;
  status: "passed" | "failed" | "skipped";
  durationMs?: number;
  error?: string;
  stack?: string;
}

export interface TestRunResult {
  framework: TestFramework;
  passed: number;
  failed: number;
  skipped: number;
  durationMs: number;
  cases: TestCaseResult[];
  rawOutput: string;
  cancelled?: boolean;
}

const activeRuns = new Map<string, ChildProcess>();
const cancelledRuns = new WeakSet<ChildProcess>();
const lastFailuresByRoot = new Map<string, { framework: TestFramework; updatedAt: number; cases: TestCaseResult[] }>();

function readPkgJson(root: string): Record<string, unknown> | null {
  try {
    const p = path.join(root, "package.json");
    if (!fs.existsSync(p) || !isRealPathWithin(root, p)) return null;
    return JSON.parse(fs.readFileSync(p, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function detectTestFrameworks(root: string): DetectedTestFramework[] {
  if (!root || !fs.existsSync(root)) return [];
  const out: DetectedTestFramework[] = [];
  const pkg = readPkgJson(root);
  const deps = {
    ...((pkg?.dependencies as Record<string, unknown>) ?? {}),
    ...((pkg?.devDependencies as Record<string, unknown>) ?? {}),
  };
  const scripts = (pkg?.scripts as Record<string, unknown>) ?? {};

  const vitestCfg = ["vitest.config.ts", "vitest.config.mts", "vitest.config.js", "vitest.config.mjs"].find((f) =>
    fs.existsSync(path.join(root, f))
  );
  if (vitestCfg || deps.vitest || (typeof scripts.test === "string" && /\bvitest\b/.test(scripts.test))) {
    out.push({ framework: "vitest", label: "Vitest", configPath: vitestCfg });
  }

  const jestCfg = ["jest.config.ts", "jest.config.js", "jest.config.mjs", "jest.config.cjs"].find((f) =>
    fs.existsSync(path.join(root, f))
  );
  if (jestCfg || deps.jest || (typeof scripts.test === "string" && /\bjest\b/.test(scripts.test))) {
    out.push({ framework: "jest", label: "Jest", configPath: jestCfg });
  }

  const pyCfg = ["pytest.ini", "pyproject.toml", "conftest.py"].find((f) => fs.existsSync(path.join(root, f)));
  if (pyCfg) {
    if (pyCfg !== "pyproject.toml" || /pytest/i.test(fs.readFileSync(path.join(root, "pyproject.toml"), "utf8"))) {
      out.push({ framework: "pytest", label: "Pytest", configPath: pyCfg });
    }
  }

  if (fs.existsSync(path.join(root, "go.mod"))) {
    out.push({ framework: "go", label: "Go Test", configPath: "go.mod" });
  }

  if (fs.existsSync(path.join(root, "Cargo.toml"))) {
    out.push({ framework: "cargo", label: "Cargo Test", configPath: "Cargo.toml" });
  }

  return out;
}

interface VitestOrJestReport {
  numPassedTests?: number;
  numFailedTests?: number;
  numPendingTests?: number;
  numTotalTests?: number;
  numTotalTestSuites?: number;
  startTime?: number;
  testResults?: {
    name?: string;
    status?: string;
    message?: string;
    assertionResults?: {
      fullName?: string;
      title?: string;
      status?: string;
      duration?: number;
      failureMessages?: string[];
      location?: { line?: number };
    }[];
  }[];
}

function isVitestOrJestReport(v: unknown): v is VitestOrJestReport {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  return Array.isArray(o.testResults) || typeof o.numPassedTests === "number" || typeof o.numTotalTests === "number" || typeof o.numTotalTestSuites === "number";
}

function extractVitestOrJestJson(jsonText: string): VitestOrJestReport | null {
  const trimmed = jsonText.trim();
  if (!trimmed) return null;
  // Fast path: clean JSON output
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (isVitestOrJestReport(parsed)) return parsed;
    } catch {
      /* fall through to line/brace scan */
    }
  }
  // Line scan from bottom: reporters normally emit a single JSON line at the end of stdout
  const lines = jsonText.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i].trim();
    if (!l.startsWith("{") || !l.endsWith("}")) continue;
    try {
      const parsed = JSON.parse(l);
      if (isVitestOrJestReport(parsed)) return parsed;
    } catch {
      /* keep scanning */
    }
  }
  // Fallback for multi-line JSON surrounded by stray stdout braces: try candidate `{` starts paired with `}` ends
  const starts: number[] = [];
  for (let i = 0; i < jsonText.length; i++) {
    if (jsonText[i] === "{" && (i === 0 || jsonText[i - 1] === "\n" || jsonText[i - 1] === "\r")) {
      starts.push(i);
    }
  }
  if (!starts.length) {
    for (let i = jsonText.indexOf("{"); i >= 0 && starts.length < 32; i = jsonText.indexOf("{", i + 1)) {
      starts.push(i);
    }
  }
  const ends: number[] = [];
  for (let i = jsonText.lastIndexOf("}"); i >= 0 && ends.length < 16; i = jsonText.lastIndexOf("}", i - 1)) {
    ends.push(i);
  }
  let attempts = 0;
  for (let si = starts.length - 1; si >= 0; si--) {
    const s = starts[si];
    for (const e of ends) {
      if (e <= s) break;
      if (++attempts > 64) return null;
      try {
        const parsed = JSON.parse(jsonText.slice(s, e + 1));
        if (isVitestOrJestReport(parsed)) return parsed;
      } catch {
        /* continue */
      }
    }
  }
  return null;
}

export function parseVitestOrJestJson(framework: "vitest" | "jest", jsonText: string, rawOutput: string): TestRunResult | null {
  try {
    const data = extractVitestOrJestJson(jsonText);
    if (!data) return null;
    const cases: TestCaseResult[] = [];
    for (const suite of data.testResults ?? []) {
      const file = suite.name;
      if (suite.assertionResults?.length) {
        for (const a of suite.assertionResults) {
          const st = a.status === "passed" ? "passed" : a.status === "pending" || a.status === "skipped" || a.status === "todo" ? "skipped" : "failed";
          const err = a.failureMessages?.join("\n");
          cases.push({
            name: a.fullName || a.title || "test",
            file,
            line: a.location?.line,
            status: st,
            durationMs: a.duration,
            error: st === "failed" ? err?.split("\n")[0] : undefined,
            stack: st === "failed" ? err : undefined,
          });
        }
      } else if (suite.status === "failed" && suite.message) {
        cases.push({
          name: file ? path.basename(file) : "Suite",
          file,
          status: "failed",
          error: suite.message.split("\n")[0],
          stack: suite.message,
        });
      }
    }
    const passed = data.numPassedTests ?? cases.filter((c) => c.status === "passed").length;
    const failed = data.numFailedTests ?? cases.filter((c) => c.status === "failed").length;
    const skipped = data.numPendingTests ?? cases.filter((c) => c.status === "skipped").length;
    return {
      framework,
      passed,
      failed,
      skipped,
      durationMs: data.startTime ? Math.max(0, Date.now() - data.startTime) : 0,
      cases,
      rawOutput,
    };
  } catch {
    return null;
  }
}

export function parsePytestOutput(raw: string): TestRunResult {
  const cases: TestCaseResult[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const m = /^([^\s:]+\.py)::([^\s]+)\s+(PASSED|FAILED|SKIPPED|ERROR)\b/.exec(line.trim());
    if (!m) continue;
    const status = m[3] === "PASSED" ? "passed" : m[3] === "SKIPPED" ? "skipped" : "failed";
    cases.push({ file: m[1], name: m[2], status });
  }
  const failBlocks = raw.split(/^_{10,}\s+(.+?)\s+_{10,}$/m);
  for (let i = 1; i + 1 < failBlocks.length; i += 2) {
    const title = failBlocks[i].trim();
    const trace = failBlocks[i + 1].trim();
    const target = cases.find((c) => c.status === "failed" && (title.includes(c.name) || c.name.includes(title)));
    if (target) {
      target.stack = trace.slice(0, 4000);
      target.error = trace.split("\n").find((l) => /^E\s+/.test(l))?.replace(/^E\s+/, "") ?? trace.split("\n")[0];
    }
  }
  return {
    framework: "pytest",
    passed: cases.filter((c) => c.status === "passed").length,
    failed: cases.filter((c) => c.status === "failed").length,
    skipped: cases.filter((c) => c.status === "skipped").length,
    durationMs: 0,
    cases,
    rawOutput: raw,
  };
}

export function parseGoTestJson(raw: string): TestRunResult {
  const cases = new Map<string, TestCaseResult>();
  const logs = new Map<string, string[]>();
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim().startsWith("{")) continue;
    try {
      const ev = JSON.parse(line) as { Action?: string; Package?: string; Test?: string; Output?: string; Elapsed?: number };
      if (!ev.Test) continue;
      const key = `${ev.Package ?? ""}:${ev.Test}`;
      if (ev.Action === "output" && ev.Output) {
        const arr = logs.get(key) ?? [];
        arr.push(ev.Output);
        logs.set(key, arr);
      } else if (ev.Action === "pass" || ev.Action === "fail" || ev.Action === "skip") {
        const stack = (logs.get(key) ?? []).join("").trim();
        cases.set(key, {
          name: ev.Test,
          file: ev.Package,
          status: ev.Action === "pass" ? "passed" : ev.Action === "skip" ? "skipped" : "failed",
          durationMs: ev.Elapsed != null ? Math.round(ev.Elapsed * 1000) : undefined,
          error: ev.Action === "fail" ? stack.split("\n")[0] : undefined,
          stack: ev.Action === "fail" ? stack : undefined,
        });
      }
    } catch {
      /* abaikan */
    }
  }
  const list = [...cases.values()];
  return {
    framework: "go",
    passed: list.filter((c) => c.status === "passed").length,
    failed: list.filter((c) => c.status === "failed").length,
    skipped: list.filter((c) => c.status === "skipped").length,
    durationMs: 0,
    cases: list,
    rawOutput: raw,
  };
}

export function parseCargoTestOutput(raw: string): TestRunResult {
  const cases: TestCaseResult[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const m = /^test\s+([^\s]+)\s+\.\.\.\s+(ok|FAILED|ignored)\b/.exec(line.trim());
    if (!m) continue;
    cases.push({
      name: m[1],
      status: m[2] === "ok" ? "passed" : m[2] === "ignored" ? "skipped" : "failed",
    });
  }
  return {
    framework: "cargo",
    passed: cases.filter((c) => c.status === "passed").length,
    failed: cases.filter((c) => c.status === "failed").length,
    skipped: cases.filter((c) => c.status === "skipped").length,
    durationMs: 0,
    cases,
    rawOutput: raw,
  };
}

function resolveLocalNodeBin(root: string, pkgName: string, binName: string): string | null {
  let cur = path.resolve(root);
  for (let depth = 0; depth < 6; depth++) {
    const pkgDir = path.join(cur, "node_modules", pkgName);
    const pkgPath = path.join(pkgDir, "package.json");
    try {
      if (fs.existsSync(pkgPath)) {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { bin?: string | Record<string, string> };
        const rel = typeof pkg.bin === "string" ? pkg.bin : pkg.bin?.[binName];
        if (typeof rel === "string" && rel) {
          const abs = path.resolve(pkgDir, rel);
          if (fs.existsSync(abs)) return abs;
        }
      }
    } catch {
      /* lanjut ke induk */
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

function buildNodeRunnerCommand(root: string, pkgName: string, binName: string, frameworkArgs: string[]): { cmd: string; args: string[] } {
  const nodeBin = findExecutable("node");
  if (nodeBin) {
    const localBin = resolveLocalNodeBin(root, pkgName, binName);
    if (localBin) return { cmd: nodeBin, args: [localBin, ...frameworkArgs] };
    if (process.platform === "win32") {
      const npxPath = findExecutable("npx");
      if (npxPath) {
        const npxCli = path.join(path.dirname(npxPath), "node_modules", "npm", "bin", "npx-cli.js");
        if (fs.existsSync(npxCli)) return { cmd: nodeBin, args: [npxCli, binName, ...frameworkArgs] };
      }
    }
  }
  const npx = process.platform === "win32" ? "npx.cmd" : "npx";
  return { cmd: npx, args: [binName, ...frameworkArgs] };
}

function buildCommand(
  root: string,
  framework: TestFramework,
  opts?: { filePath?: string; testName?: string }
): { cmd: string; args: string[] } {
  const relFile = opts?.filePath ? path.relative(root, path.resolve(root, opts.filePath)) : undefined;
  if (relFile && (relFile.startsWith("..") || path.isAbsolute(relFile))) {
    throw new Error("Path berkas test harus berada di dalam workspace.");
  }
  const testName = opts?.testName?.trim();
  if (testName && /[\r\n\0]/.test(testName)) throw new Error("Nama test tidak valid.");

  if (framework === "vitest") {
    const args = ["run", "--reporter=json"];
    if (testName) args.push("-t", testName);
    if (relFile) args.push("--", relFile);
    return buildNodeRunnerCommand(root, "vitest", "vitest", args);
  }
  if (framework === "jest") {
    const args = ["--json"];
    if (testName) args.push("-t", testName);
    if (relFile) args.push("--", relFile);
    return buildNodeRunnerCommand(root, "jest", "jest", args);
  }
  if (framework === "pytest") {
    const args = ["-m", "pytest", "-v"];
    if (testName) args.push("-k", testName);
    if (relFile) args.push("--", relFile);
    if (process.platform === "win32") {
      const py = findExecutable("python");
      if (py && !/\\WindowsApps\\python\.exe$/i.test(py)) return { cmd: py, args };
      const pyLauncher = findExecutable("py");
      if (pyLauncher) return { cmd: pyLauncher, args: ["-3", ...args] };
      return { cmd: "python", args };
    }
    return { cmd: findExecutable("python3") ?? "python3", args };
  }
  if (framework === "go") {
    const args = ["test", "-json"];
    if (testName) args.push("-run", testName);
    if (relFile) {
      const pkgDir = path.posix.dirname(relFile.replace(/\\/g, "/"));
      args.push(pkgDir === "." ? "." : `./${pkgDir}`);
    } else {
      args.push("./...");
    }
    return { cmd: "go", args };
  }
  const args = ["test"];
  if (testName) args.push("--", testName);
  return { cmd: "cargo", args };
}

const MAX_TEST_OUTPUT = 16 * 1024 * 1024;
const TRUNCATED_OUTPUT_NOTE = "\n...[output terpotong: melebihi batas 16 MB]...";

export async function runBuiltInTests(
  ctx: Ctx,
  root: string,
  opts?: { framework?: TestFramework; filePath?: string; testName?: string; trustedParent?: string }
): Promise<TestRunResult> {
  if (!root || (!isTrustedWorkspace(ctx, root) && !(opts?.trustedParent && isTrustedWorkspace(ctx, opts.trustedParent)))) {
    throw new Error("Workspace belum dipercaya. Percayai folder terlebih dahulu untuk menjalankan test.");
  }
  const normRoot = path.resolve(root);
  const detected = detectTestFrameworks(normRoot);
  const framework = opts?.framework ?? detected[0]?.framework;
  if (!framework) throw new Error("Tidak ada framework test yang terdeteksi di workspace ini.");

  const { cmd, args } = buildCommand(normRoot, framework, opts);
  const started = Date.now();

  const existing = activeRuns.get(normRoot);
  if (existing) {
    cancelledRuns.add(existing);
    killTree(existing);
    activeRuns.delete(normRoot);
  }

  return await new Promise<TestRunResult>((resolve, reject) => {
    const sp = spawnable(findExecutable(cmd) ?? cmd, args);
    const child = spawn(sp.cmd, sp.args, {
      cwd: normRoot,
      env: { ...childEnv(), CI: "true" },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      windowsVerbatimArguments: sp.verbatim,
    });
    activeRuns.set(normRoot, child);
    const timeoutTimer = setTimeout(() => {
      if (activeRuns.get(normRoot) === child) {
        cancelledRuns.add(child);
        killTree(child);
      }
    }, 600_000);
    timeoutTimer.unref?.();
    let stdout = "";
    let stderr = "";
    let stdoutTruncated = false;
    let stderrTruncated = false;
    let cancelled = false;
    child.stdout?.on("data", (d) => {
      if (stdoutTruncated) return;
      const chunk = String(d);
      if (stdout.length + chunk.length > MAX_TEST_OUTPUT) {
        stdout += chunk.slice(0, Math.max(0, MAX_TEST_OUTPUT - stdout.length)) + TRUNCATED_OUTPUT_NOTE;
        stdoutTruncated = true;
      } else {
        stdout += chunk;
      }
    });
    child.stderr?.on("data", (d) => {
      if (stderrTruncated) return;
      const chunk = String(d);
      if (stderr.length + chunk.length > MAX_TEST_OUTPUT) {
        stderr += chunk.slice(0, Math.max(0, MAX_TEST_OUTPUT - stderr.length)) + TRUNCATED_OUTPUT_NOTE;
        stderrTruncated = true;
      } else {
        stderr += chunk;
      }
    });
    child.on("error", (err) => {
      clearTimeout(timeoutTimer);
      if (activeRuns.get(normRoot) === child) activeRuns.delete(normRoot);
      reject(err);
    });
    child.on("close", (_code, signal) => {
      clearTimeout(timeoutTimer);
      if (activeRuns.get(normRoot) === child) activeRuns.delete(normRoot);
      if (signal === "SIGTERM" || signal === "SIGKILL" || cancelledRuns.has(child)) cancelled = true;
      const rawOutput = `${stdout}\n${stderr}`.trim();
      let result: TestRunResult;
      if (framework === "vitest" || framework === "jest") {
        result =
          parseVitestOrJestJson(framework, stdout, rawOutput) ?? {
            framework,
            passed: 0,
            failed: 1,
            skipped: 0,
            durationMs: Date.now() - started,
            cases: [{ name: "Test Run", status: "failed", error: rawOutput.split("\n")[0] || "Gagal menjalankan test", stack: rawOutput }],
            rawOutput,
          };
      } else if (framework === "pytest") {
        result = parsePytestOutput(rawOutput);
      } else if (framework === "go") {
        result = parseGoTestJson(stdout || rawOutput);
      } else {
        result = parseCargoTestOutput(rawOutput);
      }
      result.durationMs = result.durationMs || Date.now() - started;
      result.cancelled = cancelled;
      const failedCases = result.cases.filter((c) => c.status === "failed");
      lastFailuresByRoot.set(normRoot, {
        framework,
        updatedAt: Date.now(),
        cases: failedCases,
      });
      resolve(result);
    });
  });
}

export function cancelBuiltInTests(root: string): boolean {
  const normRoot = path.resolve(root);
  const child = activeRuns.get(normRoot);
  if (!child) return false;
  cancelledRuns.add(child);
  killTree(child);
  activeRuns.delete(normRoot);
  return true;
}

export function stopAllBuiltInTests(): void {
  for (const [root, child] of activeRuns) {
    cancelledRuns.add(child);
    killTree(child);
    activeRuns.delete(root);
  }
}

export function getLastTestFailures(root: string): { framework: TestFramework; updatedAt: number; cases: TestCaseResult[] } | null {
  return lastFailuresByRoot.get(path.resolve(root)) ?? null;
}
