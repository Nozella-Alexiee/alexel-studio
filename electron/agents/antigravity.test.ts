import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { _test, agyArgs, agyStatusFor, agyWarm, isAuthText, parseModels } from "./antigravity";

const posix = process.platform === "win32" ? it.skip : it;

function fakeAgy(body: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alexel-agy-"));
  const f = path.join(dir, "agy");
  fs.writeFileSync(f, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return f;
}

afterEach(() => {
  _test.setLastModels([]);
});

describe("Antigravity: status masuk", () => {
  it("mengenali pesan belum masuk, bukan kata 'auth' sembarang", () => {
    expect(isAuthText("Print mode: not authenticated, trying silent auth")).toBe(true);
    expect(isAuthText("Print mode: not logged in and no controlling terminal; cannot complete interactive login")).toBe(true);
    expect(isAuthText("Open the following URL in your local browser to authenticate:")).toBe(true);
    expect(isAuthText("Edited src/author.ts")).toBe(false);
    expect(isAuthText("authored by Alex")).toBe(false);
  });
  posix("masuk = daftar model dari `agy models`", async () => {
    const f = fakeAgy('case "$1" in --version) echo 1.3.6;; models) printf "gemini-3\\tGemini 3\\nclaude-x\\tClaude X\\n";; esac');
    const st = await agyStatusFor(f);
    expect(st).toMatchObject({ installed: true, version: "1.3.6", loggedIn: true });
  });
  posix("belum masuk = pesan auth di keluaran `agy models`", async () => {
    const f = fakeAgy('case "$1" in --version) echo 1.3.6;; models) echo "not logged in" >&2; exit 1;; esac');
    expect((await agyStatusFor(f)).loggedIn).toBe(false);
  });
  posix("tidak diketahui (error lain) = null, bukan false", async () => {
    const f = fakeAgy('case "$1" in --version) echo 1.3.6;; models) echo "network unreachable" >&2; exit 1;; esac');
    expect((await agyStatusFor(f)).loggedIn).toBeNull();
  });
  it("tidak terpasang", async () => {
    expect(await agyStatusFor(null)).toMatchObject({ installed: false });
  });
});

describe("Antigravity: grouping model & guard konflik --effort", () => {
  const sampleOut = [
    "\r\x1b[2K⠋ Fetching available models...\rgemini-4-neon-high\tGemini 4 Neon (High)",
    "gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)",
    "gemini-4-neon-medium\tGemini 4 Neon (Medium)",
    "gemini-4-neon-low\tGemini 4 Neon (Low)",
    "gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)",
    "gemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)",
    "gemini-4-hydrogen-xhigh\tGemini 4 Hydrogen (XHigh)",
    "gemini-4-hydrogen-medium\tGemini 4 Hydrogen (Medium)",
    "gemini-pro-orchestrator-neon\tOrchestrator (Neon)",
    "gemini-pro-orchestrator\tOrchestrator (Carbon)",
    "claude-opus-5-5-low\tClaude Opus 5.5 (Low)",
    "claude-opus-5-5-high\tClaude Opus 5.5 (High)",
  ].join("\n");

  it("mengelompokkan model berakhiran effort dalam urutan kanonik dan menandai orchestrator non-effort", () => {
    const models = parseModels(sampleOut);
    expect(models.map((m) => m.value)).toEqual([
      "gemini-4-neon",
      "gemini-4-hydrogen",
      "gemini-pro-orchestrator-neon",
      "gemini-pro-orchestrator",
      "claude-opus-5-5",
    ]);

    const neon = models.find((m) => m.value === "gemini-4-neon")!;
    expect(neon).toEqual({
      value: "gemini-4-neon",
      displayName: "Gemini 4 Neon",
      supportsEffort: true,
      supportedEffortLevels: ["low", "medium", "high", "xhigh"],
    });

    const hydrogen = models.find((m) => m.value === "gemini-4-hydrogen")!;
    expect(hydrogen.isDefault).toBe(true);
    expect(hydrogen.supportedEffortLevels).toEqual(["low", "medium", "high", "xhigh"]);

    const orch = models.find((m) => m.value === "gemini-pro-orchestrator")!;
    expect(orch).toEqual({
      value: "gemini-pro-orchestrator",
      displayName: "Orchestrator (Carbon)",
      supportsEffort: false,
      supportedEffortLevels: [],
    });

    const opus = models.find((m) => m.value === "claude-opus-5-5")!;
    expect(opus.supportedEffortLevels).toEqual(["low", "high"]);
  });

  it("menandai model grouped pertama sebagai default bila gemini-4-hydrogen tidak ada", () => {
    const models = parseModels("gemini-pro-orchestrator\tOrchestrator\nclaude-sonnet-5-5-high\tClaude Sonnet 5.5 (High)\n");
    expect(models.find((m) => m.value === "claude-sonnet-5-5")?.isDefault).toBe(true);
    expect(models.find((m) => m.value === "gemini-pro-orchestrator")?.isDefault).toBeUndefined();
  });

  it("menormalkan model berakhiran effort + --effort agar tidak pernah bentrok", () => {
    const catalog = parseModels(sampleOut);
    const args = agyArgs({ cwd: "/x", model: "gemini-4-hydrogen-low", effort: "high", mode: "plan", resume: null }, catalog);
    expect(args).toContain("--model");
    expect(args[args.indexOf("--model") + 1]).toBe("gemini-4-hydrogen");
    expect(args).toContain("--effort");
    expect(args[args.indexOf("--effort") + 1]).toBe("high");

    // Effort tidak didukung oleh base model -> buang --effort
    const badEffort = agyArgs({ cwd: "/x", model: "gemini-4-hydrogen-low", effort: "max", mode: "plan", resume: null }, catalog);
    expect(badEffort[badEffort.indexOf("--model") + 1]).toBe("gemini-4-hydrogen-low");
    expect(badEffort).not.toContain("--effort");

    // Base model tidak dikenal -> jangan kirim --effort agar tidak bentrok dengan akhiran
    const unknownBase = agyArgs({ cwd: "/x", model: "unknown-model-low", effort: "high", mode: "plan", resume: null }, catalog);
    expect(unknownBase[unknownBase.indexOf("--model") + 1]).toBe("unknown-model-low");
    expect(unknownBase).not.toContain("--effort");

    // Tanpa effort -> kirim model apa adanya tanpa --effort
    const noEffort = agyArgs({ cwd: "/x", model: "gemini-4-hydrogen-low", effort: null, mode: "plan", resume: null }, catalog);
    expect(noEffort[noEffort.indexOf("--model") + 1]).toBe("gemini-4-hydrogen-low");
    expect(noEffort).not.toContain("--effort");
  });

  it("menghilangkan --effort untuk orchestrator dan effort tak didukung pada model default", () => {
    const catalog = parseModels(sampleOut);
    const orchArgs = agyArgs({ cwd: "/x", model: "gemini-pro-orchestrator", effort: "high", mode: "plan", resume: null }, catalog);
    expect(orchArgs[orchArgs.indexOf("--model") + 1]).toBe("gemini-pro-orchestrator");
    expect(orchArgs).not.toContain("--effort");

    // Bahkan saat katalog kosong, regex orchestrator tetap membuang --effort
    const orchEmpty = agyArgs({ cwd: "/x", model: "gemini-pro-orchestrator-neon", effort: "high", mode: "plan", resume: null }, []);
    expect(orchEmpty).not.toContain("--effort");

    // Default model (null) hanya mendukung low..xhigh -> buang max, izinkan high
    const defMax = agyArgs({ cwd: "/x", model: null, effort: "max", mode: "plan", resume: null }, catalog);
    expect(defMax).not.toContain("--effort");
    const defHigh = agyArgs({ cwd: "/x", model: null, effort: "high", mode: "plan", resume: null }, catalog);
    expect(defHigh[defHigh.indexOf("--effort") + 1]).toBe("high");
  });

  it("agyWarm memancarkan init-${key} langsung dari cache bila tersedia", async () => {
    const catalog = parseModels(sampleOut);
    _test.setLastModels(catalog);
    const emitted: { event: string; payload: any }[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
    const ctx = {
      userData: os.tmpdir(),
      emit: (event: string, payload: unknown) => emitted.push({ event, payload }),
    } as any; // eslint-disable-line @typescript-eslint/no-explicit-any
    await agyWarm(ctx, "chat-1", {});
    expect(emitted).toHaveLength(1);
    expect(emitted[0].event).toBe("agent-event");
    const parsed = JSON.parse(emitted[0].payload.line);
    expect(parsed.type).toBe("control_response");
    expect(parsed.response.request_id).toBe("init-chat-1");
    expect(parsed.response.response.models).toEqual(catalog);
  });
});
