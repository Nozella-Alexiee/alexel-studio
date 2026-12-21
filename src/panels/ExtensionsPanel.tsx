import {
  ArrowUpCircle,
  BadgeCheck,
  Boxes,
  Download,
  FileArchive,
  Globe,
  Palette,
  Puzzle,
  RefreshCw,
  Search,
  Server,
  Shapes,
  Sparkles,
  Star,
  Trash2,
  Wifi,
  WifiOff,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import * as A from "../app/actions";
import { Empty, IconButton, Segmented, Spinner } from "../components/ui";
import { installExtension, listRegistries, removeExtension, revokeTrust, setExtensionEnabled, trustExtension } from "../extensions/install";
import { useExtHost } from "../exthost/state";
import { recommend } from "../extensions/recommend";
import { projectFiles } from "../lib/projectFiles";
import { api, errMsg, isNative } from "../lib/ipc";
import {
  CHIPS,
  checkUpdates,
  lookupExtensions,
  searchExtensions,
  type Chip,
  type ExtRegistryConfig,
  type Result,
  type SortBy,
  type Update,
} from "../extensions/market";
import { cmpVersion, useExtensions, type InstalledExt } from "../extensions/registry";
import { afterFirstPaint } from "../lib/idle";
import { setState, toast, useStore, type EcosystemTabId } from "../state/store";
import { McpManager } from "../claude/McpManager";
import { CompatBadge, useCompat } from "./CompatBadge";
import { EcosystemPluginsTab, EcosystemSkillsTab, ManageExtRegistriesModal, VsixInstallerModal } from "./EcosystemHub";
import { lang, tl } from "../i18n";

function formatDownloads(n: number): string {
  const isEn = lang === "en";
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} ${isEn ? "M" : "jt"}`;
  if (n >= 1e3) return `${Math.round(n / 1e3)} ${isEn ? "K" : "rb"}`;
  return String(n);
}

const chipLabel = (id: string) =>
  ({ all: tl("Semua"), themes: tl("Tema"), icons: tl("Ikon"), langs: tl("Bahasa"), snippets: "Snippet", formatters: "Formatter", linters: "Linter", keymaps: "Keymap" })[id] ?? id;

const SORTS: { id: SortBy | "auto"; label: () => string }[] = [
  { id: "auto", label: () => tl("Urutan otomatis") },
  { id: "relevance", label: () => tl("Paling relevan") },
  { id: "downloadCount", label: () => tl("Terbanyak diunduh") },
  { id: "averageRating", label: () => tl("Rating tertinggi") },
  { id: "timestamp", label: () => tl("Terbaru") },
];

/** Bagian di beranda "Rekomendasi": 5 teratas tiap kelompok, dengan tombol Lihat semua. */
const HOME: { chip: string; title: () => string }[] = [
  { chip: "themes", title: () => tl("Tema populer") },
  { chip: "icons", title: () => tl("Tema ikon populer") },
  { chip: "langs", title: () => tl("Bahasa & grammar") },
  { chip: "snippets", title: () => tl("Snippet populer") },
];
const homeCache = new Map<string, Result[]>();

function openExtWithRegistry(namespace: string, name: string, displayName?: string, registryId?: string | null) {
  const nameWithReg = registryId ? `${name}@${registryId}` : name;
  A.openExtension(namespace, nameWithReg, displayName);
}

function ResultItem({ r, installed, onInstall, busy }: { r: Result; installed: boolean; onInstall: (r: Result) => void; busy: string | null }) {
  const compat = useCompat(r);
  const unsupported = compat?.level === "none";
  const compatPending = isNative && compat === undefined;
  return (
    <div className="ext-item">
      {r.icon ? <img className="ext-icon" src={r.icon} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <div className="ext-icon ph"><Puzzle size={16} /></div>}
      <div className="ext-main">
        <div className="ext-name">
          <button className="ext-link ext-id" title={tl("Buka detail {name}", { name: r.displayName })} onClick={() => openExtWithRegistry(r.namespace, r.name, r.displayName, r.registryId)}>
            {r.displayName}
          </button>
          {r.verified && <BadgeCheck size={12} className="tone-success-fg ext-badge" aria-label={tl("Penerbit terverifikasi")} />}
        </div>
        <div className="ext-meta" title={r.id}>
          <span className="ext-id">{r.namespace}</span>
          <span>
            · <Download size={10} aria-hidden /> {formatDownloads(r.downloads)}
          </span>
          {r.rating != null && r.reviews > 0 && (
            <span>
              · <Star size={10} aria-hidden /> {r.rating.toFixed(1)}
            </span>
          )}
          {r.registryName && <span className="ag-badge">{r.registryName}</span>}
        </div>
        <div className="ext-desc">{r.description}</div>
        <div className="ext-actions">
          {installed ? (
            <span className="hint">{tl("Terpasang")}</span>
          ) : (
            <button className="btn btn-sm btn-primary" onClick={() => onInstall(r)} disabled={!!busy || unsupported || compatPending} aria-label={tl("Pasang {name}", { name: r.displayName })}>
              {busy === r.id ? <Spinner size={11} /> : tl("Pasang")}
            </button>
          )}
          <CompatBadge compat={compat} />
        </div>
        {unsupported && compat?.alt && <div className="hint ext-alt">{tl(compat.alt)}</div>}
      </div>
    </div>
  );
}

function InstalledItem({ ext, update }: { ext: InstalledExt; update?: Update }) {
  const active = useStore((s) => s.settings.extTheme);
  const activeIcons = useStore((s) => s.settings.iconTheme);
  const disabled = useStore((s) => s.settings.disabledExts.includes(ext.id));
  const trusted = useStore((s) => s.settings.trustedExts.includes(ext.id));
  const activated = useExtHost((s) => s.activated[ext.id]);
  const failed = useExtHost((s) => s.failed[ext.id]);
  const [busy, setBusy] = useState(false);
  const canUpdate = update && ext.namespace && ext.name && ext.sourceKind !== "vsix-file" && ext.sourceKind !== "vsix-url";
  return (
    <div className={`ext-item ext-installed ${disabled ? "is-disabled" : ""}`}>
      <div className="ext-head">
        {ext.icon ? <img className="ext-icon" src={`alexelext://icons/${encodeURIComponent(ext.id)}/${ext.icon}`} alt="" /> : <div className="ext-icon ph"><Puzzle size={16} /></div>}
        <div className="ext-main">
          <div className="ext-name">
            <button
              className="ext-link ext-id"
              title={ext.displayName}
              disabled={!ext.namespace || !ext.name}
              onClick={() => ext.namespace && ext.name && openExtWithRegistry(ext.namespace, ext.name, ext.displayName, ext.registryId)}
            >
              {ext.displayName}
            </button>
          </div>
          <div className="ext-meta" title={ext.id}>
            <span className="ext-id">{ext.id}</span>
            <span>· v{ext.version}</span>
            {ext.sourceKind === "vsix-file" && <span className="ag-badge">.vsix</span>}
            {ext.sourceKind === "vsix-url" && <span className="ag-badge">.vsix URL</span>}
          </div>
          <div className="ext-contrib">
            {ext.themes.length > 0 && <span className="todo-tag">{ext.themes.length} {tl("tema")}</span>}
            {ext.iconThemes.length > 0 && <span className="todo-tag">{ext.iconThemes.length} {tl("tema ikon")}</span>}
            {ext.snippets.length > 0 && <span className="todo-tag">{ext.snippets.length} snippet</span>}
            {ext.grammars.length > 0 && <span className="todo-tag">{ext.grammars.length} grammar</span>}
            {ext.languages.some((l) => l.configuration) && <span className="todo-tag">{tl("konfigurasi bahasa")}</span>}
            {ext.id.startsWith("vscode.") && <span className="todo-tag" title={tl("Grammar bawaan, dipasang otomatis karena dipakai ekstensi lain")}>{tl("pendukung")}</span>}
            {disabled && <span className="todo-tag">{tl("nonaktif")}</span>}
          </div>
          {ext.hasCode && !disabled && (
            <div className={`ext-code-row ${failed ? "is-failed" : ""}`}>
              {trusted ? (activated !== undefined ? tl("Kode aktif ({ms} ms)", { ms: activated }) : failed ? tl("Gagal aktif: {error}", { error: failed }) : tl("Kode dipercaya")) : tl("Kode belum diizinkan")}
              <button className="ext-link" onClick={() => (trusted ? revokeTrust(ext.id) : void trustExtension(ext))}>
                {trusted ? tl("Cabut") : tl("Percayai")}
              </button>
            </div>
          )}
        </div>
        <IconButton label={disabled ? tl("Aktifkan ekstensi") : tl("Nonaktifkan ekstensi")} onClick={() => setExtensionEnabled(ext.id, disabled)}>
          <span className={`switch switch-sm ${disabled ? "" : "is-on"}`} aria-hidden />
        </IconButton>
        <IconButton label={tl("Hapus ekstensi")} onClick={() => void removeExtension(ext)}>
          <Trash2 size={13} />
        </IconButton>
      </div>
      {canUpdate && (
        <button
          className="btn btn-sm btn-primary ext-update"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            await installExtension(ext.namespace!, ext.name!, { quiet: true, registryId: ext.registryId ?? update?.registryId });
            setBusy(false);
          }}
        >
          {busy ? <Spinner size={11} /> : <ArrowUpCircle size={12} aria-hidden />} {tl("Perbarui ke {v}", { v: update!.latest })}
        </button>
      )}
      {!disabled &&
        ext.themes.map((t) => {
          const on = active?.ext === ext.id && active.path === t.path;
          return (
            <button
              key={t.path}
              className={`ext-theme ${on ? "is-on" : ""}`}
              title={on ? tl("Klik untuk melepas tema ini") : tl("Pakai tema {name}", { name: t.label })}
              aria-pressed={on}
              onClick={() => A.updateSettings({ extTheme: on ? null : { ext: ext.id, path: t.path, label: t.label, uiTheme: t.uiTheme } })}
            >
              <Palette size={12} aria-hidden />
              <span className="ext-theme-label">{t.label}</span>
              <span className="right">{on ? tl("Aktif") : tl("Pakai")}</span>
            </button>
          );
        })}
      {!disabled &&
        ext.iconThemes.map((t) => {
          const on = activeIcons?.ext === ext.id && activeIcons.path === t.path;
          return (
            <button
              key={t.path}
              className={`ext-theme ${on ? "is-on" : ""}`}
              title={on ? tl("Klik untuk melepas tema ikon ini") : tl("Pakai tema ikon {name}", { name: t.label })}
              aria-pressed={on}
              onClick={() => A.updateSettings({ iconTheme: on ? null : { ext: ext.id, path: t.path, label: t.label } })}
            >
              <Shapes size={12} aria-hidden />
              <span className="ext-theme-label">{t.label}</span>
              <span className="right">{on ? tl("Aktif") : tl("Pakai ikon")}</span>
            </button>
          );
        })}
    </div>
  );
}

/** Beranda: kelompok terkurasi (teratas menurut unduhan) — nol fetch saat mode offline. */
function Home({
  install,
  busy,
  installedIds,
  go,
  registryId,
  offlineMode,
}: {
  install: (r: Result) => void;
  busy: string | null;
  installedIds: Set<string>;
  go: (chip: string) => void;
  registryId: string;
  offlineMode: boolean;
}) {
  const [data, setData] = useState<Record<string, Result[]>>(() => {
    const out: Record<string, Result[]> = {};
    for (const h of HOME) {
      const cached = homeCache.get(`${registryId}:${h.chip}`);
      if (cached) out[h.chip] = cached;
    }
    return out;
  });
  const root = useStore((s) => s.root);
  const [rec, setRec] = useState<{ r: Result; why: string }[] | null>(null);

  useEffect(() => {
    if (offlineMode || !root) {
      setRec([]);
      return;
    }
    let alive = true;
    void (async () => {
      const files = (await projectFiles(root).catch(() => [] as string[])) ?? [];
      let deps: string[] = [];
      try {
        const pkg = JSON.parse((await api.readText(`${root}/package.json`)).content);
        deps = [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})];
      } catch {
        /* bukan project Node */
      }
      const picks = recommend(files, deps, new Set(useExtensions.getState().list.map((e) => e.id)), 6);
      if (!picks.length) {
        if (alive) setRec([]);
        return;
      }
      const found = await lookupExtensions(picks.map((p) => p.id), registryId).catch(() => [] as Result[]);
      if (alive) setRec(found.map((r) => ({ r, why: picks.find((p) => p.id.toLowerCase() === r.id.toLowerCase())?.why ?? "" })));
    })();
    return () => {
      alive = false;
    };
  }, [root, registryId, offlineMode]);

  useEffect(() => {
    if (offlineMode) return;
    let alive = true;
    for (const h of HOME) {
      const key = `${registryId}:${h.chip}`;
      const cached = homeCache.get(key);
      if (cached) {
        setData((d) => ({ ...d, [h.chip]: cached }));
        continue;
      }
      const c = CHIPS.find((x) => x.id === h.chip)!;
      searchExtensions({ query: c.query ?? "", category: c.category, sortBy: c.sort, size: 5, registryId })
        .then((p) => {
          homeCache.set(key, p.items);
          if (alive) setData((d) => ({ ...d, [h.chip]: p.items }));
        })
        .catch(() => {});
    }
    return () => {
      alive = false;
    };
  }, [registryId, offlineMode]);

  if (offlineMode) {
    return (
      <div className="pad">
        <div className="ag-banner-warn">
          <WifiOff size={14} aria-hidden />
          <span>{tl("Mode offline aktif — tidak ada permintaan jaringan otomatis. Gunakan tombol Pasang .vsix untuk memasang ekstensi lokal.")}</span>
        </div>
      </div>
    );
  }

  return (
    <>
      {rec && rec.length > 0 && (
        <section>
          <div className="git-section-head">
            <span>{tl("Direkomendasikan untuk project ini")}</span>
          </div>
          {rec.filter((x) => !installedIds.has(x.r.id.toLowerCase())).map(({ r, why }) => (
            <div key={r.id}>
              {why && <div className="hint pad-x ext-why">{tl("Karena project memakai {x}", { x: why })}</div>}
              <ResultItem r={r} installed={false} onInstall={install} busy={busy} />
            </div>
          ))}
        </section>
      )}
      {HOME.map((h) => (
        <section key={h.chip}>
          <div className="git-section-head">
            <span>{h.title()}</span>
            <button className="ext-link ext-more" onClick={() => go(h.chip)}>
              {tl("Lihat semua")}
            </button>
          </div>
          {!data[h.chip] ? (
            <div className="pad">
              <Spinner />
            </div>
          ) : (
            data[h.chip].map((r) => <ResultItem key={r.id} r={r} installed={installedIds.has(r.id.toLowerCase())} onInstall={install} busy={busy} />)
          )}
        </section>
      ))}
    </>
  );
}

let lastUpdates: Update[] = [];

const HUB_TABS: { id: EcosystemTabId; label: () => string; icon: React.ReactNode }[] = [
  { id: "extensions", label: () => tl("Ekstensi"), icon: <Puzzle size={12} aria-hidden /> },
  { id: "mcp", label: () => "MCP", icon: <Server size={12} aria-hidden /> },
  { id: "skills", label: () => "Skills", icon: <Sparkles size={12} aria-hidden /> },
  { id: "plugins", label: () => "Plugins", icon: <Boxes size={12} aria-hidden /> },
];

export default function ExtensionsPanel() {
  const hubTab = useStore((s) => s.ecosystemTab);
  const hubAction = useStore((s) => s.ecosystemAction);
  const offlineMode = useStore((s) => s.settings.extOfflineMode === true);
  const autoCheckUpdates = useStore((s) => s.settings.extAutoCheckUpdates === true);
  const installed = useExtensions((s) => s.list);
  const loaded = useExtensions((s) => s.loaded);

  const [view, setView] = useState<"browse" | "installed">("browse");
  const [mcpInitialTab, setMcpInitialTab] = useState<"installed" | "registry" | "offline">("installed");
  const [registries, setRegistries] = useState<ExtRegistryConfig[]>([]);
  const [registryId, setRegistryId] = useState<string>("all");
  const [manageRegsOpen, setManageRegsOpen] = useState(false);
  const [vsixOpen, setVsixOpen] = useState(false);

  const [q, setQ] = useState("");
  const [chipId, setChipId] = useState("all");
  const [sort, setSort] = useState<SortBy | "auto">("auto");
  const [res, setRes] = useState<Result[] | null>(null);
  const [total, setTotal] = useState(0);
  const [busy, setBusy] = useState(false);
  const [more, setMore] = useState(false);
  const [installing, setInstalling] = useState<string | null>(null);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [updatingAll, setUpdatingAll] = useState(false);
  const [updates, setUpdates] = useState<Update[]>(lastUpdates);
  const seq = useRef(0);
  const rawOffset = useRef(0);

  // Tangani aksi sekali jalan dari Command Palette / shortcut
  useEffect(() => {
    if (!hubAction) return;
    if (hubAction === "install-vsix") {
      setState({ ecosystemTab: "extensions", ecosystemAction: null });
      setVsixOpen(true);
    } else if (hubAction === "manage-registries") {
      setState({ ecosystemTab: "extensions", ecosystemAction: null });
      setManageRegsOpen(true);
    } else if (hubAction === "mcp-live-registry") {
      setMcpInitialTab("registry");
      setState({ ecosystemTab: "mcp", ecosystemAction: null });
    }
  }, [hubAction]);

  // Baca konfigurasi registry lokal (nol permintaan jaringan)
  useEffect(() => {
    let alive = true;
    void listRegistries()
      .then((list) => {
        if (alive && Array.isArray(list)) setRegistries(list);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const chip: Chip = CHIPS.find((c) => c.id === chipId) ?? CHIPS[0];
  const home = view === "browse" && chipId === "all" && !q.trim();
  const sortBy: SortBy = sort === "auto" ? (q.trim() ? "relevance" : chip.sort) : sort;
  const query = [chip.query, q.trim()].filter(Boolean).join(" ");

  useEffect(() => {
    if (hubTab !== "extensions" || home || view !== "browse" || offlineMode) return;
    const id = ++seq.current;
    setMore(false);
    rawOffset.current = 0;
    const t = setTimeout(async () => {
      setBusy(true);
      try {
        const p = await searchExtensions({ query, category: chip.category, sortBy, registryId });
        if (id !== seq.current) return;
        rawOffset.current = p.items.length;
        setRes(p.items);
        setTotal(p.total);
      } catch (e) {
        if (id === seq.current) {
          setRes([]);
          setTotal(0);
          toast(tl("Gagal menghubungi Open VSX: {error}", { error: errMsg(e) }), "error");
        }
      } finally {
        if (id === seq.current) setBusy(false);
      }
    }, 350);
    return () => clearTimeout(t);
  }, [hubTab, query, chip.category, sortBy, home, view, registryId, offlineMode]);

  const runCheckUpdates = useCallback(
    async (silent = false) => {
      if (offlineMode) {
        if (!silent) toast(tl("Mode offline aktif — pemeriksaan pembaruan dinonaktifkan."), "info");
        return;
      }
      setCheckingUpdates(true);
      try {
        const u = await checkUpdates();
        lastUpdates = u;
        setUpdates(u);
        if (!silent) {
          toast(
            u.length > 0 ? tl("{n} pembaruan tersedia", { n: u.length }) : tl("Semua ekstensi sudah versi terbaru."),
            u.length > 0 ? "info" : "success"
          );
        }
      } catch (e) {
        if (!silent) toast(errMsg(e), "error");
      } finally {
        setCheckingUpdates(false);
      }
    },
    [offlineMode]
  );

  // Nol auto-polling pembaruan kecuali pengguna secara eksplisit mengaktifkan extAutoCheckUpdates === true.
  useEffect(() => {
    if (!isNative || hubTab !== "extensions" || view !== "installed" || offlineMode || !autoCheckUpdates) return;
    return afterFirstPaint(() => {
      void runCheckUpdates(true);
    }, 1500);
  }, [hubTab, view, offlineMode, autoCheckUpdates, runCheckUpdates]);

  const loadMore = async () => {
    if (!res || more || offlineMode) return;
    const id = seq.current;
    setMore(true);
    try {
      const p = await searchExtensions({ query, category: chip.category, sortBy, offset: rawOffset.current, registryId });
      if (id !== seq.current) return;
      rawOffset.current += p.items.length;
      setRes((cur) => {
        const seen = new Set((cur ?? []).map((c) => c.id.toLowerCase()));
        return [...(cur ?? []), ...p.items.filter((i) => !seen.has(i.id.toLowerCase()))];
      });
      setTotal(p.total);
    } catch (e) {
      if (id === seq.current) {
        toast(tl("Gagal menghubungi Open VSX: {error}", { error: errMsg(e) }), "error");
      }
    } finally {
      if (id === seq.current) setMore(false);
    }
  };

  const install = async (r: Result) => {
    if (!isNative) {
      toast(tl("Pasang tema & snippet dari Open VSX di aplikasi desktop Alexel Studio."), "info");
      return;
    }
    setInstalling(r.id);
    const m = await installExtension(r.namespace, r.name, { registryId: r.registryId ?? (registryId !== "all" ? registryId : null) });
    setInstalling(null);
    if (m) {
      const mLower = m.id.toLowerCase();
      lastUpdates = lastUpdates.filter((u) => u.id.toLowerCase() !== mLower);
      setUpdates(lastUpdates);
    }
  };

  const installedIds = new Set(installed.map((i) => i.id.toLowerCase()));
  const byUpdate = new Map(updates.map((u) => [u.id.toLowerCase(), u]));
  const sorted = [...installed].sort((a, b) => Number(a.id.startsWith("vscode.")) - Number(b.id.startsWith("vscode.")));
  const pending = installed.filter((e) => {
    const upd = byUpdate.get(e.id.toLowerCase());
    return !!upd && cmpVersion(upd.latest, e.version) > 0;
  });

  const updateAll = async () => {
    if (updatingAll || installing || !pending.length) return;
    setUpdatingAll(true);
    const succeeded = new Set<string>();
    try {
      for (const e of pending) {
        if (!e.namespace || !e.name) continue;
        const m = await installExtension(e.namespace, e.name, { quiet: true, registryId: e.registryId });
        if (m) succeeded.add(e.id.toLowerCase());
      }
      if (succeeded.size > 0) {
        lastUpdates = lastUpdates.filter((u) => !succeeded.has(u.id.toLowerCase()));
        setUpdates(lastUpdates);
      }
    } finally {
      setUpdatingAll(false);
    }
  };

  const enabledRegs = registries.filter((r) => r.enabled);

  return (
    <div className="ext-panel">
      <div className="side-head">
        <span className="side-title">{tl("Ecosystem Hub")}</span>
        <span className="spacer" />
        <button
          type="button"
          className={`chip hub-offline-toggle ${offlineMode ? "is-on" : ""}`}
          aria-pressed={offlineMode}
          title={offlineMode ? tl("Mode offline aktif (klik untuk online)") : tl("Aktifkan mode offline (nol permintaan jaringan otomatis)")}
          onClick={() => A.updateSettings({ extOfflineMode: !offlineMode })}
        >
          {offlineMode ? <WifiOff size={11} aria-hidden /> : <Wifi size={11} aria-hidden />}
          <span>{offlineMode ? tl("Offline") : tl("Online")}</span>
        </button>
      </div>

      <div className="hub-tabs" role="tablist" aria-label={tl("Tab Ecosystem Hub")}>
        {HUB_TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={hubTab === t.id}
            className={`hub-tab ${hubTab === t.id ? "is-active" : ""}`}
            onClick={() => {
              if (t.id === "mcp" && hubTab !== "mcp") setMcpInitialTab("installed");
              setState({ ecosystemTab: t.id });
            }}
          >
            {t.icon}
            <span>{t.label()}</span>
          </button>
        ))}
      </div>

      {hubTab === "mcp" ? (
        <McpManager embedded initialTab={mcpInitialTab} />
      ) : hubTab === "skills" ? (
        <div className="ext-scroll">
          <EcosystemSkillsTab />
        </div>
      ) : hubTab === "plugins" ? (
        <div className="ext-scroll">
          <EcosystemPluginsTab />
        </div>
      ) : (
        <>
          <div className="search-form">
            <Segmented
              label={tl("Tampilan")}
              value={view}
              onChange={setView}
              options={[
                { id: "browse", label: tl("Telusuri") },
                {
                  id: "installed",
                  label: (
                    <>
                      {tl("Terpasang")} {installed.length > 0 && <span className="count-badge">{installed.length}</span>}
                      {pending.length > 0 && (
                        <span className="count-badge ext-upd-badge" title={tl("Ada pembaruan")}>
                          {pending.length}
                        </span>
                      )}
                    </>
                  ),
                },
              ]}
            />

            <div className="hub-ext-bar">
              <select
                className="input select hub-reg-select"
                value={registryId}
                onChange={(e) => setRegistryId(e.target.value)}
                aria-label={tl("Pilih registry ekstensi")}
              >
                <option value="all">{tl("Semua Registry")}</option>
                {enabledRegs.length > 0 ? (
                  enabledRegs.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))
                ) : (
                  <option value="openvsx-public">Open VSX</option>
                )}
              </select>
              <IconButton label={tl("Kelola Registry")} onClick={() => setManageRegsOpen(true)}>
                <Globe size={13} />
              </IconButton>
              <button type="button" className="btn btn-xs" onClick={() => setVsixOpen(true)} title={tl("Pasang ekstensi dari berkas .vsix lokal atau URL HTTPS")}>
                <FileArchive size={11} aria-hidden /> {tl("Pasang .vsix")}
              </button>
            </div>

            {view === "browse" && (
              <>
                <div className="input-wrap">
                  <input
                    className="input"
                    placeholder={offlineMode ? tl("Mode offline aktif — gunakan Pasang .vsix") : tl("Cari di Open VSX (mis. dracula, svelte)")}
                    value={q}
                    disabled={offlineMode}
                    onChange={(e) => setQ(e.target.value)}
                    aria-label={tl("Cari ekstensi")}
                  />
                  <div className="input-tools">{busy ? <Spinner size={12} /> : <Search size={13} aria-hidden style={{ margin: 6, color: "var(--fg-subtle)" }} />}</div>
                </div>
                <div className="chip-row" role="tablist" aria-label={tl("Kategori")}>
                  {CHIPS.map((c) => (
                    <button key={c.id} role="tab" aria-selected={chipId === c.id} className={`chip ${chipId === c.id ? "is-on" : ""}`} onClick={() => setChipId(c.id)}>
                      {chipLabel(c.id)}
                    </button>
                  ))}
                </div>
                {!home && (
                  <select className="input ext-sort" value={sort} onChange={(e) => setSort(e.target.value as SortBy | "auto")} aria-label={tl("Urutkan")}>
                    {SORTS.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.label()}
                      </option>
                    ))}
                  </select>
                )}
              </>
            )}

            {view === "installed" && (
              <div className="hub-ext-bar">
                <button
                  type="button"
                  className="btn btn-xs"
                  disabled={checkingUpdates || offlineMode || !isNative}
                  onClick={() => void runCheckUpdates(false)}
                >
                  <RefreshCw size={11} className={checkingUpdates ? "spin" : ""} aria-hidden /> {tl("Periksa Pembaruan")}
                </button>
                {pending.length > 0 && (
                  <button className="btn btn-xs btn-primary" disabled={updatingAll || !!installing} onClick={() => void updateAll()}>
                    {updatingAll ? <Spinner size={11} /> : tl("Perbarui semua")} ({pending.length})
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="ext-scroll">
            {view === "installed" && (
              <section>
                {!isNative ? (
                  <Empty icon={<Puzzle size={24} />} title={tl("Ekstensi")}>
                    {tl("Pasang tema & snippet dari Open VSX di aplikasi desktop Alexel Studio.")}
                  </Empty>
                ) : !loaded ? (
                  <Spinner />
                ) : sorted.length === 0 ? (
                  <div className="hint pad-x">{tl("Belum ada ekstensi terpasang.")}</div>
                ) : (
                  sorted.map((e) => <InstalledItem key={e.id} ext={e} update={byUpdate.get(e.id.toLowerCase())} />)
                )}
              </section>
            )}
            {view === "browse" &&
              (home ? (
                <Home
                  install={(r) => void install(r)}
                  busy={installing}
                  installedIds={installedIds}
                  go={setChipId}
                  registryId={registryId}
                  offlineMode={offlineMode}
                />
              ) : offlineMode ? (
                <div className="pad">
                  <div className="ag-banner-warn">
                    <WifiOff size={14} aria-hidden />
                    <span>{tl("Mode offline aktif — tidak ada permintaan jaringan otomatis.")}</span>
                  </div>
                </div>
              ) : (
                <section>
                  <div className="git-section-head">
                    <span>{q.trim() ? tl("Hasil") : tl("Terpopuler")}</span>
                    {res && total > 0 && <span className="count-badge">{total.toLocaleString()}</span>}
                  </div>
                  {res === null ? (
                    <div className="pad">
                      <Spinner />
                    </div>
                  ) : res.length === 0 ? (
                    <div className="hint pad-x">{tl("Tidak ada hasil.")}</div>
                  ) : (
                    <>
                      {res.map((r) => (
                        <ResultItem key={r.id} r={r} installed={installedIds.has(r.id.toLowerCase())} onInstall={(x) => void install(x)} busy={installing} />
                      ))}
                      {rawOffset.current < total && (
                        <div className="pad">
                          <button className="btn btn-sm" disabled={more} onClick={() => void loadMore()}>
                            {more ? <Spinner size={11} /> : tl("Muat lebih banyak")}
                          </button>
                        </div>
                      )}
                    </>
                  )}
                </section>
              ))}
          </div>
        </>
      )}

      <ManageExtRegistriesModal
        open={manageRegsOpen}
        onClose={() => setManageRegsOpen(false)}
        onSaved={(saved) => setRegistries(saved)}
      />
      <VsixInstallerModal open={vsixOpen} onClose={() => setVsixOpen(false)} />
    </div>
  );
}
