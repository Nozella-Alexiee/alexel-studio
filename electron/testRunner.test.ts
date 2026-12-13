import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  detectTestFrameworks,
  parseCargoTestOutput,
  parseGoTestJson,
  parsePytestOutput,
  parseVitestOrJestJson,
  runBuiltInTests,
} from "./testRunner";
import type { Ctx } from "./util";

const temps: string[] = [];

function makeDir(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "alexel-tr-"));
  temps.push(d);
  return d;
}

afterEach(() => {
  while (temps.length) fs.rmSync(temps.pop()!, { recursive: true, force: true });
});

describe("built-in test runner", () => {
  it("detects vitest, pytest, go, and cargo frameworks", () => {
    const ws = makeDir();
    fs.writeFileSync(path.join(ws, "package.json"), JSON.stringify({ devDependencies: { vitest: "^5.0.0" } }), "utf8");
    fs.writeFileSync(path.join(ws, "pytest.ini"), "[pytest]\n", "utf8");
    fs.writeFileSync(path.join(ws, "go.mod"), "module example.com/app\n", "utf8");
    fs.writeFileSync(path.join(ws, "Cargo.toml"), "[package]\nname='app'\n", "utf8");

    const found = detectTestFrameworks(ws).map((d) => d.framework);
    expect(found).toEqual(["vitest", "pytest", "go", "cargo"]);
  });

  it("parses Vitest/Jest JSON output", () => {
    const json = JSON.stringify({
      numPassedTests: 1,
      numFailedTests: 1,
      numPendingTests: 0,
      testResults: [
        {
          name: "src/math.test.ts",
          assertionResults: [
            { fullName: "adds", status: "passed", duration: 4 },
            { fullName: "subtracts", status: "failed", duration: 9, failureMessages: ["Expected 2 to be 3\n  at line 10"] },
          ],
        },
      ],
    });
    const res = parseVitestOrJestJson("vitest", json, json);
    expect(res?.passed).toBe(1);
    expect(res?.failed).toBe(1);
    expect(res?.cases[1].error).toBe("Expected 2 to be 3");

    // Stray `{` and `}` in stdout before/after the JSON reporter payload
    const noisy = `console.log("debug { broken")\n${json}\ntrailing } noise`;
    const resNoisy = parseVitestOrJestJson("vitest", noisy, noisy);
    expect(resNoisy?.passed).toBe(1);
    expect(resNoisy?.failed).toBe(1);
  });

  it("parses pytest, go test -json, and cargo test output", () => {
    const py = parsePytestOutput("tests/test_app.py::test_ok PASSED\ntests/test_app.py::test_fail FAILED\n");
    expect(py.passed).toBe(1);
    expect(py.failed).toBe(1);

    const goOut = [
      JSON.stringify({ Action: "output", Package: "pkg", Test: "TestAdd", Output: "add_test.go:12: boom\n" }),
      JSON.stringify({ Action: "fail", Package: "pkg", Test: "TestAdd", Elapsed: 0.02 }),
      JSON.stringify({ Action: "pass", Package: "pkg", Test: "TestSub", Elapsed: 0.01 }),
    ].join("\n");
    const goRes = parseGoTestJson(goOut);
    expect(goRes.passed).toBe(1);
    expect(goRes.failed).toBe(1);
    expect(goRes.cases[0].error).toContain("add_test.go:12");

    const cargoRes = parseCargoTestOutput("test tests::it_works ... ok\ntest tests::it_fails ... FAILED\n");
    expect(cargoRes.passed).toBe(1);
    expect(cargoRes.failed).toBe(1);
  });

  it("blocks running tests in untrusted workspaces", async () => {
    const ud = makeDir();
    const ws = makeDir();
    const ctx: Ctx = { userData: ud, windowId: 1, emit: () => {}, trash: async () => {}, reveal: () => {} };
    await expect(runBuiltInTests(ctx, ws, { framework: "vitest" })).rejects.toThrow("Workspace belum dipercaya");
  });
});
