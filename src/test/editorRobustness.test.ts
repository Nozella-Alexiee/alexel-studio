// Uncaught global shortcut command errors and panel toastOnError behavior.
import { describe, expect, it, vi } from "vitest";

describe("runCommandSafely (shortcut global)", () => {
  const lastToast = async () => {
    const { getState } = await import("../state/store");
    const list = getState().toasts;
    return list[list.length - 1];
  };

  it("exception sinkron dicatat dan ditampilkan sebagai toast galat", async () => {
    const { runCommandSafely } = await import("../app/commands");
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() =>
      runCommandSafely({
        id: "uji.sinkron",
        label: "Uji sinkron",
        run: () => {
          throw new Error("meledak");
        },
      })
    ).not.toThrow();
    const t = await lastToast();
    expect(t?.kind).toBe("error");
    expect(t?.text).toContain("Uji sinkron");
    expect(t?.text).toContain("meledak");
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it("perintah bawaan yang memuat modul lazy mengembalikan promise (galatnya bisa ditangkap)", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("../app/commands.ts", import.meta.url), "utf8");
    expect(src.match(/run: \(\) => import\(/g)?.length ?? 0).toBeGreaterThan(10);
    expect(src).not.toMatch(/run: \(\) => void import\(/);
  });

  it("promise yang ditolak juga ditangkap", async () => {
    const { runCommandSafely } = await import("../app/commands");
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    runCommandSafely({ id: "uji.async", label: "Uji async", run: () => Promise.reject(new Error("gagal jaringan")) });
    await new Promise((r) => setTimeout(r, 0));
    const t = await lastToast();
    expect(t?.kind).toBe("error");
    expect(t?.text).toContain("gagal jaringan");
    err.mockRestore();
  });

  it("perintah yang berhasil tidak memunculkan toast", async () => {
    const { runCommandSafely } = await import("../app/commands");
    const { getState } = await import("../state/store");
    const before = getState().toasts.length;
    const run = vi.fn();
    runCommandSafely({ id: "uji.ok", label: "Uji ok", run });
    await Promise.resolve();
    expect(run).toHaveBeenCalledTimes(1);
    expect(getState().toasts.length).toBe(before);
  });
});

describe("toastOnError (aksi panel: riwayat query, .gitignore, .env.example, server bahasa, batal agen)", () => {
  it("promise yang ditolak menjadi toast galat dan tidak dilempar lagi", async () => {
    const { toastOnError, getState } = await import("../state/store");
    const r = await toastOnError(Promise.reject(new Error("koneksi putus")), (error) => `Gagal memuat riwayat query: ${error}`);
    expect(r).toBeUndefined();
    const t = getState().toasts[getState().toasts.length - 1];
    expect(t?.kind).toBe("error");
    expect(t?.text).toBe("Gagal memuat riwayat query: koneksi putus");
  });

  it("galat bukan Error tetap punya pesan", async () => {
    const { toastOnError, getState } = await import("../state/store");
    await toastOnError(Promise.reject("ditolak"), (error) => `x: ${error}`);
    expect(getState().toasts[getState().toasts.length - 1]?.text).toBe("x: ditolak");
  });

  it("promise yang berhasil meneruskan nilainya tanpa toast", async () => {
    const { toastOnError, getState } = await import("../state/store");
    const before = getState().toasts.length;
    expect(await toastOnError(Promise.resolve(42), () => "tidak dipakai")).toBe(42);
    expect(getState().toasts.length).toBe(before);
  });

  it("panel terkait memakai toastOnError untuk aksi pengguna", async () => {
    const { readFileSync } = await import("node:fs");
    for (const f of ["../db/DbTab.tsx", "../env/EnvBar.tsx", "../panels/SettingsView.tsx"]) {
      expect(readFileSync(new URL(f, import.meta.url), "utf8")).toContain("toastOnError(");
    }
  });
});
