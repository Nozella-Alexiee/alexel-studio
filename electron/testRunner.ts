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

export function parseVitestOrJestJson(framework: "vitest" | "jest", jsonText: string, rawOutput: string): TestRunResult | null {
  try {
    const start = jsonText.indexOf("{");
    const end = jsonText.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    const data = JSON.parse(jsonText.slice(start, end + 1)) as {
      numPassedTests?: number;
      numFailedTests?: number;
      numPendingTests?: number;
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
    };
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

function buildCommand(
  root: string,
  framework: TestFramework,
  opts?: { filePath?: string; testName?: string }
): { cmd: string; args: string[] } {
  const npx = process.platform === "win32" ? "npx.cmd" : "npx";
  const relFile = opts?.filePath ? path.relative(root, path.resolve(root, opts.filePath)) : undefined;
  if (relFile && (relFile.startsWith("..") || path.isAbsolute(relFile))) {
    throw new Error("Path berkas test harus berada di dalam workspace.");
  }
  const testName = opts?.testName?.trim();
  if (testName && /[\r\n\0]/.test(testName)) throw new Error("Nama test tidak valid.");

  if (framework === "vitest") {
    const args = ["vitest", "run", "--reporter=json"];
    if (relFile) args.push(relFile);
    if (testName) args.push("-t", testName);
    return { cmd: npx, args };
  }
  if (framework === "jest") {
    const args = ["jest", "--json"];
    if (relFile) args.push(relFile);
    if (testName) args.push("-t", testName);
    return { cmd: npx, args };
  }
  if (framework === "pytest") {
    const args = ["-m", "pytest", "-v"];
    if (relFile) args.push(relFile);
    if (testName) args.push("-k", testName);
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
    const args = ["test", "-json", "./..."];
    if (testName) args.push("-run", testName);
    return { cmd: "go", args };
  }
  const args = ["test"];
  if (testName) args.push(testName);
  return { cmd: "cargo", args };
}

export async function runBuiltInTests(
  ctx: Ctx,
  root: string,
  opts?: { framework?: TestFramework; filePath?: string; testName?: string; trustedParent?: string }
): Promise<TestRunResult> {
  if (!root || (!isTrustedWorkspace(ctx, root) && !(opts?.trustedParent && isTrustedWorkspace(ctx, opts.trustedParent)))) {
    throw new Error("Workspace belum dipercaya. Percayai folder terlebih dahulu untuk menjalankan test.");
  }
  const detected = detectTestFrameworks(root);
  const framework = opts?.framework ?? detected[0]?.framework;
  if (!framework) throw new Error("Tidak ada framework test yang terdeteksi di workspace ini.");

  const { cmd, args } = buildCommand(root, framework, opts);
  const started = Date.now();

  const existing = activeRuns.get(root);
  if (existing) {
    killTree(existing);
    activeRuns.delete(root);
  }

  return await new Promise<TestRunResult>((resolve, reject) => {
    const sp = spawnable(findExecutable(cmd) ?? cmd, args);
    const child = spawn(sp.cmd, sp.args, {
      cwd: root,
      env: { ...childEnv(), CI: "true" },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      windowsVerbatimArguments: sp.verbatim,
    });
    activeRuns.set(root, child);
    let stdout = "";
    let stderr = "";
    let cancelled = false;
    child.stdout?.on("data", (d) => {
      stdout += String(d);
    });
    child.stderr?.on("data", (d) => {
      stderr += String(d);
    });
    child.on("error", (err) => {
      activeRuns.delete(root);
      reject(err);
    });
    child.on("close", (_code, signal) => {
      activeRuns.delete(root);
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
      lastFailuresByRoot.set(path.resolve(root), {
        framework,
        updatedAt: Date.now(),
        cases: failedCases,
      });
      resolve(result);
    });
  });
}

export function cancelBuiltInTests(root: string): boolean {
  const child = activeRuns.get(root);
  if (!child) return false;
  cancelledRuns.add(child);
  killTree(child);
  activeRuns.delete(root);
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
