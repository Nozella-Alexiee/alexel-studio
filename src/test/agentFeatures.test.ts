import fs from "node:fs";
import path from "node:path";
import { EditorState, Prec } from "@codemirror/state";
import { keymap } from "@codemirror/view";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

beforeAll(() => {
  const g = globalThis as Record<string, unknown>;
  g.document ??= {
    documentElement: { dataset: {} },
    createElement: (tag: string) => {
      const attrs = new Map<string, string>();
      const listeners = new Map<string, ((ev: unknown) => void)[]>();
      return {
        tagName: tag.toUpperCase(),
        nodeType: 1,
        style: {},
        type: "",
        className: "",
        textContent: "",
        title: "",
        appendChild: (c: unknown) => c,
        setAttribute: (k: string, v: string) => attrs.set(k, v),
        getAttribute: (k: string) => attrs.get(k) ?? null,
        addEventListener: (ev: string, fn: (e: unknown) => void) => {
          const list = listeners.get(ev) ?? [];
          list.push(fn);
          listeners.set(ev, list);
        },
        dispatchEvent: (ev: { type: string; preventDefault?: () => void }) => {
          for (const fn of listeners.get(ev.type) ?? []) fn(ev);
          return true;
        },
      };
    },
  };
  g.window ??= globalThis;
  g.requestAnimationFrame ??= (cb: () => void) => setTimeout(cb, 0);
});

afterEach(() => vi.restoreAllMocks());

describe("agentReview: aksesibilitas hunk & Mod-Enter non-hijack", () => {
  it("tombol hunk memakai click handler (bukan mousedown) serta type=button dan aria-label", async () => {
    const { _test } = await import("../editor/agentReview");
    const onAccept = vi.fn();
    const onReject = vi.fn();
    const acceptBtn = _test.control("accept", onAccept) as unknown as {
      type: string;
      getAttribute: (k: string) => string | null;
      dispatchEvent: (ev: { type: string; preventDefault?: () => void }) => void;
    };
    const rejectBtn = _test.control("reject", onReject) as unknown as typeof acceptBtn;

    expect(acceptBtn.type).toBe("button");
    expect(rejectBtn.type).toBe("button");
    expect(acceptBtn.getAttribute("aria-label")).toBeTruthy();
    expect(rejectBtn.getAttribute("aria-label")).toBeTruthy();

    const prevent = vi.fn();
    acceptBtn.dispatchEvent({ type: "mousedown", preventDefault: prevent });
    expect(prevent).toHaveBeenCalledTimes(1);
    expect(onAccept).not.toHaveBeenCalled();

    acceptBtn.dispatchEvent({ type: "click" });
    expect(onAccept).toHaveBeenCalledTimes(1);

    rejectBtn.dispatchEvent({ type: "click" });
    expect(onReject).toHaveBeenCalledTimes(1);
  });

  it("reviewExtension tidak memakai Prec.high dan tidak membajak Mod-Enter di .sql/.http", async () => {
    const { _test } = await import("../editor/agentReview");
    const src = fs.readFileSync(path.resolve(__dirname, "../editor/agentReview.ts"), "utf8");
    expect(src).not.toContain("Prec.high");

    const sqlExt = _test.reviewExtension({ path: "/proj/query.sql", chatKey: "c1", turnId: "t1", created: false }, "SELECT 1;\n");
    const httpExt = _test.reviewExtension({ path: "/proj/api.http", chatKey: "c1", turnId: "t1", created: false }, "GET https://x\n");
    const tsExt = _test.reviewExtension({ path: "/proj/app.ts", chatKey: "c1", turnId: "t1", created: false }, "const a = 1;\n");

    const runModEnter = (st: EditorState) => {
      for (const mapList of st.facet(keymap)) {
        for (const binding of mapList) {
          if (binding.key === "Mod-Enter" && binding.run) {
            if (binding.run({ state: st } as never)) return true;
          }
        }
      }
      return false;
    };

    const sqlState = EditorState.create({ doc: "SELECT 2;\n", extensions: [sqlExt] });
    const httpState = EditorState.create({ doc: "POST https://x\n", extensions: [httpExt] });
    expect(runModEnter(sqlState)).toBe(false);
    expect(runModEnter(httpState)).toBe(false);

    // Di berkas biasa dengan Prec.high handler lain (mis. MiniEditor), Prec.high menang.
    const highHandler = vi.fn(() => true);
    const tsWithHigh = EditorState.create({
      doc: "const a = 2;\n",
      extensions: [tsExt, Prec.high(keymap.of([{ key: "Mod-Enter", run: highHandler }]))],
    });
    expect(runModEnter(tsWithHigh)).toBe(true);
    expect(highHandler).toHaveBeenCalledTimes(1);
  });
});

describe("inlineClaude (Cmd+K) migrasi ke agentOnce & multi-agen", () => {
  it("memakai agentOnceCall/agentOnceCancelCall dan tidak mengunci UI ke Claude", async () => {
    const src = fs.readFileSync(path.resolve(__dirname, "../editor/inlineClaude.ts"), "utf8");
    expect(src).not.toContain("api.claudeInline");
    expect(src).not.toContain("api.claudeCancel");
    expect(src).not.toContain("Kirim ke Claude?");
    expect(src).not.toContain("Claude tidak menyarankan");
    expect(src).toContain("agentOnceCall");
    expect(src).toContain("agentOnceCancelCall");

    const { api } = await import("../lib/ipc");
    const { agentOnceCall, agentOnceCancelCall } = await import("../claude/agentIpc");
    const spyOnce = vi.spyOn(api, "agentOnce").mockResolvedValue("const ok = true;");
    const spyCancel = vi.spyOn(api, "agentOnceCancel").mockResolvedValue(undefined);
    const out = await agentOnceCall("byok", "run-1", "/proj", "ubah", { profileId: "ollama" });
    expect(out).toBe("const ok = true;");
    expect(spyOnce).toHaveBeenCalledWith("byok", "run-1", "/proj", "ubah", { profileId: "ollama" });
    await agentOnceCancelCall("run-1");
    expect(spyCancel).toHaveBeenCalledWith("run-1");
  });
});

describe("Multi-Tab Agent Sessions, Worktree, BYOK & IPC Adapters", () => {
  it("menjalankan tab paralel di latar belakang dan memulihkan state saat tab diganti", async () => {
    const { api } = await import("../lib/ipc");
    const { setState, getState } = await import("../state/store");
    const C = await import("../claude/claude");

    setState({
      root: "/proj-multi",
      settings: { ...getState().settings, agent: "claude", claudeConsent: true, claudeConfirm: false },
      agentStatus: { claude: { installed: true, loggedIn: true }, byok: { installed: true, loggedIn: true, plan: "Ollama" } },
    });

    const tab1Key = C.activeSessionTab().key;
    vi.spyOn(api, "agentSend").mockResolvedValue(undefined);
    vi.spyOn(api, "agentClose").mockResolvedValue(undefined);

    const sent1 = await C.sendToClaude("Halo tab 1");
    expect(sent1).toBe(true);
    expect(getState().chatRunning).toBe(tab1Key);

    // Buat tab kedua untuk BYOK tanpa mengganggu tab 1 yang masih berjalan.
    const tab2Key = C.createAgentTab({ agent: "byok", title: "Tab BYOK" });
    expect(tab2Key).not.toBe(tab1Key);
    expect(getState().chatKey).toBe(tab2Key);
    expect(getState().chatRunning).toBeNull();
    expect(C.agentNow()).toBe("byok");

    // Tab 1 tetap ditandai berjalan di store multi-tab.
    const tab1 = C.useAgentSessions.getState().tabs.find((t) => t.key === tab1Key)!;
    expect(tab1.chatRunning).toBe(true);
    expect(tab1.chat.some((m) => m.role === "user" && m.text === "Halo tab 1")).toBe(true);

    // Beralih kembali ke tab 1 memulihkan chat & status running tab 1.
    C.switchAgentTab(tab1Key);
    expect(getState().chatKey).toBe(tab1Key);
    expect(getState().chatRunning).toBe(tab1Key);
    expect(getState().chat.some((m) => m.text === "Halo tab 1")).toBe(true);

    C.closeAgentTab(tab2Key);
    C.closeAgentTab(tab1Key);
  });

  it("createWorktreeTab mengikat worktree cwd ke tab dan meneruskannya ke agentSend", async () => {
    const { api } = await import("../lib/ipc");
    const { setState, getState } = await import("../state/store");
    const C = await import("../claude/claude");

    setState({
      root: "/repo-main",
      settings: { ...getState().settings, agent: "claude", claudeConsent: true, claudeConfirm: false },
      agentStatus: { claude: { installed: true, loggedIn: true } },
    });

    const ext = api as unknown as Record<string, unknown>;
    ext.worktreeCreate = vi.fn().mockResolvedValue({
      path: "/tmp/wt/feat-auth",
      branch: "alexel/feat-auth-1",
      baseBranch: "main",
      repoRoot: "/repo-main",
    });
    const sendSpy = vi.spyOn(api, "agentSend").mockResolvedValue(undefined);
    vi.spyOn(api, "agentClose").mockResolvedValue(undefined);

    const wtKey = await C.createWorktreeTab("feat-auth");
    expect(wtKey).toBeTruthy();
    expect(C.effectiveCwd(wtKey!)).toBe("/tmp/wt/feat-auth");

    await C.sendToClaude("Refactor login");
    expect(sendSpy).toHaveBeenCalledWith(
      "claude",
      wtKey,
      expect.objectContaining({ cwd: "/tmp/wt/feat-auth" }),
      expect.any(Array)
    );

    delete ext.worktreeCreate;
    C.closeAgentTab(wtKey!);
  });

  it("ClaudePanel tidak mengandung teks empty state hardcoded 'Claude'", () => {
    const src = fs.readFileSync(path.resolve(__dirname, "../claude/ClaudePanel.tsx"), "utf8");
    expect(src).not.toContain("minta Claude mengubah kode");
  });

  it("adapter rulesList/rulesSave fallback ke readText/writeText saat command belum disambung", async () => {
    const { api } = await import("../lib/ipc");
    const { rulesList, rulesSave } = await import("../claude/agentIpc");

    vi.spyOn(api, "rulesList").mockRejectedValueOnce(new Error("Perintah tidak dikenal: rules_list"));
    vi.spyOn(api, "rulesSave").mockRejectedValueOnce(new Error("Perintah tidak dikenal: rules_save"));
    vi.spyOn(api, "pathKinds").mockResolvedValue([null]);
    vi.spyOn(api, "readText").mockImplementation(async (p) => {
      if (p === "/proj-rules/CLAUDE.md") return { content: "# Rules\n", mtime_ms: 1, eol: "lf" };
      throw new Error("ENOENT");
    });
    const writeSpy = vi.spyOn(api, "writeText").mockResolvedValue(10);
    vi.spyOn(api, "createDir").mockResolvedValue(undefined);

    const list = await rulesList("/proj-rules");
    expect(list.map((r) => [r.rel, r.exists])).toEqual([
      ["CLAUDE.md", true],
      ["AGENTS.md", false],
      [".alexel/rules", false],
    ]);

    const saved = await rulesSave("/proj-rules", "AGENTS.md", "Gunakan Vitest.");
    expect(saved.exists).toBe(true);
    expect(writeSpy).toHaveBeenCalledWith("/proj-rules/AGENTS.md", "Gunakan Vitest.");
  });

  it("refreshByokSession memperbarui status/model BYOK saat tab aktif sudah BYOK dan reset model basi", async () => {
    const { api } = await import("../lib/ipc");
    const { setState, getState } = await import("../state/store");
    const C = await import("../claude/claude");

    setState({
      root: "/proj-byok",
      settings: {
        ...getState().settings,
        agent: "claude",
        claudeConsent: true,
        claudeConfirm: false,
        agentPrefs: { byok: { model: "gpt-4o-stale" } },
      },
      agentStatus: { claude: { installed: true, loggedIn: true } },
    });

    const ext = api as unknown as Record<string, unknown>;
    ext.byokConfig = vi.fn().mockResolvedValue({
      activeProfileId: "ollama",
      persistentSecrets: true,
      profiles: [{ id: "ollama", name: "Ollama (Local)", provider: "openai", baseUrl: "http://localhost:11434/v1", model: "qwen2.5-coder:7b", requiresKey: false, hasKey: false }],
    });
    const statusSpy = vi.spyOn(api, "agentStatus").mockResolvedValue({ installed: true, loggedIn: true, plan: "Ollama (Local)" });
    const warmSpy = vi.spyOn(api, "agentWarm").mockResolvedValue(undefined);
    const sendSpy = vi.spyOn(api, "agentSend").mockResolvedValue(undefined);
    vi.spyOn(api, "agentClose").mockResolvedValue(undefined);

    await C.selectAgent("byok");
    await C.refreshByokSession({ profileId: "ollama", resetModel: true });

    expect(statusSpy).toHaveBeenCalledWith("byok", { profileId: "ollama" });
    expect(warmSpy).toHaveBeenLastCalledWith("byok", C.activeSessionTab().key, expect.objectContaining({ profileId: "ollama", model: null }));
    expect(getState().settings.agentPrefs.byok?.model).toBe("default");

    await C.sendToClaude("Tes BYOK");
    expect(sendSpy).toHaveBeenCalledWith("byok", C.activeSessionTab().key, expect.objectContaining({ profileId: "ollama", model: null }), expect.any(Array));

    delete ext.byokConfig;
    C.closeAgentTab(C.activeSessionTab().key);
  });

  it("byokWarm memancarkan daftar model endpoint walau sesi byokSend belum dimulai", async () => {
    const os = await import("node:os");
    const { byokWarm, byokClose } = await import("../../electron/agents/byok");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "alexel-byok-warm-"));
    const events: { event: string; payload: unknown }[] = [];
    const ctx = {
      userData: tmpDir,
      emit: (event: string, payload: unknown) => events.push({ event, payload }),
      trash: async () => {},
      reveal: () => {},
    };
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ data: [{ id: "llama3.2:latest" }, { id: "qwen2.5-coder:7b" }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );

    try {
      await byokWarm(ctx, "warm-only-key", { profileId: "ollama" });
      await vi.waitFor(() => {
        const modelEvents = events
          .filter((e) => e.event === "agent-event")
          .map((e) => JSON.parse((e.payload as { line: string }).line) as { type?: string; response?: { response?: { models?: { value: string }[] } } })
          .filter((l) => l.type === "control_response");
        const last = modelEvents[modelEvents.length - 1];
        expect(last?.response?.response?.models?.map((m) => m.value)).toContain("llama3.2:latest");
      });
    } finally {
      byokClose("warm-only-key");
      fetchSpy.mockRestore();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
