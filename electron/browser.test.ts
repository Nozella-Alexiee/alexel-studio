import { describe, expect, it, vi } from "vitest";

const dialogMock = vi.hoisted(() => ({
  showMessageBox: vi.fn(),
  showMessageBoxSync: vi.fn(() => {
    throw new Error("dialog sinkron membekukan main process");
  }),
}));
vi.mock("electron", () => ({ BrowserWindow: class {}, WebContentsView: class {}, session: {}, ipcMain: { on: vi.fn() }, dialog: dialogMock }));
const {
  normalizeUrl,
  answerDialog,
  setBounds,
  destroyBrowser,
  recordConsoleEntry,
  recordNetworkFailure,
  browserTelemetry,
  getActiveBrowserTelemetry,
  browserCapture,
  captureActiveBrowser,
  browserInspectMode,
  browserClearTelemetry,
  handleInspectedMessage,
  _test,
} = await import("./browser");

describe("browser", () => {
  it("menormalkan alamat", () => {
    expect(normalizeUrl("localhost:3000/x")).toBe("http://localhost:3000/x");
    expect(normalizeUrl(":5173")).toBe("http://localhost:5173");
    expect(normalizeUrl("example.com")).toBe("https://example.com");
    expect(normalizeUrl("https://a.test")).toBe("https://a.test");
    expect(normalizeUrl("cara pakai docker")).toBe("https://duckduckgo.com/?q=cara%20pakai%20docker");
    expect(normalizeUrl("")).toBe("about:blank");
    expect(normalizeUrl("127.0.0.1:8080")).toBe("http://127.0.0.1:8080");
  });
});

describe("dialog halaman di tab browser", () => {
  const fakeTab = (tabId: number, wcId: number) => {
    const wc = { id: wcId, isDestroyed: () => false, close: vi.fn() };
    _test.views.set(tabId, { view: { webContents: wc } as never, win: { contentView: { removeChildView: vi.fn() } } as never, visible: true, dialogs: new Set() });
  };
  const ev = (id: number) => ({ sender: { id, getURL: () => "https://contoh.test/a" }, returnValue: undefined as unknown });
  const deferred = () => {
    let resolve!: (v: { response: number }) => void;
    const p = new Promise<{ response: number }>((r) => (resolve = r));
    return { p, resolve };
  };

  it("confirm: dialog asinkron, main tidak menunggu, jawaban diisi saat dialog ditutup", async () => {
    fakeTab(1, 101);
    const d = deferred();
    dialogMock.showMessageBox.mockReturnValueOnce(d.p);
    const e = ev(101);
    const done = answerDialog(e, "confirm", "Hapus?");
    // Dialog terbuka tetapi handler sudah kembali: main bebas mengerjakan hal lain.
    await Promise.resolve();
    expect(dialogMock.showMessageBox).toHaveBeenCalledTimes(1);
    expect(dialogMock.showMessageBoxSync).not.toHaveBeenCalled();
    expect(e.returnValue).toBeUndefined();
    d.resolve({ response: 0 });
    await done;
    expect(e.returnValue).toBe(true);
  });

  it("confirm dibatalkan → false; alert dan prompt → null", async () => {
    fakeTab(2, 102);
    dialogMock.showMessageBox.mockResolvedValueOnce({ response: 1 });
    const c = ev(102);
    await answerDialog(c, "confirm", "Lanjut?");
    expect(c.returnValue).toBe(false);
    dialogMock.showMessageBox.mockResolvedValueOnce({ response: 0 });
    const a = ev(102);
    await answerDialog(a, "alert", "Halo");
    expect(a.returnValue).toBeNull();
    dialogMock.showMessageBox.mockResolvedValueOnce({ response: 0 });
    const p = ev(102);
    await answerDialog(p, "prompt", "Nama?");
    expect(p.returnValue).toBeNull();
  });

  it("pengirim yang bukan tab browser langsung mendapat null tanpa dialog", async () => {
    dialogMock.showMessageBox.mockClear();
    const e = ev(999);
    await answerDialog(e, "confirm", "x");
    expect(e.returnValue).toBeNull();
    expect(dialogMock.showMessageBox).not.toHaveBeenCalled();
  });

  it("tab ditutup saat dialog terbuka: dialog dibatalkan dan halaman mendapat jawaban batal", async () => {
    fakeTab(3, 103);
    let signal: AbortSignal | undefined;
    dialogMock.showMessageBox.mockImplementationOnce((_w: unknown, o: { signal: AbortSignal; cancelId: number }) => {
      signal = o.signal;
      return new Promise((r) => o.signal.addEventListener("abort", () => r({ response: o.cancelId })));
    });
    const e = ev(103);
    const done = answerDialog(e, "confirm", "Simpan?");
    await Promise.resolve();
    destroyBrowser(3);
    await done;
    expect(signal?.aborted).toBe(true);
    expect(e.returnValue).toBe(false);
  });

  it("[BE-B4-009] membatasi flood dialog, mendukung opsi suppress checkbox, dan membatalkan dialog saat tab disembunyikan", async () => {
    // 1. Flood > 4 dialogs in 3s auto-suppresses further dialogs
    dialogMock.showMessageBox.mockClear();
    fakeTab(4, 104);
    for (let i = 0; i < 4; i++) {
      dialogMock.showMessageBox.mockResolvedValueOnce({ response: 0 });
      await answerDialog(ev(104), "alert", `msg-${i}`);
    }
    expect(dialogMock.showMessageBox).toHaveBeenCalledTimes(4);
    const floodEv = ev(104);
    await answerDialog(floodEv, "confirm", "loop");
    expect(dialogMock.showMessageBox).toHaveBeenCalledTimes(4);
    expect(floodEv.returnValue).toBe(false);

    // 2. Checkbox suppress on 2nd dialog blocks 3rd dialog
    dialogMock.showMessageBox.mockClear();
    fakeTab(5, 105);
    dialogMock.showMessageBox.mockResolvedValueOnce({ response: 0, checkboxChecked: false });
    await answerDialog(ev(105), "alert", "first");
    dialogMock.showMessageBox.mockResolvedValueOnce({ response: 0, checkboxChecked: true });
    await answerDialog(ev(105), "alert", "second");
    const suppressedEv = ev(105);
    await answerDialog(suppressedEv, "alert", "third");
    expect(dialogMock.showMessageBox).toHaveBeenCalledTimes(2);
    expect(suppressedEv.returnValue).toBeNull();

    // 3. setBounds(..., visible: false) aborts active dialogs
    const wc = { id: 106, isDestroyed: () => false, close: vi.fn() };
    _test.views.set(6, {
      view: { webContents: wc, setBounds: vi.fn(), setVisible: vi.fn() } as never,
      win: { webContents: { getZoomFactor: () => 1 }, contentView: { removeChildView: vi.fn() } } as never,
      visible: true,
      dialogs: new Set(),
    });
    let hideSignal: AbortSignal | undefined;
    dialogMock.showMessageBox.mockImplementationOnce((_w: unknown, o: { signal: AbortSignal; cancelId: number }) => {
      hideSignal = o.signal;
      return new Promise((r) => o.signal.addEventListener("abort", () => r({ response: o.cancelId })));
    });
    const hideEv = ev(106);
    const pending = answerDialog(hideEv, "confirm", "Tunggu?");
    await Promise.resolve();
    setBounds(6, { x: 0, y: 0, width: 800, height: 600, visible: false });
    await pending;
    expect(hideSignal?.aborted).toBe(true);
    expect(hideEv.returnValue).toBe(false);
    destroyBrowser(6);
  });
});

describe("telemetri browser, inspect element & capture (@browser)", () => {
  const setupTab = (tabId: number, wcId: number, tag: string) => {
    _test.views.clear();
    const events: { event: string; payload: unknown }[] = [];
    const executeJavaScript = vi.fn().mockResolvedValue(true);
    const capturePage = vi.fn().mockResolvedValue({
      toDataURL: () => "data:image/png;base64,AAAA",
      getSize: () => ({ width: 1280, height: 800 }),
    });
    const wc = {
      id: wcId,
      isDestroyed: () => false,
      close: vi.fn(),
      getURL: () => "http://localhost:5173/dashboard",
      getTitle: () => "Dashboard App",
      executeJavaScript,
      capturePage,
    };
    _test.views.set(tabId, {
      view: { webContents: wc } as never,
      win: { contentView: { removeChildView: vi.fn() } } as never,
      visible: true,
      tag,
      ctx: { emit: (event: string, payload: unknown) => events.push({ event, payload }) } as never,
      dialogs: new Set(),
      console: [],
      network: [],
      inspected: null,
      inspectMode: false,
      inspectToken: null,
      lastActiveAt: Date.now(),
    });
    return { events, executeJavaScript, capturePage };
  };

  it("merekam ring-buffer console & network error maksimal 50 entri dan bisa dibersihkan", () => {
    setupTab(20, 201, "alexel:browser:t20");
    for (let i = 0; i < 60; i++) {
      recordConsoleEntry(20, { level: "error", message: `err-${i}`, ts: i });
      recordNetworkFailure(20, { url: `http://localhost/api/${i}`, status: 500, method: "GET", ts: i });
    }
    const tel = browserTelemetry("alexel:browser:t20");
    expect(tel.url).toBe("http://localhost:5173/dashboard");
    expect(tel.title).toBe("Dashboard App");
    expect(tel.console).toHaveLength(50);
    expect(tel.console[0].message).toBe("err-10");
    expect(tel.network).toHaveLength(50);
    expect(tel.network[49].url).toBe("http://localhost/api/59");

    const activeTel = getActiveBrowserTelemetry();
    expect(activeTel?.title).toBe("Dashboard App");

    browserClearTelemetry(20);
    const cleared = browserTelemetry(20);
    expect(cleared.console).toEqual([]);
    expect(cleared.network).toEqual([]);
    expect(cleared.inspected).toBeNull();
    destroyBrowser(20);
  });

  it("mode inspect memvalidasi token nonce sebelum menyimpan elemen hasil inspect", async () => {
    const { events, executeJavaScript } = setupTab(21, 202, "alexel:browser:t21");
    const res = await browserInspectMode("21", true);
    expect(res).toEqual({ ok: true });
    expect(executeJavaScript).toHaveBeenCalledTimes(1);
    const entry = _test.views.get(21)!;
    const token = entry.inspectToken!;
    expect(token).toBeTruthy();

    // Token salah ditolak
    expect(handleInspectedMessage(202, "wrong-token", { selector: "div", tag: "div", text: "x", rect: { x: 0, y: 0, width: 10, height: 10 }, styles: {} })).toBe(false);
    expect(browserTelemetry(21).inspected).toBeNull();

    // Token cocok diterima dan menyiarkan event inspected
    const accepted = handleInspectedMessage(202, token, {
      selector: "#save-btn",
      tag: "button",
      text: "Simpan",
      rect: { x: 12, y: 24, width: 100, height: 32 },
      styles: { color: "rgb(255, 255, 255)", display: "inline-flex" },
    });
    expect(accepted).toBe(true);
    expect(browserTelemetry(21).inspected).toMatchObject({ selector: "#save-btn", tag: "button", text: "Simpan" });
    expect(events.some((e) => (e.payload as { type?: string }).type === "inspected")).toBe(true);

    // Nonaktifkan inspect mode berjalan bersih
    await browserInspectMode("21", false);
    destroyBrowser(21);
  });

  it("browserCapture & captureActiveBrowser mengembalikan dataUrl dan dimensi viewport", async () => {
    setupTab(22, 203, "alexel:browser:t22");
    const cap = await browserCapture("alexel:browser:t22");
    expect(cap).toEqual({ dataUrl: "data:image/png;base64,AAAA", width: 1280, height: 800 });
    const activeCap = await captureActiveBrowser();
    expect(activeCap).toEqual({
      dataUrl: "data:image/png;base64,AAAA",
      width: 1280,
      height: 800,
      url: "http://localhost:5173/dashboard",
      title: "Dashboard App",
    });
    destroyBrowser(22);
  });

  it("[BE-B4-012] cancelling inspect emits null (not stale inspected) and enforces winId ownership", async () => {
    const { events } = setupTab(23, 204, "alexel:browser:t23");
    const tab = _test.views.get(23)!;
    tab.ctx = { windowId: 7, emit: (event: string, payload: unknown) => events.push({ event, payload }) } as never;

    // Cross-window capture/inspect/clearTelemetry are blocked
    expect(await browserCapture(23, 8)).toBeNull();
    expect(await browserInspectMode(23, true, 8)).toEqual({ ok: false });
    expect(await browserCapture(23, 7)).not.toBeNull();

    // Inspect an element, then start inspect again and cancel (payload === null)
    await browserInspectMode(23, true, 7);
    const tok1 = tab.inspectToken!;
    expect(handleInspectedMessage(204, tok1, { selector: "#old", tag: "div", text: "old", rect: { x: 0, y: 0, width: 1, height: 1 }, styles: {} })).toBe(true);
    expect(browserTelemetry(23, 7).inspected?.selector).toBe("#old");

    await browserInspectMode(23, true, 7);
    const tok2 = tab.inspectToken!;
    expect(handleInspectedMessage(204, tok2, null)).toBe(true);
    const lastEvent = events[events.length - 1].payload as { type: string; inspected: unknown };
    expect(lastEvent.type).toBe("inspected");
    expect(lastEvent.inspected).toBeNull();

    // Cross-window clearTelemetry does not wipe owner telemetry
    browserClearTelemetry(23, 8);
    expect(browserTelemetry(23, 7).inspected?.selector).toBe("#old");
    browserClearTelemetry(23, 7);
    expect(browserTelemetry(23, 7).inspected).toBeNull();
    destroyBrowser(23, 7);
  });
});
