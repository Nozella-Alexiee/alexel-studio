import { fork } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { FuseV1Options, FuseVersion } from "@electron/fuses";
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// @ts-expect-error ESM build hook without .d.ts
import { buildFuseOptions } from "../scripts/electron/afterPack.mjs";

let tmpDir = "";
let bridgeScript = "";

beforeAll(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "alexel-worker-"));
  bridgeScript = path.join(tmpDir, "stdioWorker.cjs");
  await build({
    entryPoints: [path.resolve(__dirname, "stdioWorker.ts")],
    outfile: bridgeScript,
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    logLevel: "silent",
  });
});

afterAll(() => {
  if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
});

function runBridge(targetPath: string, input: string, args: string[] = []): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return new Promise((resolve, reject) => {
    const child = fork(bridgeScript, [targetPath, ...args], {
      stdio: ["ignore", "pipe", "pipe", "ipc"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (d) => (stdout += d.toString("utf8")));
    child.stderr?.on("data", (d) => (stderr += d.toString("utf8")));
    child.on("error", reject);
    child.on("exit", (code) => resolve({ stdout, stderr, code }));
    child.send({ t: "stdin", data: input });
    child.send({ t: "eof" });
  });
}

describe("utilityProcess stdioWorker & Electron Fuses", () => {
  it("forwards stdin/eof and argv to CJS scripts", async () => {
    const cjs = path.join(tmpDir, "echo.cjs");
    fs.writeFileSync(
      cjs,
      `let data = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => (data += c));
process.stdin.on("end", () => process.stdout.write(JSON.stringify({ argv: process.argv.slice(2), data })));
`
    );
    const res = await runBridge(cjs, "hello-cjs", ["--stdio", "42"]);
    expect(res.code).toBe(0);
    expect(JSON.parse(res.stdout)).toEqual({ argv: ["--stdio", "42"], data: "hello-cjs" });
  });

  it("forwards stdin/eof and argv to ESM (.mjs) scripts", async () => {
    const mjs = path.join(tmpDir, "echo.mjs");
    fs.writeFileSync(
      mjs,
      `let data = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => (data += c));
process.stdin.on("end", () => process.stdout.write(JSON.stringify({ argv: process.argv.slice(2), data })));
`
    );
    const res = await runBridge(mjs, "hello-esm", ["--mode=test"]);
    expect(res.code).toBe(0);
    expect(JSON.parse(res.stdout)).toEqual({ argv: ["--mode=test"], data: "hello-esm" });
  });

  it("configures strict Electron Fuses while keeping ad-hoc macOS builds launchable", () => {
    const macUnsigned = buildFuseOptions({ platform: "darwin", hasAsarIntegrity: false });
    expect(macUnsigned.version).toBe(FuseVersion.V1);
    expect(macUnsigned.resetAdHocDarwinSignature).toBe(true);
    expect(macUnsigned[FuseV1Options.RunAsNode]).toBe(false);
    expect(macUnsigned[FuseV1Options.EnableCookieEncryption]).toBe(true);
    expect(macUnsigned[FuseV1Options.EnableNodeOptionsEnvironmentVariable]).toBe(false);
    expect(macUnsigned[FuseV1Options.EnableNodeCliInspectArguments]).toBe(false);
    expect(macUnsigned[FuseV1Options.OnlyLoadAppFromAsar]).toBe(true);
    expect(macUnsigned[FuseV1Options.EnableEmbeddedAsarIntegrityValidation]).toBe(false);

    const winBuild = buildFuseOptions({ platform: "win32", hasAsarIntegrity: false });
    expect(winBuild.resetAdHocDarwinSignature).toBe(false);
    expect(winBuild[FuseV1Options.EnableEmbeddedAsarIntegrityValidation]).toBe(true);
  });

  it("never sets ELECTRON_RUN_AS_NODE=1 in any production electron/ module", () => {
    const walk = (dir: string): string[] => {
      const out: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...walk(full));
        else if (entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) out.push(full);
      }
      return out;
    };
    const offenders: string[] = [];
    for (const file of walk(__dirname)) {
      const content = fs.readFileSync(file, "utf8");
      if (/ELECTRON_RUN_AS_NODE\s*:/.test(content)) offenders.push(path.relative(__dirname, file));
    }
    expect(offenders).toEqual([]);
  });
});
