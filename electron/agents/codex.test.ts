import { afterEach, describe, expect, it, vi } from "vitest";
import { _test, changeDiff, codexPolicy, effortFor, fetchModelList, itemInput, parseError, sandboxPolicy } from "./codex";

afterEach(() => {
  _test.resetCache();
});

describe("Codex app-server", () => {
  it("mode panel → kebijakan Codex", () => {
    expect(codexPolicy("untrusted")).toEqual({ approvalPolicy: "untrusted", sandbox: "workspace-write" });
    expect(codexPolicy("read-only")).toEqual({ approvalPolicy: "on-request", sandbox: "read-only" });
    expect(codexPolicy("apa-saja")).toEqual({ approvalPolicy: "untrusted", sandbox: "workspace-write" });
  });
  it("kebijakan sandbox: workspaceWrite mengizinkan akses jaringan, readOnly tidak", () => {
    expect(sandboxPolicy("workspace-write", "/test")).toEqual({
      type: "workspaceWrite",
      writableRoots: ["/test"],
      networkAccess: true,
      excludeTmpdirEnvVar: false,
      excludeSlashTmp: false,
    });
    expect(sandboxPolicy("read-only", "/test")).toEqual({
      type: "readOnly",
      networkAccess: false,
    });
  });
  it("isi berkas baru jadi baris tambah; unified diff dibiarkan", () => {
    expect(changeDiff({ kind: { type: "add" }, diff: "halo\ndunia\n" })).toBe("+halo\n+dunia");
    expect(changeDiff({ kind: { type: "update" }, diff: "@@ -1 +1 @@\n-a\n+b" })).toBe("@@ -1 +1 @@\n-a\n+b");
  });
  it("item perintah & perubahan berkas jadi input kartu", () => {
    expect(itemInput({ type: "commandExecution", command: "ls", cwd: "/x" })).toEqual({ command: "ls", cwd: "/x" });
    const f = itemInput({ type: "fileChange", changes: [{ path: "/p/a.txt", kind: { type: "add" }, diff: "hi" }] });
    expect(f.file_path).toBe("/p/a.txt");
    expect(f.diff).toBe("+hi");
  });
  it("pesan error API diringkas", () => {
    expect(parseError('{"type":"error","error":{"message":"Model tidak didukung"}}')).toBe("Model tidak didukung");
    expect(parseError("biasa")).toBe("biasa");
  });
});

describe("Codex model/list paginasi & effort per model", () => {
  it("mengambil model lintas halaman, memfilter hidden, memetakan isDefault & supportsEffort", async () => {
    const request = vi.fn(async (_method: string, params?: { cursor?: string }) => {
      if (!params?.cursor) {
        return {
          data: [
            {
              id: "gpt-5.3-codex",
              displayName: "GPT-5.3 Codex",
              description: "Default coding model",
              isDefault: true,
              defaultReasoningEffort: "medium",
              supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "medium" }, { reasoningEffort: "high" }],
            },
            { id: "hidden-internal", displayName: "Hidden", hidden: true },
          ],
          nextCursor: "cur-2",
        };
      }
      return {
        data: [
          {
            id: "gpt-4.1-mini",
            description: "No reasoning effort",
            supportedReasoningEfforts: [],
          },
        ],
        nextCursor: null,
      };
    });

    const models = await fetchModelList({ request });
    expect(request).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenNthCalledWith(1, "model/list", { limit: 100 }, 30_000);
    expect(request).toHaveBeenNthCalledWith(2, "model/list", { limit: 100, cursor: "cur-2" }, 30_000);
    expect(models).toEqual([
      {
        value: "gpt-5.3-codex",
        displayName: "GPT-5.3 Codex",
        description: "Default coding model",
        isDefault: true,
        defaultEffort: "medium",
        supportsEffort: true,
        supportedEffortLevels: ["low", "medium", "high"],
      },
      {
        value: "gpt-4.1-mini",
        displayName: "gpt-4.1-mini",
        description: "No reasoning effort",
        isDefault: false,
        defaultEffort: undefined,
        supportsEffort: false,
        supportedEffortLevels: [],
      },
    ]);
    expect(_test.getCachedModels()).toEqual(models);
    expect(_test.getCachedEfforts().get("gpt-5.3-codex")).toEqual(["low", "medium", "high"]);
    expect(_test.getCachedEfforts().get("gpt-4.1-mini")).toEqual([]);
  });

  it("hanya mengirim effort yang didukung model (s.efforts -> cachedEfforts -> default)", async () => {
    // Daftar belum diketahui sama sekali -> kirim apa adanya
    expect(effortFor(null, "gpt-5", "high")).toBe("high");
    expect(effortFor(null, "gpt-5", null)).toBeNull();

    // Populate cache via fetchModelList
    await fetchModelList({
      request: async () => ({
        data: [
          {
            id: "gpt-5-codex",
            isDefault: true,
            supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "medium" }, { reasoningEffort: "high" }],
          },
          {
            id: "gpt-no-effort",
            supportedReasoningEfforts: [],
          },
        ],
      }),
    });

    // Cek dari session.efforts langsung
    const sess = {
      defaultModel: "gpt-5-codex",
      efforts: new Map<string, string[]>([
        ["gpt-5-codex", ["low", "medium", "high", "ultra"]],
        ["gpt-empty", []],
      ]),
    };
    expect(effortFor(sess, "gpt-5-codex", "ultra")).toBe("ultra");
    expect(effortFor(sess, "gpt-5-codex", "max")).toBeNull();
    expect(effortFor(sess, "gpt-empty", "low")).toBeNull();

    // Fallback ke cachedEfforts
    expect(effortFor(null, "gpt-5-codex", "high")).toBe("high");
    expect(effortFor(null, "gpt-5-codex", "max")).toBeNull();
    expect(effortFor(null, "gpt-no-effort", "low")).toBeNull();

    // Fallback ke model default ketika model null
    expect(effortFor(null, null, "medium")).toBe("medium");
    expect(effortFor(null, null, "xhigh")).toBeNull();
  });
});
