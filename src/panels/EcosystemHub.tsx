// Sub-komponen Unified Ecosystem Hub: Registry Manager, .vsix Direct Installer,
// Skills & Commands (agentskills.io), dan Agent Plugins (marketplace.json / plugin.json).

import {
  AlertTriangle,
  BookOpen,
  Boxes,
  Check,
  Code2,
  Eye,
  FileArchive,
  FileCode2,
  FolderOpen,
  Globe,
  Loader2,
  PackagePlus,
  Plus,
  RefreshCw,
  Server,
  ShieldAlert,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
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
import { api, errMsg, isNative, pickFile } from "../lib/ipc";
import { toast, useStore } from "../state/store";
import {
  agentPluginInstall,
  agentPluginPreview,
  agentPluginRemove,
  agentPluginsList,
  agentSkillRead,
  agentSkillsListDetailed,
  normalizeSkillRefName,
  normalizeSkillScriptName,
  type AgentPluginCatalogEntry,
  type AgentPluginPreviewItem,
  type AgentSkillEntry,
  type InstalledAgentPlugin,
} from "../claude/agentIpc";
import { AgentExtensions } from "./AgentExtensions";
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

  return (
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
    </div>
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
      const res = await installFromVsix(source, {
        confirmUnverified: preview.checksumStatus === "unavailable" ? confirmUnverified : undefined,
        expectedSha256: expectedSha.trim() ? expectedSha.trim().toLowerCase() : undefined,
        installDependencies: installDeps && !offlineMode && (graph?.missing.length ?? 0) > 0,
      });
      if (res) onClose();
    } finally {
      setInstalling(false);
    }
  };

  return (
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
            <button type="button" className={`chip ${mode === "file" ? "is-on" : ""}`} onClick={() => { setMode("file"); setPreview(null); }}>
              <FolderOpen size={12} aria-hidden /> {tl("Berkas Lokal (.vsix)")}
            </button>
            <button type="button" className={`chip ${mode === "url" ? "is-on" : ""}`} onClick={() => { setMode("url"); setPreview(null); }}>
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
                  onChange={(e) => setFilePath(e.target.value)}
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
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://github.com/owner/repo/releases/download/v1.0.0/ext.vsix"
                  aria-label={tl("URL berkas .vsix")}
                />
              </label>
              <label className="ag-field">
                <span>{tl("SHA-256 yang diharapkan (opsional)")}</span>
                <input
                  className="input mono"
                  value={expectedSha}
                  onChange={(e) => setExpectedSha(e.target.value)}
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
    </div>
  );
}

// ---------------- 3. Skills & Commands Tab (agentskills.io) ----------------

export function EcosystemSkillsTab() {
  const root = useStore((s) => s.root);
  const offlineMode = useStore((s) => s.settings.extOfflineMode === true);
  const [items, setItems] = useState<AgentSkillEntry[]>([]);
  const [projectTrusted, setProjectTrusted] = useState(false);
  const [loading, setLoading] = useState(true);
  const [previewSkill, setPreviewSkill] = useState<{ entry: AgentSkillEntry; content: string; references: string[]; scripts: string[] } | null>(null);
  const [packSource, setPackSource] = useState("");
  const [packPreview, setPackPreview] = useState<{ files: { rel: string; sha256: string; bytes?: number }[]; warnings: string[] } | null>(null);
  const [packBusy, setPackBusy] = useState(false);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const res = await agentSkillsListDetailed(root);
      setItems(res.items);
      setProjectTrusted(res.projectTrusted);
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setLoading(false);
    }
  }, [root]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const openSkillPreview = async (entry: AgentSkillEntry) => {
    try {
      const full = await agentSkillRead(entry.id, { root }).catch(() => null);
      const references = (full?.references ?? entry.references ?? []).map(normalizeSkillRefName).filter(Boolean);
      const scripts = (full?.scripts ?? entry.scripts ?? []).map(normalizeSkillScriptName).filter(Boolean);
      setPreviewSkill({
        entry,
        content: full?.content ?? entry.body,
        references,
        scripts,
      });
    } catch (e) {
      toast(errMsg(e), "error");
    }
  };

  const removeSkill = async (entry: AgentSkillEntry) => {
    try {
      await api.agentSkillDelete(root, entry.id);
      if (previewSkill?.entry.id === entry.id) setPreviewSkill(null);
      await reload();
      toast(tl("Skill {name} dihapus.", { name: entry.name }), "info");
    } catch (e) {
      toast(errMsg(e), "error");
    }
  };

  const runPackPreview = async () => {
    if (!packSource.trim()) return;
    if (offlineMode && !packSource.trim().startsWith("/") && !packSource.trim().startsWith(".")) {
      toast(tl("Mode offline aktif. Gunakan path folder lokal untuk Skill Pack."), "info");
      return;
    }
    setPackBusy(true);
    try {
      const res = await api.skillPackPreview(packSource.trim());
      setPackPreview(res);
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setPackBusy(false);
    }
  };

  const runPackInstall = async (scope: "global" | "project") => {
    if (!packSource.trim()) return;
    setPackBusy(true);
    try {
      const r = await api.skillPackInstall(packSource.trim(), { scope, root });
      setPackPreview(null);
      setPackSource("");
      await reload();
      toast(tl("{n} skill berhasil dipasang.", { n: r.installed }), "success");
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setPackBusy(false);
    }
  };

  return (
    <div className="hub-pane">
      <div className="hub-pane-head">
        <span className="hint small">
          {tl("Standar agentskills.io — dokumen SKILL.md & references/ dimuat on-demand; skrip di scripts/ selalu butuh persetujuan eksplisit.")}
        </span>
        <IconButton label={tl("Muat ulang")} onClick={() => void reload()}>
          <RefreshCw size={12} />
        </IconButton>
      </div>

      <div className="ag-card">
        <strong className="ag-card-title">
          <PackagePlus size={12} aria-hidden /> {tl("Pasang Skill Pack")}
        </strong>
        <input
          className="input"
          aria-label={tl("Sumber Skill Pack (owner/repo atau folder lokal)")}
          placeholder={tl("owner/repo atau /path/to/pack")}
          value={packSource}
          onChange={(e) => setPackSource(e.target.value)}
        />
        <div className="ag-form-actions">
          <button type="button" className="btn btn-xs" disabled={packBusy || !packSource.trim()} onClick={() => void runPackPreview()}>
            {tl("Pratinjau")}
          </button>
          <button type="button" className="btn btn-xs btn-primary" disabled={packBusy || !packSource.trim()} onClick={() => void runPackInstall("global")}>
            {tl("Pasang Global")}
          </button>
          {root && (
            <button type="button" className="btn btn-xs" disabled={packBusy || !packSource.trim() || !projectTrusted} onClick={() => void runPackInstall("project")}>
              {tl("Pasang Proyek")}
            </button>
          )}
        </div>
        {packPreview && (
          <div className="ag-pack-preview">
            <div className="hint small">
              {packPreview.files.map((f) => `${f.rel} (${f.sha256.slice(0, 8)}…)`).join(", ") || tl("(tidak ada berkas)")}
            </div>
            {packPreview.warnings.length > 0 && (
              <div className="security-banner">
                <AlertTriangle size={12} aria-hidden />
                <span>{packPreview.warnings.join(" · ")}</span>
              </div>
            )}
          </div>
        )}
      </div>

      {previewSkill && (
        <div className="ag-card hub-skill-preview" role="region" aria-label={tl("Pratinjau SKILL.md")}>
          <div className="ag-card-head">
            <BookOpen size={13} aria-hidden />
            <strong className="ag-card-title">/{previewSkill.entry.name}</strong>
            <span className="ag-badge">{previewSkill.entry.scope}</span>
            <span className="spacer" />
            <IconButton label={tl("Tutup")} onClick={() => setPreviewSkill(null)}>
              <X size={12} />
            </IconButton>
          </div>
          {previewSkill.references.length > 0 && (
            <div className="hint small">
              <strong>references/:</strong> {previewSkill.references.join(", ")}
            </div>
          )}
          {previewSkill.scripts.length > 0 && (
            <div className="ag-banner-warn">
              <ShieldAlert size={12} aria-hidden />
              <span>
                {tl("scripts/ (butuh persetujuan per eksekusi): {list}", { list: previewSkill.scripts.join(", ") })}
              </span>
            </div>
          )}
          <pre className="ag-playground-res selectable">{previewSkill.content || tl("(kosong)")}</pre>
        </div>
      )}

      {loading ? (
        <div className="pad">
          <Spinner />
        </div>
      ) : items.length === 0 ? (
        <p className="hint pad-x">{tl("Belum ada custom skill atau command terpasang.")}</p>
      ) : (
        <ul className="ag-card-list">
          {items.map((sk) => {
            const hasScripts = Boolean(sk.hasScripts || (sk.scripts && sk.scripts.length > 0));
            const refCount = sk.references?.length ?? 0;
            const isPluginManaged = sk.id.includes(":plugin:") || sk.source === "plugin";
            return (
              <li key={sk.id} className="ag-card">
                <div className="ag-card-head">
                  <Sparkles size={12} aria-hidden />
                  <strong className="ag-card-title">/{sk.name}</strong>
                  <span className="ag-badge">{sk.scope}</span>
                  <span className="ag-badge">{sk.kind}</span>
                  {isPluginManaged && (
                    <span className="ag-badge" title={tl("Dikelola oleh Agent Plugin — hapus atau kelola melalui tab Plugins.")}>
                      Plugin
                    </span>
                  )}
                  <span className="spacer" />
                  <button type="button" className="btn btn-xs" onClick={() => void openSkillPreview(sk)}>
                    <Eye size={11} aria-hidden /> {tl("Pratinjau")}
                  </button>
                  {!isPluginManaged && (
                    <IconButton label={tl("Hapus {name}", { name: sk.name })} onClick={() => void removeSkill(sk)}>
                      <Trash2 size={11} />
                    </IconButton>
                  )}
                </div>
                {sk.description && <div className="hint small">{sk.description}</div>}
                <div className="ext-contrib">
                  {refCount > 0 && (
                    <span className="todo-tag">
                      <FileCode2 size={10} aria-hidden /> references/ ({refCount})
                    </span>
                  )}
                  {hasScripts && (
                    <span className="security-badge is-warn" title={tl("Skrip tidak pernah dijalankan otomatis; memerlukan persetujuan eksplisit.")}>
                      <Code2 size={10} aria-hidden /> {tl("scripts/ (butuh persetujuan)")}
                    </span>
                  )}
                  {sk.license && <span className="todo-tag">{sk.license}</span>}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

// ---------------- 4. Agent Plugins & AI Tab (marketplace.json / plugin.json) ----------------

export function EcosystemPluginsTab() {
  const root = useStore((s) => s.root);
  const offlineMode = useStore((s) => s.settings.extOfflineMode === true);
  const [installed, setInstalled] = useState<InstalledAgentPlugin[]>([]);
  const [loading, setLoading] = useState(true);
  const [source, setSource] = useState("");
  const [previewing, setPreviewing] = useState(false);
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [previews, setPreviews] = useState<AgentPluginPreviewItem[] | null>(null);
  const [catalogPlugins, setCatalogPlugins] = useState<AgentPluginCatalogEntry[]>([]);
  const [selectedCatalogId, setSelectedCatalogId] = useState("");
  const [previewWarnings, setPreviewWarnings] = useState<string[]>([]);
  const [selectedComponents, setSelectedComponents] = useState<
    Record<string, { skills: boolean; commands: boolean; mcpServers: boolean; hooks: boolean }>
  >({});

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const res = await agentPluginsList(root);
      setInstalled(res.items);
    } catch {
      setInstalled([]);
    } finally {
      setLoading(false);
    }
  }, [root]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const runPreview = async (pluginId?: string) => {
    const src = source.trim();
    if (!src) return;
    if (offlineMode && !src.startsWith("/") && !src.startsWith(".")) {
      toast(tl("Mode offline aktif. Gunakan path folder lokal untuk memasang plugin."), "info");
      return;
    }
    setPreviewing(true);
    try {
      const res = await agentPluginPreview(src, pluginId);
      setPreviews(res.plugins);
      setPreviewWarnings(res.warnings);
      if (res.catalogPlugins && res.catalogPlugins.length > 0) {
        setCatalogPlugins(res.catalogPlugins);
        setSelectedCatalogId(pluginId || res.plugins[0]?.id || res.catalogPlugins[0].id);
      } else if (!pluginId) {
        setCatalogPlugins([]);
        setSelectedCatalogId("");
      }
      const nextSel: Record<string, { skills: boolean; commands: boolean; mcpServers: boolean; hooks: boolean }> = {};
      for (const p of res.plugins) {
        nextSel[p.id] = {
          skills: p.skills.length > 0,
          commands: p.commands.length > 0,
          mcpServers: p.mcpServers.length > 0,
          hooks: false,
        };
      }
      setSelectedComponents(nextSel);
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setPreviewing(false);
    }
  };

  const installPlugin = async (p: AgentPluginPreviewItem, scope: "global" | "project") => {
    const comps = selectedComponents[p.id] ?? { skills: true, commands: true, mcpServers: true, hooks: false };
    setInstallingId(`${p.id}:${scope}`);
    try {
      await agentPluginInstall(source.trim(), {
        scope,
        root,
        pluginId: p.id,
        components: comps,
      });
      toast(tl("Plugin {name} berhasil dipasang.", { name: p.name }), "success");
      setPreviews(null);
      setCatalogPlugins([]);
      setSelectedCatalogId("");
      setSource("");
      await reload();
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setInstallingId(null);
    }
  };

  const removePlugin = async (p: InstalledAgentPlugin) => {
    try {
      await agentPluginRemove(p.id, { scope: p.scope, root });
      await reload();
      toast(tl("Plugin {name} dihapus.", { name: p.name }), "info");
    } catch (e) {
      toast(errMsg(e), "error");
    }
  };

  return (
    <div className="hub-pane">
      <div className="ag-card">
        <div className="ag-card-head">
          <Boxes size={13} aria-hidden />
          <strong className="ag-card-title">{tl("Pasang Agent Plugin (marketplace.json / plugin.json)")}</strong>
        </div>
        <p className="hint small">
          {tl("Masukkan repositori GitHub (owner/repo), URL HTTPS marketplace.json, atau folder lokal untuk mempratinjau komponen Skills, Commands, MCP, dan Hooks.")}
        </p>
        <input
          className="input mono"
          value={source}
          onChange={(e) => setSource(e.target.value)}
          placeholder="owner/repo, https://…/marketplace.json, /path/to/plugin"
          aria-label={tl("Sumber Agent Plugin")}
        />
        <div className="ag-form-actions">
          <button type="button" className="btn btn-xs btn-primary" disabled={previewing || !source.trim()} onClick={() => void runPreview()}>
            {previewing ? <Loader2 size={11} className="spin" aria-hidden /> : <Eye size={11} aria-hidden />} {tl("Pratinjau Plugin")}
          </button>
        </div>
      </div>

      {previewWarnings.length > 0 && (
        <div className="security-banner">
          <AlertTriangle size={12} aria-hidden />
          <span>{previewWarnings.join(" · ")}</span>
        </div>
      )}

      {catalogPlugins.length > 1 && (
        <div className="ag-card">
          <label className="ag-field">
            <span>{tl("Pilih plugin dari katalog ({n})", { n: catalogPlugins.length })}</span>
            <select
              className="input select"
              value={selectedCatalogId}
              disabled={previewing}
              onChange={(e) => {
                const nextId = e.target.value;
                setSelectedCatalogId(nextId);
                void runPreview(nextId);
              }}
              aria-label={tl("Pilih plugin dari katalog")}
            >
              {catalogPlugins.map((cp) => (
                <option key={cp.id} value={cp.id}>
                  {cp.name}
                  {cp.version ? ` (v${cp.version})` : ""}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}

      {previews && previews.length > 0 && (
        <div className="hub-plugin-previews">
          {previews.map((p) => {
            const sel = selectedComponents[p.id] ?? { skills: true, commands: true, mcpServers: true, hooks: false };
            const toggle = (k: keyof typeof sel) =>
              setSelectedComponents((cur) => ({ ...cur, [p.id]: { ...sel, [k]: !sel[k] } }));
            return (
              <div key={p.id} className="ag-card">
                <div className="ag-card-head">
                  <strong className="ag-card-title">{p.name}</strong>
                  {p.version && <span className="ag-badge">v{p.version}</span>}
                </div>
                {p.description && <div className="hint small">{p.description}</div>}
                <div className="hub-comp-checks">
                  {p.skills.length > 0 && (
                    <label className="ag-check">
                      <input type="checkbox" checked={sel.skills} onChange={() => toggle("skills")} />
                      <span>
                        Skills ({p.skills.length}): {p.skills.map((s) => s.name).join(", ")}
                      </span>
                    </label>
                  )}
                  {p.commands.length > 0 && (
                    <label className="ag-check">
                      <input type="checkbox" checked={sel.commands} onChange={() => toggle("commands")} />
                      <span>
                        Commands ({p.commands.length}): {p.commands.map((c) => c.name).join(", ")}
                      </span>
                    </label>
                  )}
                  {p.mcpServers.length > 0 && (
                    <label className="ag-check">
                      <input type="checkbox" checked={sel.mcpServers} onChange={() => toggle("mcpServers")} />
                      <span>
                        <Server size={11} aria-hidden /> MCP ({p.mcpServers.length}): {p.mcpServers.map((m) => m.name).join(", ")}
                      </span>
                    </label>
                  )}
                  {p.hooks.length > 0 && (
                    <label className="ag-check">
                      <input type="checkbox" checked={sel.hooks} onChange={() => toggle("hooks")} />
                      <span>
                        {tl("Hooks non-eksekusi ({n}): metadata deklaratif saja", { n: p.hooks.length })}
                      </span>
                    </label>
                  )}
                </div>
                {p.warnings.length > 0 && (
                  <div className="ag-banner-warn">
                    <AlertTriangle size={12} aria-hidden />
                    <span>{p.warnings.join(" · ")}</span>
                  </div>
                )}
                <div className="ag-form-actions">
                  <button
                    type="button"
                    className="btn btn-xs btn-primary"
                    disabled={installingId !== null}
                    onClick={() => void installPlugin(p, "global")}
                  >
                    {installingId === `${p.id}:global` ? <Loader2 size={11} className="spin" aria-hidden /> : tl("Pasang Global")}
                  </button>
                  {root && (
                    <button
                      type="button"
                      className="btn btn-xs"
                      disabled={installingId !== null}
                      onClick={() => void installPlugin(p, "project")}
                    >
                      {installingId === `${p.id}:project` ? <Loader2 size={11} className="spin" aria-hidden /> : tl("Pasang Proyek")}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <section>
        <div className="git-section-head">
          <span>{tl("Plugin Terpasang")}</span>
          <IconButton label={tl("Muat ulang")} onClick={() => void reload()}>
            <RefreshCw size={11} />
          </IconButton>
        </div>
        {loading ? (
          <div className="pad">
            <Spinner />
          </div>
        ) : installed.length === 0 ? (
          <p className="hint pad-x">{tl("Belum ada Agent Plugin terpasang.")}</p>
        ) : (
          <ul className="ag-card-list">
            {installed.map((p) => (
              <li key={`${p.scope}:${p.id}`} className="ag-card">
                <div className="ag-card-head">
                  <Boxes size={12} aria-hidden />
                  <strong className="ag-card-title">{p.name}</strong>
                  {p.version && <span className="ag-badge">v{p.version}</span>}
                  <span className="ag-badge">{p.scope}</span>
                  <span className="spacer" />
                  <IconButton label={tl("Hapus {name}", { name: p.name })} onClick={() => void removePlugin(p)}>
                    <Trash2 size={11} />
                  </IconButton>
                </div>
                {p.description && <div className="hint small">{p.description}</div>}
                {(() => {
                  const mcpCount = p.mcpServerIds?.length ?? p.mcpServers?.length ?? 0;
                  const hooksCount = typeof p.hookCount === "number" ? p.hookCount : (p.hooks?.length ?? 0);
                  return (
                    <div className="ext-contrib">
                      {(p.skills?.length ?? 0) > 0 && <span className="todo-tag">{p.skills!.length} skills</span>}
                      {(p.commands?.length ?? 0) > 0 && <span className="todo-tag">{p.commands!.length} commands</span>}
                      {mcpCount > 0 && <span className="todo-tag">{mcpCount} MCP</span>}
                      {hooksCount > 0 && <span className="todo-tag">{tl("{n} hooks (non-eksekusi)", { n: hooksCount })}</span>}
                    </div>
                  );
                })()}
              </li>
            ))}
          </ul>
        )}
      </section>

      <AgentExtensions />
    </div>
  );
}
