// Sub-komponen Unified Ecosystem Hub: Registry Manager dan .vsix Direct Installer.

import {
  Check,
  Eye,
  FileArchive,
  FolderOpen,
  Globe,
  Loader2,
  Plus,
  ShieldAlert,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useFocusTrap } from "../components/Overlays";
import { IconButton, Spinner } from "../components/ui";
import {
  inspectVsix,
  installFromVsix,
  listRegistries,
  resolveExtensionDeps,
  saveRegistries,
  type ExtensionGraphResult,
  type VsixInspectPreview,
  type VsixSource,
} from "../extensions/install";
import type { ExtRegistryConfig } from "../extensions/market";
import { tl } from "../i18n";
import { errMsg, isNative, pickFile } from "../lib/ipc";
import { toast, useStore } from "../state/store";
import { CompatBadge } from "./CompatBadge";

// ---------------- 1. Multi-Registry Manager Modal ----------------

export function ManageExtRegistriesModal({
  open,
  onClose,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  onSaved: (list: ExtRegistryConfig[]) => void;
}) {
  const [list, setList] = useState<ExtRegistryConfig[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState("");
  const [apiBaseUrl, setApiBaseUrl] = useState("");
  const [priority, setPriority] = useState("10");
  const [requireSha256, setRequireSha256] = useState(true);
  const [federateUpstream, setFederateUpstream] = useState(true);
  const box = useRef<HTMLDivElement>(null);

  useFocusTrap(box, onClose, open);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const items = await listRegistries();
      setList(items);
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  if (!open) return null;

  const persist = async (next: ExtRegistryConfig[]) => {
    setSaving(true);
    try {
      const saved = await saveRegistries(next);
      setList(saved);
      onSaved(saved);
      toast(tl("Konfigurasi registry ekstensi disimpan."), "success");
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setSaving(false);
    }
  };

  const addRegistry = async () => {
    const cleanUrl = apiBaseUrl.trim().replace(/\/+$/, "");
    const cleanName = name.trim();
    if (!cleanName || !/^https?:\/\//i.test(cleanUrl)) {
      toast(tl("Isi nama dan URL API registry (https://…) yang valid."), "error");
      return;
    }
    const id =
      cleanName
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, "-")
        .replace(/^-+|-+$/g, "") || `reg-${Date.now().toString(36)}`;
    if (list.some((r) => r.id === id)) {
      toast(tl("ID registry sudah ada."), "error");
      return;
    }
    const entry: ExtRegistryConfig = {
      id,
      name: cleanName,
      kind: "openvsx-selfhosted",
      apiBaseUrl: cleanUrl,
      enabled: true,
      priority: Math.max(1, Math.min(1000, Number(priority) || 10)),
      trustLevel: "private-verified",
      requireSha256,
      federateUpstream,
    };
    await persist([...list, entry]);
    setName("");
    setApiBaseUrl("");
  };

  return createPortal(
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog hub-modal" role="dialog" aria-modal="true" aria-labelledby="ext-reg-title" ref={box}>
        <div className="security-head">
          <h2 id="ext-reg-title" className="dialog-title">
            <Globe size={15} aria-hidden /> {tl("Kelola Registry Ekstensi")}
          </h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={tl("Tutup")}>
            <X size={15} aria-hidden />
          </button>
        </div>
        <div className="security-body">
          <p className="hint small">
            {tl("Dukung Open VSX publik dan mirror Open VSX self-hosted/internal. Host Microsoft Visual Studio Marketplace diblokir sesuai ketentuan lisensi.")}
          </p>
          {loading ? (
            <div className="pad">
              <Spinner />
            </div>
          ) : (
            <div className="security-list">
              {list.map((r) => (
                <div key={r.id} className="security-row">
                  <div>
                    <div className="security-label">
                      {r.name} <span className="ag-badge">P{r.priority}</span>
                      {r.requireSha256 && <span className="ag-badge">SHA-256</span>}
                    </div>
                    <div className="hint mono">{r.apiBaseUrl}</div>
                  </div>
                  <div className="security-row-actions">
                    <button
                      type="button"
                      className={`btn btn-xs ${r.enabled ? "btn-primary" : ""}`}
                      disabled={saving}
                      onClick={() =>
                        void persist(list.map((x) => (x.id === r.id ? { ...x, enabled: !x.enabled } : x)))
                      }
                    >
                      {r.enabled ? tl("Aktif") : tl("Nonaktif")}
                    </button>
                    {r.id !== "openvsx-public" && (
                      <IconButton
                        label={tl("Hapus {name}", { name: r.name })}
                        disabled={saving}
                        onClick={() => void persist(list.filter((x) => x.id !== r.id))}
                      >
                        <Trash2 size={12} />
                      </IconButton>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="ag-card hub-reg-form">
            <strong className="ag-card-title">{tl("Tambah Registry Self-Hosted")}</strong>
            <div className="ag-form-row">
              <label className="ag-field">
                <span>{tl("Nama")}</span>
                <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Corp Open VSX" aria-label={tl("Nama registry")} />
              </label>
              <label className="ag-field" style={{ maxWidth: 92 }}>
                <span>{tl("Prioritas")}</span>
                <input className="input mono" type="number" min={1} max={1000} value={priority} onChange={(e) => setPriority(e.target.value)} aria-label={tl("Prioritas registry")} />
              </label>
            </div>
            <label className="ag-field">
              <span>{tl("URL API Base")}</span>
              <input className="input mono" value={apiBaseUrl} onChange={(e) => setApiBaseUrl(e.target.value)} placeholder="https://openvsx.internal/api" aria-label={tl("URL API registry")} />
            </label>
            <label className="ag-check">
              <input type="checkbox" checked={requireSha256} onChange={(e) => setRequireSha256(e.target.checked)} />
              <span>{tl("Wajibkan verifikasi checksum SHA-256")}</span>
            </label>
            <label className="ag-check">
              <input type="checkbox" checked={federateUpstream} onChange={(e) => setFederateUpstream(e.target.checked)} />
              <span>{tl("Fallback ke registry berikutnya jika paket 404")}</span>
            </label>
            <div className="ag-form-actions">
              <button type="button" className="btn btn-sm btn-primary" disabled={saving} onClick={() => void addRegistry()}>
                <Plus size={12} aria-hidden /> {tl("Tambah Registry")}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}

// ---------------- 2. Direct .vsix Installer Modal (Local File + HTTPS URL) ----------------

export function VsixInstallerModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const offlineMode = useStore((s) => s.settings.extOfflineMode === true);
  const [mode, setMode] = useState<"file" | "url">("file");
  const [filePath, setFilePath] = useState("");
  const [url, setUrl] = useState("");
  const [expectedSha, setExpectedSha] = useState("");
  const [inspecting, setInspecting] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [preview, setPreview] = useState<VsixInspectPreview | null>(null);
  const [graph, setGraph] = useState<ExtensionGraphResult | null>(null);
  const [installDeps, setInstallDeps] = useState(true);
  const [confirmUnverified, setConfirmUnverified] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useFocusTrap(box, onClose, open);

  useEffect(() => {
    if (!open) {
      setPreview(null);
      setGraph(null);
      setConfirmUnverified(false);
    }
  }, [open]);

  if (!open) return null;

  const chooseLocalFile = async () => {
    const picked = await pickFile([{ name: "VS Code Extension (.vsix)", extensions: ["vsix"] }]);
    if (picked) {
      setFilePath(picked);
      setPreview(null);
      setGraph(null);
    }
  };

  const buildSource = (): VsixSource | null => {
    if (mode === "file") {
      if (!filePath.trim()) return null;
      return { kind: "file", path: filePath.trim() };
    }
    if (!/^https:\/\//i.test(url.trim())) {
      toast(tl("URL .vsix wajib memakai https://."), "error");
      return null;
    }
    return {
      kind: "url",
      url: url.trim(),
      ...(expectedSha.trim() ? { expectedSha256: expectedSha.trim().toLowerCase() } : {}),
    };
  };

  const runInspect = async () => {
    if (mode === "url" && offlineMode) {
      toast(tl("Mode offline aktif. Gunakan pemasangan berkas .vsix lokal."), "info");
      return;
    }
    const source = buildSource();
    if (!source) {
      toast(mode === "file" ? tl("Pilih berkas .vsix terlebih dahulu.") : tl("Masukkan URL https:// berkas .vsix."), "error");
      return;
    }
    setInspecting(true);
    setPreview(null);
    setGraph(null);
    setConfirmUnverified(false);
    try {
      const info = await inspectVsix(source);
      setPreview(info);
      if ((info.extensionDependencies.length > 0 || info.extensionPack.length > 0) && !offlineMode) {
        const g = await resolveExtensionDeps({
          publisher: info.publisher,
          name: info.name,
          extensionDependencies: info.extensionDependencies,
          extensionPack: info.extensionPack,
        }).catch(() => null);
        if (g) setGraph(g);
      }
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setInspecting(false);
    }
  };

  const runInstall = async () => {
    if (!preview || installing) return;
    if (!isNative) {
      toast(tl("Pemasangan .vsix langsung membutuhkan aplikasi desktop Alexel Studio."), "info");
      return;
    }
    if (preview.checksumStatus === "mismatch") {
      toast(tl("Checksum SHA-256 tidak cocok. Pemasangan dibatalkan demi keamanan."), "error");
      return;
    }
    if (preview.checksumStatus === "unavailable" && !confirmUnverified) {
      toast(tl("Centang konfirmasi sidik jari SHA-256 terlebih dahulu."), "info");
      return;
    }
    const source = buildSource();
    if (!source) return;
    setInstalling(true);
    try {
      const pinnedSha = expectedSha.trim() ? expectedSha.trim().toLowerCase() : preview.sha256Computed;
      const res = await installFromVsix(source, {
        confirmUnverified: preview.checksumStatus === "unavailable" ? confirmUnverified : undefined,
        expectedSha256: pinnedSha || undefined,
        installDependencies: installDeps && !offlineMode && (graph?.missing.length ?? 0) > 0,
      });
      if (res) onClose();
    } finally {
      setInstalling(false);
    }
  };

  return createPortal(
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog hub-modal" role="dialog" aria-modal="true" aria-labelledby="vsix-title" ref={box}>
        <div className="security-head">
          <h2 id="vsix-title" className="dialog-title">
            <FileArchive size={15} aria-hidden /> {tl("Pasang Ekstensi dari .vsix")}
          </h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={tl("Tutup")}>
            <X size={15} aria-hidden />
          </button>
        </div>
        <div className="security-body">
          <div className="ag-form-actions">
            <button type="button" className={`chip ${mode === "file" ? "is-on" : ""}`} onClick={() => { setMode("file"); setPreview(null); setGraph(null); setConfirmUnverified(false); }}>
              <FolderOpen size={12} aria-hidden /> {tl("Berkas Lokal (.vsix)")}
            </button>
            <button type="button" className={`chip ${mode === "url" ? "is-on" : ""}`} onClick={() => { setMode("url"); setPreview(null); setGraph(null); setConfirmUnverified(false); }}>
              <Globe size={12} aria-hidden /> {tl("URL HTTPS (.vsix)")}
            </button>
          </div>

          {mode === "file" ? (
            <div className="ag-form-row">
              <label className="ag-field">
                <span>{tl("Path berkas .vsix")}</span>
                <input
                  className="input mono"
                  value={filePath}
                  onChange={(e) => { setFilePath(e.target.value); setPreview(null); setGraph(null); setConfirmUnverified(false); }}
                  placeholder="/path/to/extension.vsix"
                  aria-label={tl("Path berkas .vsix")}
                />
              </label>
              <button type="button" className="btn btn-sm" onClick={() => void chooseLocalFile()}>
                {tl("Pilih Berkas…")}
              </button>
            </div>
          ) : (
            <>
              <label className="ag-field">
                <span>{tl("URL HTTPS berkas .vsix")}</span>
                <input
                  className="input mono"
                  value={url}
                  onChange={(e) => { setUrl(e.target.value); setPreview(null); setGraph(null); setConfirmUnverified(false); }}
                  placeholder="https://github.com/owner/repo/releases/download/v1.0.0/ext.vsix"
                  aria-label={tl("URL berkas .vsix")}
                />
              </label>
              <label className="ag-field">
                <span>{tl("SHA-256 yang diharapkan (opsional)")}</span>
                <input
                  className="input mono"
                  value={expectedSha}
                  onChange={(e) => { setExpectedSha(e.target.value); setPreview(null); setGraph(null); setConfirmUnverified(false); }}
                  placeholder="64 karakter hex sha256…"
                  aria-label={tl("Checksum SHA-256")}
                />
              </label>
            </>
          )}

          <div className="ag-form-actions">
            <button type="button" className="btn btn-sm btn-primary" disabled={inspecting} onClick={() => void runInspect()}>
              {inspecting ? <Loader2 size={12} className="spin" aria-hidden /> : <Eye size={12} aria-hidden />} {tl("Inspeksi .vsix")}
            </button>
          </div>

          {preview && (
            <div className="ag-card hub-vsix-preview" role="region" aria-label={tl("Pratinjau paket .vsix")}>
              <div className="ag-card-head">
                <strong className="ag-card-title">{preview.displayName}</strong>
                <span className="ag-badge">v{preview.version}</span>
                <CompatBadge compat={preview.compat} />
              </div>
              <div className="hint mono small">
                {preview.id} · {preview.publisher} · {(preview.sizeBytes / 1024).toFixed(1)} KB
              </div>
              {preview.description && <p className="hint small">{preview.description}</p>}

              <div className="hub-sha-box">
                <div className="security-label">
                  <span>SHA-256</span>
                  <span className={`security-badge ${preview.checksumStatus === "verified" ? "is-ok" : "is-warn"}`}>
                    {preview.checksumStatus === "verified"
                      ? tl("Terverifikasi")
                      : preview.checksumStatus === "mismatch"
                        ? tl("Tidak cocok")
                        : tl("Belum terverifikasi")}
                  </span>
                </div>
                <code className="mono small" style={{ wordBreak: "break-all" }}>{preview.sha256Computed}</code>
              </div>

              {preview.hasCode && (
                <div className="ag-banner-info">
                  <ShieldAlert size={13} aria-hidden />
                  <span>{tl("Paket berisi kode JavaScript. Setelah terpasang, kode tetap nonaktif sampai kamu mempercayainya.")}</span>
                </div>
              )}

              {(preview.extensionDependencies.length > 0 || preview.extensionPack.length > 0) && (
                <div className="hub-deps-box">
                  <div className="security-label">{tl("Dependensi & Extension Pack")}</div>
                  <div className="hint mono small">
                    {[...preview.extensionDependencies, ...preview.extensionPack].join(", ")}
                  </div>
                  {graph && graph.missing.length > 0 && !offlineMode && (
                    <label className="ag-check">
                      <input type="checkbox" checked={installDeps} onChange={(e) => setInstallDeps(e.target.checked)} />
                      <span>{tl("Pasang {n} dependensi/pack yang belum terpasang", { n: graph.missing.length })}</span>
                    </label>
                  )}
                </div>
              )}

              {preview.checksumStatus === "unavailable" && (
                <label className="ag-check">
                  <input type="checkbox" checked={confirmUnverified} onChange={(e) => setConfirmUnverified(e.target.checked)} />
                  <span>{tl("Saya telah memeriksa sidik jari SHA-256 di atas dan tetap ingin memasang paket ini")}</span>
                </label>
              )}

              <div className="ag-form-actions">
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={installing || preview.checksumStatus === "mismatch" || (preview.checksumStatus === "unavailable" && !confirmUnverified)}
                  onClick={() => void runInstall()}
                >
                  {installing ? <Loader2 size={12} className="spin" aria-hidden /> : <Check size={12} aria-hidden />} {tl("Pasang .vsix")}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}

