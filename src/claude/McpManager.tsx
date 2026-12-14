import {
  ArrowLeft,
  BookOpen,
  Check,
  Cloud,
  Copy,
  FileText,
  FlaskConical,
  Globe,
  KeyRound,
  Link2,
  Link2Off,
  Loader2,
  MessageSquareText,
  Pencil,
  Play,
  Plus,
  Puzzle,
  RefreshCw,
  RotateCcw,
  Search,
  Server,
  TerminalSquare,
  Trash2,
  WifiOff,
  Wrench,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { IconButton, Segmented } from "../components/ui";
import { lang, tl } from "../i18n";
import { api, errMsg } from "../lib/ipc";
import { MCP_GALLERY } from "../agents/mcpGallery";
import { confirmDialog, promptDialog, setLayout, setState, toast, useStore } from "../state/store";
import {
  isUnwiredIpcError,
  mcpCallTool,
  mcpInstallFromRegistryOrGallery,
  mcpListTools,
  mcpLoad,
  mcpOAuthConnect,
  mcpOAuthDisconnect,
  mcpOAuthStatus,
  mcpProbe,
  mcpRegistryList,
  mcpRegistrySave,
  mcpRegistrySearch,
  mcpSaveGlobal,
  mcpSaveProject,
  type DiscoveredMcpTool,
  type McpOAuthMeta,
  type McpOAuthStatus,
  type McpProbeResult,
  type McpRegistryConfig,
  type McpRegistryInputField,
  type McpRegistryPackage,
  type McpRegistryRemote,
  type McpRegistryServerEntry,
  type McpScope,
  type McpServerConfig,
  type McpToolDef,
  type McpTransport,
} from "./agentIpc";

function parseKvLines(text: string, sep: "=" | ":"): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const idx = trimmed.indexOf(sep);
    if (idx <= 0) continue;
    const k = trimmed.slice(0, idx).trim();
    const v = trimmed.slice(idx + 1).trim();
    if (k) out[k] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

function formatKvLines(map: Record<string, string> | undefined, sep: "=" | ":"): string {
  if (!map) return "";
  return Object.entries(map)
    .map(([k, v]) => (sep === ":" ? `${k}: ${v}` : `${k}=${v}`))
    .join("\n");
}

function splitArgs(raw: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (const m of raw.matchAll(re)) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

function formatArgs(args: string[] | undefined): string {
  return (args ?? []).map((a) => (/[\s"']/.test(a) ? JSON.stringify(a) : a)).join(" ");
}

function probeKey(srv: Pick<McpServerConfig, "id" | "scope">): string {
  return `${srv.scope ?? "global"}:${srv.id}`;
}

function deriveRegistryServerId(name: string): string {
  const tail = name.split("/").pop() || name;
  return tail
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64) || "mcp-server";
}

function previewPackageCommand(pkg: McpRegistryPackage, envKeys: string[]): { command: string; args: string[] } {
  const regType = (pkg.registryType || "").toLowerCase();
  const runArgs: string[] = [];
  for (const a of pkg.runtimeArguments ?? []) {
    if (a.type === "named" && a.name) {
      runArgs.push(a.name);
      if (a.value || a.default) runArgs.push(a.value ?? a.default ?? "");
    } else if (a.value || a.default) {
      runArgs.push(a.value ?? a.default ?? "");
    }
  }
  const pkgArgs: string[] = [];
  for (const a of pkg.packageArguments ?? []) {
    if (a.type === "named" && a.name) {
      pkgArgs.push(a.name);
      if (a.value || a.default) pkgArgs.push(a.value ?? a.default ?? "");
    } else if (a.value || a.default) {
      pkgArgs.push(a.value ?? a.default ?? "");
    }
  }
  if (regType === "npm") {
    const command = pkg.runtimeHint || "npx";
    const hasVer = pkg.identifier.indexOf("@", 1) > 0;
    const spec = pkg.version && !hasVer ? `${pkg.identifier}@${pkg.version}` : pkg.identifier;
    return { command, args: command === "npx" ? ["-y", ...runArgs, spec, ...pkgArgs] : [...runArgs, spec, ...pkgArgs] };
  }
  if (regType === "pypi") {
    const command = pkg.runtimeHint || "uvx";
    const spec = pkg.version && !pkg.identifier.includes("==") ? `${pkg.identifier}==${pkg.version}` : pkg.identifier;
    return { command, args: [...runArgs, spec, ...pkgArgs] };
  }
  if (regType === "oci") {
    const command = pkg.runtimeHint || "docker";
    const hasTag = pkg.identifier.includes(":") || pkg.identifier.includes("@");
    const image = pkg.version && !hasTag ? `${pkg.identifier}:${pkg.version}` : pkg.identifier;
    const envFlags = envKeys.flatMap((k) => ["-e", k]);
    return { command, args: ["run", "-i", "--rm", ...envFlags, ...runArgs, image, ...pkgArgs] };
  }
  return { command: pkg.runtimeHint || regType || "npx", args: [...runArgs, pkg.identifier, ...pkgArgs] };
}

function sampleForSchema(prop: Record<string, unknown> | undefined): unknown {
  if (!prop || typeof prop !== "object") return "";
  if ("default" in prop && prop.default !== undefined) return prop.default;
  if (Array.isArray(prop.enum) && prop.enum.length > 0) return prop.enum[0];
  const rawType = Array.isArray(prop.type) ? prop.type.find((t) => t !== "null") : prop.type;
  if (rawType === "number" || rawType === "integer") return 0;
  if (rawType === "boolean") return false;
  if (rawType === "array") return [];
  if (rawType === "object") {
    const nested = prop.properties as Record<string, Record<string, unknown>> | undefined;
    if (nested && typeof nested === "object") {
      const obj: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(nested).slice(0, 8)) obj[k] = sampleForSchema(v);
      return obj;
    }
    return {};
  }
  return "";
}

function schemaToTemplate(schema?: Record<string, unknown>): string {
  const props = schema?.properties as Record<string, Record<string, unknown>> | undefined;
  if (!props || typeof props !== "object") return "{}";
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(props).slice(0, 20)) {
    out[k] = sampleForSchema(v);
  }
  return JSON.stringify(out, null, 2);
}

function formatToolResult(res: { content: { type: string; text?: string }[]; isError?: boolean }): string {
  if (!res.content?.length) return JSON.stringify(res, null, 2);
  const texts = res.content.map((c) => {
    if (typeof c.text === "string") {
      const trimmed = c.text.trim();
      if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
        try {
          return JSON.stringify(JSON.parse(trimmed), null, 2);
        } catch {
          return c.text;
        }
      }
      return c.text;
    }
    return JSON.stringify(c, null, 2);
  });
  return texts.join("\n\n");
}

interface Draft {
  editingId: string | null;
  id: string;
  name: string;
  scope: McpScope;
  transport: McpTransport;
  command: string;
  args: string;
  cwd: string;
  env: string;
  url: string;
  headers: string;
  enabled: boolean;
  allowLocalNetwork: boolean;
  oauth?: McpOAuthMeta;
  preservedSecretEnv?: Record<string, string>;
  preservedSecretHeaders?: Record<string, string>;
}

function splitSecretRefs(map: Record<string, string> | undefined): { plain: Record<string, string>; secrets: Record<string, string> } {
  const plain: Record<string, string> = {};
  const secrets: Record<string, string> = {};
  for (const [k, v] of Object.entries(map ?? {})) {
    if (typeof v === "string" && v.startsWith("secret:")) secrets[k] = v;
    else plain[k] = v;
  }
  return { plain, secrets };
}

function mergeSecretRefs(parsed: Record<string, string> | undefined, preserved: Record<string, string> | undefined): Record<string, string> | undefined {
  const out: Record<string, string> = { ...(preserved ?? {}), ...(parsed ?? {}) };
  return Object.keys(out).length ? out : undefined;
}

const emptyDraft = (scope: McpScope = "global"): Draft => ({
  editingId: null,
  id: "",
  name: "",
  scope,
  transport: "stdio",
  command: "",
  args: "",
  cwd: "",
  env: "",
  url: "",
  headers: "",
  enabled: true,
  allowLocalNetwork: false,
});

interface PlaygroundTool {
  key: string;
  serverId: string;
  serverName: string;
  tool: McpToolDef;
}

// ---------------- Live MCP Registry Browser (On-Demand, Zero Fetch on Mount) ----------------

export function LiveMcpRegistryBrowser({ cwd, onInstalled }: { cwd: string | null | undefined; onInstalled: () => Promise<void> }) {
  const offlineMode = useStore((s) => s.settings.extOfflineMode === true);
  const [registries, setRegistries] = useState<McpRegistryConfig[]>([]);
  const [selectedRegId, setSelectedRegId] = useState<string>("");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<McpRegistryServerEntry[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [manageRegs, setManageRegs] = useState(false);
  const [newRegName, setNewRegName] = useState("");
  const [newRegUrl, setNewRegUrl] = useState("");

  // 1-click install preview state
  const [previewEntry, setPreviewEntry] = useState<McpRegistryServerEntry | null>(null);
  const [previewMode, setPreviewMode] = useState<"package" | "remote">("package");
  const [pkgIdx, setPkgIdx] = useState(0);
  const [remoteIdx, setRemoteIdx] = useState(0);
  const [scope, setScope] = useState<McpScope>("global");
  const [allowLan, setAllowLan] = useState(false);
  const [fieldValues, setFieldValues] = useState<Record<string, string>>({});
  const [installing, setInstalling] = useState(false);

  const loadRegistries = useCallback(async () => {
    try {
      const list = await mcpRegistryList();
      if (Array.isArray(list) && list.length) {
        setRegistries(list);
        setSelectedRegId((cur) => cur || list.find((r) => r.enabled)?.id || list[0].id);
      }
    } catch {
      /* fallback ke registry resmi default */
    }
  }, []);

  useEffect(() => {
    void loadRegistries();
  }, [loadRegistries]);

  const trimmed = query.trim();
  const shortQueryHint = trimmed.length > 0 && trimmed.length < 3;

  const runSearch = async (cursor?: string) => {
    if (offlineMode) {
      toast(tl("Mode offline aktif. Matikan mode offline untuk mencari di MCP Registry live."), "info");
      return;
    }
    if (shortQueryHint) {
      toast(tl("Ketik minimal 3 karakter untuk mencari di MCP Registry live."), "info");
      return;
    }
    if (cursor) setLoadingMore(true);
    else setLoading(true);
    try {
      const res = await mcpRegistrySearch({
        query: trimmed.length >= 3 ? trimmed : undefined,
        limit: 20,
        cursor,
        registryId: selectedRegId || undefined,
      });
      setResults((cur) => (cursor && cur ? [...cur, ...res.servers] : res.servers));
      setNextCursor(res.nextCursor ?? null);
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  };

  const openPreview = (entry: McpRegistryServerEntry) => {
    const defaultMode = entry.packages.length > 0 ? "package" : "remote";
    setPreviewEntry(entry);
    setPreviewMode(defaultMode);
    setPkgIdx(0);
    setRemoteIdx(0);
    setScope("global");
    setAllowLan(false);
    const initial: Record<string, string> = {};
    const fields = defaultMode === "package" ? entry.packages[0]?.environmentVariables ?? [] : entry.remotes[0]?.headers ?? [];
    for (const f of fields) {
      if (f.default || f.value) initial[f.name] = f.value ?? f.default ?? "";
    }
    setFieldValues(initial);
  };

  const addCustomRegistry = async () => {
    const url = newRegUrl.trim().replace(/\/+$/, "");
    const name = newRegName.trim();
    if (!name || !/^https?:\/\//i.test(url)) {
      toast(tl("Isi nama dan URL registry (https://…) yang valid."), "error");
      return;
    }
    const id = name.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-|-$/g, "") || `mcp-reg-${Date.now().toString(36)}`;
    const next: McpRegistryConfig[] = [
      ...(registries.length ? registries : [{ id: "official-mcp", name: "Official MCP Registry", baseUrl: "https://registry.modelcontextprotocol.io", enabled: true }]),
      { id, name, baseUrl: url, enabled: true },
    ];
    try {
      const saved = await mcpRegistrySave(next);
      setRegistries(saved);
      setSelectedRegId(id);
      setNewRegName("");
      setNewRegUrl("");
      toast(tl("MCP Registry {name} ditambahkan.", { name }), "success");
    } catch (e) {
      toast(errMsg(e), "error");
    }
  };

  const removeCustomRegistry = async (id: string) => {
    const next = registries.filter((r) => r.id !== id);
    try {
      const saved = await mcpRegistrySave(next);
      setRegistries(saved);
      if (selectedRegId === id) setSelectedRegId(saved[0]?.id ?? "");
    } catch (e) {
      toast(errMsg(e), "error");
    }
  };

  const installPreview = async () => {
    if (!previewEntry || installing) return;
    if (scope === "project" && !cwd) {
      toast(tl("Buka folder project dulu."), "info");
      return;
    }
    const serverId = deriveRegistryServerId(previewEntry.name);
    const serverName = previewEntry.title || previewEntry.name;
    const activePkg: McpRegistryPackage | undefined = previewMode === "package" ? previewEntry.packages[pkgIdx] : undefined;
    const activeRemote: McpRegistryRemote | undefined = previewMode === "remote" ? previewEntry.remotes[remoteIdx] : undefined;
    const fields: McpRegistryInputField[] =
      previewMode === "package" ? activePkg?.environmentVariables ?? [] : activeRemote?.headers ?? [];

    for (const f of fields) {
      const v = (fieldValues[f.name] ?? "").trim();
      if (f.isRequired && !v) {
        toast(tl("{label} wajib diisi.", { label: f.name }), "error");
        return;
      }
    }

    const plainMap: Record<string, string> = {};
    const secretMap: Record<string, string> = {};
    for (const f of fields) {
      const v = (fieldValues[f.name] ?? "").trim();
      if (!v) continue;
      if (f.isSecret) secretMap[f.name] = v;
      else plainMap[f.name] = v;
    }

    setInstalling(true);
    try {
      if (previewMode === "remote" && activeRemote) {
        const transport: McpTransport = activeRemote.type === "sse" ? "sse" : "http";
        await mcpInstallFromRegistryOrGallery(cwd, {
          id: serverId,
          name: serverName,
          transport,
          scope,
          url: activeRemote.url,
          headers: Object.keys(plainMap).length ? plainMap : undefined,
          secretHeaders: Object.keys(secretMap).length ? secretMap : undefined,
          allowLocalNetwork: allowLan || undefined,
        });
      } else if (activePkg) {
        const cmd = previewPackageCommand(activePkg, [...Object.keys(plainMap), ...Object.keys(secretMap)]);
        await mcpInstallFromRegistryOrGallery(cwd, {
          id: serverId,
          name: serverName,
          transport: "stdio",
          scope,
          command: cmd.command,
          args: cmd.args,
          env: Object.keys(plainMap).length ? plainMap : undefined,
          secretEnv: Object.keys(secretMap).length ? secretMap : undefined,
        });
      }
      setPreviewEntry(null);
      await onInstalled();
      toast(tl("MCP {name} berhasil dipasang.", { name: serverName }), "success");
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setInstalling(false);
    }
  };

  const activePkg = previewEntry && previewMode === "package" ? previewEntry.packages[pkgIdx] : undefined;
  const activeRemote = previewEntry && previewMode === "remote" ? previewEntry.remotes[remoteIdx] : undefined;
  const activeFields: McpRegistryInputField[] =
    previewMode === "package" ? activePkg?.environmentVariables ?? [] : activeRemote?.headers ?? [];
  const computedCmd = activePkg ? previewPackageCommand(activePkg, activeFields.map((f) => f.name)) : null;

  return (
    <div className="mcp-reg-wrap">
      <div className="mcp-reg-bar">
        {registries.length > 0 && (
          <select
            className="input select mcp-reg-select"
            value={selectedRegId}
            onChange={(e) => setSelectedRegId(e.target.value)}
            aria-label={tl("Pilih MCP Registry")}
          >
            {registries
              .filter((r) => r.enabled)
              .map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
          </select>
        )}
        <button type="button" className="btn btn-xs" onClick={() => setManageRegs((v) => !v)}>
          {manageRegs ? tl("Tutup") : tl("Kelola Registry")}
        </button>
      </div>

      {manageRegs && (
        <div className="ag-card mcp-reg-manage">
          <div className="ag-card-head">
            <strong className="ag-card-title">{tl("Daftar MCP Registry")}</strong>
          </div>
          {registries.map((r) => (
            <div key={r.id} className="ag-tool-row">
              <span className="ag-tool-info">
                <strong>{r.name}</strong> <span className="hint mono">{r.baseUrl}</span>
              </span>
              {r.id !== "official-mcp" && (
                <IconButton label={tl("Hapus {name}", { name: r.name })} onClick={() => void removeCustomRegistry(r.id)}>
                  <Trash2 size={11} />
                </IconButton>
              )}
            </div>
          ))}
          <div className="ag-form-row">
            <input className="input" placeholder={tl("Nama registry")} value={newRegName} onChange={(e) => setNewRegName(e.target.value)} aria-label={tl("Nama MCP Registry")} />
            <input className="input mono" placeholder="https://mcp.internal" value={newRegUrl} onChange={(e) => setNewRegUrl(e.target.value)} aria-label={tl("URL MCP Registry")} />
            <button type="button" className="btn btn-sm btn-primary" onClick={() => void addCustomRegistry()}>
              {tl("Tambah")}
            </button>
          </div>
        </div>
      )}

      {offlineMode && (
        <div className="ag-banner-warn">
          <WifiOff size={13} aria-hidden />
          <span>{tl("Mode offline aktif — tidak ada permintaan jaringan ke MCP Registry.")}</span>
        </div>
      )}

      <form
        className="mcp-reg-search"
        onSubmit={(e) => {
          e.preventDefault();
          void runSearch();
        }}
      >
        <input
          className="input"
          placeholder={tl("Cari server MCP (min. 3 huruf, mis. github, postgres)")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label={tl("Cari di MCP Registry live")}
        />
        <button type="submit" className="btn btn-sm btn-primary" disabled={loading || offlineMode || shortQueryHint}>
          {loading ? <Loader2 size={12} className="spin" aria-hidden /> : <Search size={12} aria-hidden />}{" "}
          {results === null && !trimmed ? tl("Muat") : tl("Cari")}
        </button>
      </form>

      {shortQueryHint && (
        <p className="hint small">{tl("Ketik minimal 3 karakter untuk mencari di /v0.1/servers, atau kosongkan lalu klik Muat.")}</p>
      )}

      {previewEntry && (
        <div className="ag-card mcp-reg-preview" role="region" aria-label={tl("Pratinjau instalasi MCP")}>
          <div className="ag-card-head">
            <Cloud size={13} aria-hidden />
            <strong className="ag-card-title">{previewEntry.title || previewEntry.name}</strong>
            <span className="ag-badge">v{previewEntry.version}</span>
            <span className="spacer" />
            <button type="button" className="btn btn-xs" onClick={() => setPreviewEntry(null)}>
              {tl("Batal")}
            </button>
          </div>
          {previewEntry.description && <p className="hint small">{previewEntry.description}</p>}

          <div className="ag-form-row">
            {previewEntry.packages.length > 0 && previewEntry.remotes.length > 0 && (
              <label className="ag-field">
                <span>{tl("Mode pemasangan")}</span>
                <select
                  className="input select"
                  value={previewMode}
                  onChange={(e) => setPreviewMode(e.target.value as "package" | "remote")}
                  aria-label={tl("Mode pemasangan MCP")}
                >
                  <option value="package">{tl("Paket Lokal (stdio)")}</option>
                  <option value="remote">{tl("Server Remote (HTTP/SSE)")}</option>
                </select>
              </label>
            )}
            <label className="ag-field">
              <span>{tl("Cakupan")}</span>
              <select className="input select" value={scope} onChange={(e) => setScope(e.target.value as McpScope)} aria-label={tl("Cakupan server")}>
                <option value="global">{tl("Global")}</option>
                <option value="project" disabled={!cwd}>{tl("Project (.alexel/mcp.json)")}</option>
              </select>
            </label>
          </div>

          {previewMode === "package" && previewEntry.packages.length > 1 && (
            <label className="ag-field">
              <span>{tl("Pilih paket")}</span>
              <select className="input select" value={pkgIdx} onChange={(e) => setPkgIdx(Number(e.target.value))} aria-label={tl("Pilih paket MCP")}>
                {previewEntry.packages.map((p, i) => (
                  <option key={`${p.registryType}:${p.identifier}:${i}`} value={i}>
                    {p.registryType} · {p.identifier}
                  </option>
                ))}
              </select>
            </label>
          )}

          {previewMode === "remote" && previewEntry.remotes.length > 1 && (
            <label className="ag-field">
              <span>{tl("Pilih endpoint remote")}</span>
              <select className="input select" value={remoteIdx} onChange={(e) => setRemoteIdx(Number(e.target.value))} aria-label={tl("Pilih endpoint remote")}>
                {previewEntry.remotes.map((r, i) => (
                  <option key={`${r.type}:${r.url}:${i}`} value={i}>
                    {r.type} · {r.url}
                  </option>
                ))}
              </select>
            </label>
          )}

          <div className="ag-card-sub mono">
            {previewMode === "package" && computedCmd
              ? `${computedCmd.command} ${computedCmd.args.join(" ")}`
              : activeRemote
                ? `${activeRemote.type}: ${activeRemote.url}`
                : ""}
          </div>

          {activeFields.length > 0 && (
            <div className="mcp-reg-fields">
              <div className="hint small">
                {tl("Variabel rahasia disimpan otomatis di OS Keychain (tidak pernah ditulis plaintext ke mcp.json).")}
              </div>
              {activeFields.map((f) => (
                <label key={f.name} className="ag-field">
                  <span>
                    <code>{f.name}</code>
                    {f.isRequired && <span className="ag-badge"> {tl("wajib")}</span>}
                    {f.isSecret && <span className="ag-badge"> Keychain</span>}
                  </span>
                  <input
                    className="input mono"
                    type={f.isSecret ? "password" : "text"}
                    placeholder={f.description || f.default || f.name}
                    value={fieldValues[f.name] ?? ""}
                    onChange={(e) => setFieldValues((cur) => ({ ...cur, [f.name]: e.target.value }))}
                    aria-label={f.name}
                  />
                </label>
              ))}
            </div>
          )}

          {previewMode === "remote" && (
            <label className="ag-check">
              <input type="checkbox" checked={allowLan} onChange={(e) => setAllowLan(e.target.checked)} />
              <span>{tl("Izinkan jaringan lokal privat (LAN)")}</span>
            </label>
          )}

          <div className="ag-form-actions">
            <button type="button" className="btn btn-sm btn-primary" disabled={installing} onClick={() => void installPreview()}>
              {installing ? <Loader2 size={12} className="spin" aria-hidden /> : <Check size={12} aria-hidden />} {tl("Pasang Sekarang")}
            </button>
          </div>
        </div>
      )}

      {results === null ? (
        <div className="ag-empty">
          <Cloud size={24} aria-hidden />
          <p>{tl("Klik Muat atau ketik kata kunci (min. 3 huruf) untuk menjelajahi Official MCP Registry secara on-demand.")}</p>
        </div>
      ) : results.length === 0 ? (
        <p className="hint">{tl("Tidak ada server MCP yang cocok.")}</p>
      ) : (
        <ul className="ag-card-list">
          {results.map((entry) => {
            const tags = [
              ...entry.packages.map((p) => p.registryType),
              ...entry.remotes.map((r) => r.type),
            ].filter((v, i, a) => v && a.indexOf(v) === i);
            return (
              <li key={`${entry.registryId}:${entry.name}:${entry.version}`} className="ag-card">
                <div className="ag-card-head">
                  <Cloud size={13} aria-hidden />
                  <strong className="ag-card-title" title={entry.name}>{entry.title || entry.name}</strong>
                  <span className="ag-badge">v{entry.version}</span>
                  <span className="spacer" />
                  <button
                    type="button"
                    className="btn btn-xs btn-primary"
                    disabled={entry.packages.length === 0 && entry.remotes.length === 0}
                    onClick={() => openPreview(entry)}
                  >
                    {tl("Pratinjau & Pasang")}
                  </button>
                </div>
                {entry.description && <div className="hint small">{entry.description}</div>}
                <div className="ag-card-sub">
                  <span className="mono">{entry.name}</span>
                  {tags.map((t) => (
                    <span key={t} className="ag-badge" style={{ marginLeft: 4 }}>
                      {t}
                    </span>
                  ))}
                </div>
              </li>
            );
          })}
          {nextCursor && (
            <li>
              <button type="button" className="btn btn-sm" disabled={loadingMore} onClick={() => void runSearch(nextCursor)}>
                {loadingMore ? <Loader2 size={12} className="spin" aria-hidden /> : tl("Muat lebih banyak")}
              </button>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

// ---------------- Main MCP Manager ----------------

export function McpManager({
  onClose,
  cwd,
  embedded = false,
  initialTab = "installed",
}: {
  onClose?: () => void;
  cwd?: string;
  embedded?: boolean;
  initialTab?: "installed" | "registry" | "offline";
}) {
  const storeRoot = useStore((s) => s.root);
  const root = cwd || storeRoot;
  const [subTab, setSubTab] = useState<"installed" | "registry" | "offline">(initialTab);
  const [servers, setServers] = useState<McpServerConfig[]>([]);
  const [loading, setLoading] = useState(true);
  const [unwired, setUnwired] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [probing, setProbing] = useState<string | null>(null);
  const [probeResults, setProbeResults] = useState<Record<string, McpProbeResult>>({});
  const [oauthStatuses, setOauthStatuses] = useState<Record<string, McpOAuthStatus>>({});
  const [oauthBusy, setOauthBusy] = useState<string | null>(null);
  const [allTools, setAllTools] = useState<{ tools: DiscoveredMcpTool[]; errors: { serverId: string; error: string }[] } | null>(null);
  const [discovering, setDiscovering] = useState(false);

  // Interactive MCP Tool Playground state
  const [pgKey, setPgKey] = useState<string>("");
  const [pgArgs, setPgArgs] = useState<string>("{}");
  const [pgRunning, setPgRunning] = useState(false);
  const [pgRes, setPgRes] = useState<{ text: string; isError: boolean; ms: number } | null>(null);
  const [pgCopied, setPgCopied] = useState(false);

  // Full MCP v3.0.0: Built-in IDE server status, Resources, and Prompts
  const [builtinStatus, setBuiltinStatus] = useState<{ running: boolean; url: string | null; tools: number; resources: number; prompts: number } | null>(null);
  const [resources, setResources] = useState<{ serverId: string; serverName: string; resource: { uri: string; name: string; description?: string; mimeType?: string } }[]>([]);
  const [resourcePreview, setResourcePreview] = useState<{ uri: string; text: string } | null>(null);
  const [prompts, setPrompts] = useState<{ serverId: string; serverName: string; prompt: { name: string; description?: string; arguments?: { name: string; description?: string; required?: boolean }[] } }[]>([]);
  const [promptPreview, setPromptPreview] = useState<{ name: string; text: string } | null>(null);
  const [loadingCaps, setLoadingCaps] = useState(false);

  useEffect(() => {
    setSubTab(initialTab);
  }, [initialTab]);

  const refreshOAuthStatuses = useCallback(async (list: McpServerConfig[]) => {
    const remotes = list.filter((s) => s.transport !== "stdio");
    if (!remotes.length) {
      setOauthStatuses({});
      return;
    }
    const pairs = await Promise.all(
      remotes.map(async (srv) => {
        try {
          const st = await mcpOAuthStatus(srv);
          return [probeKey(srv), st] as const;
        } catch {
          return null;
        }
      })
    );
    const map: Record<string, McpOAuthStatus> = {};
    for (const p of pairs) if (p) map[p[0]] = p[1];
    setOauthStatuses(map);
  }, []);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const [list, builtin] = await Promise.all([
        mcpLoad(root),
        api.mcpBuiltinStatus().catch(() => null),
      ]);
      setServers(list);
      setBuiltinStatus(builtin);
      setUnwired(false);
      void refreshOAuthStatuses(list);
    } catch (e) {
      if (isUnwiredIpcError(e)) setUnwired(true);
      else toast(errMsg(e), "error");
    } finally {
      setLoading(false);
    }
  }, [root, refreshOAuthStatuses]);

  const connectOAuth = async (srv: McpServerConfig) => {
    const k = probeKey(srv);
    setOauthBusy(k);
    try {
      const res = await mcpOAuthConnect(srv, { root });
      if (!res.ok) {
        toast(res.error || tl("Gagal menghubungkan OAuth 2.1."), "error");
        return;
      }
      toast(tl("OAuth 2.1 terhubung untuk {name}.", { name: srv.name }), "success");
      await reload();
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setOauthBusy(null);
    }
  };

  const disconnectOAuth = async (srv: McpServerConfig) => {
    const k = probeKey(srv);
    setOauthBusy(k);
    try {
      const scope = srv.scope ?? "global";
      await (scope === "project" && root ? mcpOAuthDisconnect(srv.id, scope, root) : mcpOAuthDisconnect(srv.id, scope));
      toast(tl("Token OAuth untuk {name} diputuskan.", { name: srv.name }), "info");
      await reload();
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setOauthBusy(null);
    }
  };

  const discoverFullMcp = async () => {
    setLoadingCaps(true);
    try {
      const [resList, promptList, builtin] = await Promise.all([
        api.mcpResources(root).catch(() => ({ resources: [], errors: [] })),
        api.mcpPrompts(root).catch(() => ({ prompts: [], errors: [] })),
        api.mcpBuiltinStatus().catch(() => null),
      ]);
      setResources(resList.resources);
      setPrompts(promptList.prompts);
      if (builtin) setBuiltinStatus(builtin);
    } finally {
      setLoadingCaps(false);
    }
  };

  const readResource = async (serverId: string, uri: string) => {
    try {
      const chunks = await api.mcpReadResource(serverId, uri, root);
      const text = chunks.map((c) => c.text ?? (c.blob ? `[binary ${c.mimeType ?? "blob"}]` : "")).join("\n\n") || tl("(kosong)");
      setResourcePreview({ uri, text });
    } catch (e) {
      toast(errMsg(e), "error");
    }
  };

  const runPromptTemplate = async (
    serverId: string,
    p: { name: string; arguments?: { name: string; description?: string; required?: boolean }[] }
  ) => {
    const args: Record<string, string> = {};
    for (const a of p.arguments ?? []) {
      const val = await promptDialog(`${p.name}: ${a.name}`, {
        message: a.description,
        placeholder: a.name,
        validate: (v) => (a.required && !v.trim() ? tl("{label} wajib diisi.", { label: a.name }) : null),
      });
      if (val === null) return;
      if (val.trim()) args[a.name] = val.trim();
    }
    try {
      const res = await api.mcpGetPrompt(serverId, p.name, Object.keys(args).length ? args : undefined, root);
      const text = res.messages.map((m) => `[${m.role}] ${m.content.text ?? ""}`).join("\n\n") || tl("(kosong)");
      setPromptPreview({ name: p.name, text });
    } catch (e) {
      toast(errMsg(e), "error");
    }
  };

  useEffect(() => {
    void reload();
  }, [reload]);

  const availableTools = useMemo<PlaygroundTool[]>(() => {
    const map = new Map<string, PlaygroundTool>();
    for (const srv of servers) {
      const p = probeResults[probeKey(srv)];
      if (p?.ok) {
        for (const tool of p.tools) {
          const k = `${srv.id}::${tool.name}`;
          map.set(k, { key: k, serverId: srv.id, serverName: srv.name, tool });
        }
      }
    }
    for (const d of allTools?.tools ?? []) {
      const k = `${d.serverId}::${d.tool.name}`;
      if (!map.has(k)) map.set(k, { key: k, serverId: d.serverId, serverName: d.serverName, tool: d.tool });
    }
    return [...map.values()];
  }, [servers, probeResults, allTools]);

  const selectedPgTool = useMemo(() => {
    if (!availableTools.length) return null;
    return availableTools.find((t) => t.key === pgKey) ?? availableTools[0];
  }, [availableTools, pgKey]);

  const selectPlaygroundTool = (item: PlaygroundTool) => {
    setPgKey(item.key);
    setPgArgs(schemaToTemplate(item.tool.inputSchema));
    setPgRes(null);
  };

  useEffect(() => {
    if (selectedPgTool && !pgKey) {
      setPgKey(selectedPgTool.key);
      setPgArgs(schemaToTemplate(selectedPgTool.tool.inputSchema));
    }
  }, [selectedPgTool, pgKey]);

  const pgJsonError = useMemo(() => {
    try {
      const parsed = JSON.parse(pgArgs.trim() || "{}");
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return tl("Argumen harus berupa objek JSON ({ ... }).");
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : tl("JSON tidak valid");
    }
  }, [pgArgs]);

  const runPlaygroundTool = async () => {
    if (!selectedPgTool || pgJsonError || pgRunning) return;
    setPgRunning(true);
    setPgRes(null);
    const t0 = Date.now();
    try {
      const parsed = JSON.parse(pgArgs.trim() || "{}") as Record<string, unknown>;
      const res = await mcpCallTool(selectedPgTool.serverId, selectedPgTool.tool.name, parsed, root);
      setPgRes({ text: formatToolResult(res), isError: !!res.isError, ms: Date.now() - t0 });
    } catch (e) {
      setPgRes({ text: errMsg(e), isError: true, ms: Date.now() - t0 });
    } finally {
      setPgRunning(false);
    }
  };

  const persistList = async (next: McpServerConfig[], scope: McpScope) => {
    const scoped = next.filter((s) => (s.scope ?? "global") === scope);
    if (scope === "project") {
      if (!root) return toast(tl("Buka folder project dulu."), "info");
      await mcpSaveProject(root, scoped);
    } else {
      await mcpSaveGlobal(scoped);
    }
    await reload();
  };

  const toggleEnabled = async (srv: McpServerConfig) => {
    const scope: McpScope = srv.scope === "project" ? "project" : "global";
    const next = servers.map((s) => (s.id === srv.id && (s.scope ?? "global") === scope ? { ...s, enabled: !s.enabled } : s));
    try {
      await persistList(next, scope);
    } catch (e) {
      toast(errMsg(e), "error");
    }
  };

  const removeServer = async (srv: McpServerConfig) => {
    const ok = await confirmDialog(tl("Hapus server MCP {name}?", { name: srv.name }), tl("Konfigurasi server ini akan dihapus."), tl("Hapus"), true);
    if (!ok) return;
    const scope: McpScope = srv.scope === "project" ? "project" : "global";
    const next = servers.filter((s) => !(s.id === srv.id && (s.scope ?? "global") === scope));
    try {
      await persistList(next, scope);
    } catch (e) {
      toast(errMsg(e), "error");
    }
  };

  const probeOne = async (srv: McpServerConfig) => {
    const k = probeKey(srv);
    setProbing(k);
    try {
      const res = await mcpProbe(srv, root);
      setProbeResults((cur) => ({ ...cur, [k]: res }));
    } catch (e) {
      setProbeResults((cur) => ({ ...cur, [k]: { ok: false, tools: [], error: errMsg(e) } }));
    } finally {
      setProbing(null);
    }
  };

  const discoverAll = async () => {
    setDiscovering(true);
    try {
      setAllTools(await mcpListTools(root));
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setDiscovering(false);
    }
  };

  const saveDraft = async () => {
    if (!draft) return;
    const id = draft.id.trim();
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(id)) return toast(tl("ID server harus 1–64 karakter alfanumerik (., _, -)."), "error");
    if (draft.transport === "stdio" && !draft.command.trim()) return toast(tl("Perintah server stdio tidak boleh kosong."), "error");
    if (draft.transport !== "stdio" && !/^https?:\/\/\S+$/i.test(draft.url.trim())) return toast(tl("URL server harus diawali http:// atau https://."), "error");
    if (draft.scope === "project" && !root) return toast(tl("Buka folder project dulu."), "error");
    if (!draft.editingId && servers.some((s) => s.id === id && (s.scope ?? "global") === draft.scope)) {
      return toast(
        lang === "en" ? `Server ID "${id}" already exists in this scope.` : `ID server "${id}" sudah ada di cakupan ini.`,
        "error"
      );
    }

    const item: McpServerConfig =
      draft.transport === "stdio"
        ? {
            id,
            name: draft.name.trim() || id,
            transport: "stdio",
            enabled: draft.enabled,
            scope: draft.scope,
            command: draft.command.trim(),
            args: splitArgs(draft.args),
            cwd: draft.cwd.trim() || undefined,
            env: mergeSecretRefs(parseKvLines(draft.env, "="), draft.preservedSecretEnv),
          }
        : {
            id,
            name: draft.name.trim() || id,
            transport: draft.transport,
            enabled: draft.enabled,
            scope: draft.scope,
            url: draft.url.trim(),
            headers: mergeSecretRefs(parseKvLines(draft.headers, ":"), draft.preservedSecretHeaders),
            ...(draft.oauth ? { oauth: draft.oauth } : {}),
            ...(draft.allowLocalNetwork ? { allowLocalNetwork: true } : {}),
          };

    const filtered = servers.filter((s) => !(s.id === (draft.editingId ?? id) && (s.scope ?? "global") === draft.scope));
    const next = [...filtered, item];
    try {
      await persistList(next, draft.scope);
      setDraft(null);
      toast(tl("Server MCP {name} disimpan.", { name: item.name }), "success");
    } catch (e) {
      toast(errMsg(e), "error");
    }
  };

  const openEcosystemHub = () => {
    setState({ ecosystemTab: "mcp" });
    setLayout({ sidebar: true, sideView: "ext" });
  };

  return (
    <div className="ag-subpanel">
      <div className="ag-subhead">
        {!embedded && onClose && (
          <IconButton label={tl("Kembali ke percakapan")} onClick={onClose}>
            <ArrowLeft size={14} />
          </IconButton>
        )}
        <Server size={14} aria-hidden />
        <strong>{tl("MCP Servers")}</strong>
        <span className="spacer" />
        {!embedded && (
          <button type="button" className="btn btn-xs" onClick={openEcosystemHub} title={tl("Buka Ecosystem Hub")}>
            <Puzzle size={11} aria-hidden /> {tl("Buka Ecosystem Hub")}
          </button>
        )}
        <IconButton label={tl("Muat ulang")} onClick={() => void reload()}>
          <RefreshCw size={13} />
        </IconButton>
        <button className="btn btn-sm btn-primary" onClick={() => setDraft(emptyDraft(root ? "project" : "global"))}>
          <Plus size={12} aria-hidden /> {tl("Tambah")}
        </button>
      </div>

      {!draft && (
        <div className="mcp-subtabs">
          <Segmented
            label={tl("Bagian MCP")}
            value={subTab}
            onChange={setSubTab}
            options={[
              { id: "installed", label: <>{tl("Terpasang")} {servers.length > 0 && <span className="count-badge">{servers.length}</span>}</> },
              { id: "registry", label: tl("Registry Live") },
              { id: "offline", label: tl("Katalog Offline") },
            ]}
          />
        </div>
      )}

      {unwired && (
        <p className="ag-banner-info">{tl("Handler IPC MCP belum tersambung di proses utama (akan aktif setelah integrasi Wave 2).")}</p>
      )}

      {draft ? (
        <div className="ag-form">
          <div className="ag-form-row">
            <label className="ag-field">
              <span>{tl("ID Server")}</span>
              <input className="input" value={draft.id} disabled={!!draft.editingId} placeholder="filesystem" onChange={(e) => setDraft({ ...draft, id: e.target.value })} aria-label={tl("ID Server")} />
            </label>
            <label className="ag-field">
              <span>{tl("Nama")}</span>
              <input className="input" value={draft.name} placeholder="Filesystem" onChange={(e) => setDraft({ ...draft, name: e.target.value })} aria-label={tl("Nama server")} />
            </label>
          </div>
          <div className="ag-form-row">
            <label className="ag-field">
              <span>{tl("Cakupan")}</span>
              <select className="input select" value={draft.scope} disabled={!!draft.editingId} onChange={(e) => setDraft({ ...draft, scope: e.target.value as McpScope })} aria-label={tl("Cakupan server")}>
                <option value="global">{tl("Global")}</option>
                <option value="project" disabled={!root}>{tl("Project (.alexel/mcp.json)")}</option>
              </select>
            </label>
            <label className="ag-field">
              <span>{tl("Transport")}</span>
              <select className="input select" value={draft.transport} onChange={(e) => setDraft({ ...draft, transport: e.target.value as McpTransport })} aria-label={tl("Transport MCP")}>
                <option value="stdio">stdio</option>
                <option value="http">http</option>
                <option value="sse">sse</option>
              </select>
            </label>
          </div>
          {draft.transport === "stdio" ? (
            <>
              <label className="ag-field">
                <span>{tl("Perintah")}</span>
                <input className="input mono" value={draft.command} placeholder="npx" onChange={(e) => setDraft({ ...draft, command: e.target.value })} aria-label={tl("Perintah server")} />
              </label>
              <label className="ag-field">
                <span>{tl("Argumen")}</span>
                <input className="input mono" value={draft.args} placeholder="-y @modelcontextprotocol/server-filesystem ." onChange={(e) => setDraft({ ...draft, args: e.target.value })} aria-label={tl("Argumen server")} />
              </label>
              <label className="ag-field">
                <span>{tl("Direktori kerja (opsional)")}</span>
                <input className="input mono" value={draft.cwd} placeholder={root || "/path/to/dir"} onChange={(e) => setDraft({ ...draft, cwd: e.target.value })} aria-label={tl("Direktori kerja server")} />
              </label>
              <label className="ag-field">
                <span>{tl("Environment (KEY=VALUE per baris)")}</span>
                <textarea className="input textarea mono" rows={2} value={draft.env} placeholder="API_KEY=..." onChange={(e) => setDraft({ ...draft, env: e.target.value })} aria-label={tl("Environment server")} />
              </label>
            </>
          ) : (
            <>
              <label className="ag-field">
                <span>URL</span>
                <input className="input mono" value={draft.url} placeholder="https://example.com/mcp" onChange={(e) => setDraft({ ...draft, url: e.target.value })} aria-label={lang === "en" ? "MCP URL" : "URL MCP"} />
              </label>
              <label className="ag-field">
                <span>{tl("Headers (Header: Value per baris)")}</span>
                <textarea className="input textarea mono" rows={2} value={draft.headers} placeholder="Authorization: Bearer ..." onChange={(e) => setDraft({ ...draft, headers: e.target.value })} aria-label={tl("Header HTTP")} />
              </label>
              <label className="ag-check">
                <input
                  type="checkbox"
                  checked={draft.allowLocalNetwork}
                  onChange={(e) => setDraft({ ...draft, allowLocalNetwork: e.target.checked })}
                />
                <span>{tl("Izinkan jaringan lokal privat (LAN: 10.x / 172.16.x / 192.168.x)")}</span>
              </label>
            </>
          )}
          <div className="ag-form-actions">
            <button className="btn btn-sm btn-primary" onClick={() => void saveDraft()}>
              <Check size={12} aria-hidden /> {tl("Simpan")}
            </button>
            <button className="btn btn-sm" onClick={() => setDraft(null)}>
              {tl("Batal")}
            </button>
          </div>
        </div>
      ) : subTab === "registry" ? (
        <div className="ag-subbody">
          <LiveMcpRegistryBrowser
            cwd={root}
            onInstalled={async () => {
              await reload();
              setSubTab("installed");
            }}
          />
        </div>
      ) : subTab === "offline" ? (
        <div className="ag-subbody">
          <McpGalleryAndSkillPacks
            cwd={root}
            onInstalled={async () => {
              await reload();
              setSubTab("installed");
            }}
          />
        </div>
      ) : (
        <div className="ag-subbody">
          {builtinStatus && (
            <div className="ag-card" style={{ marginBottom: 8 }}>
              <div className="ag-card-head">
                <Server size={13} aria-hidden />
                <strong className="ag-card-title">{tl("Built-in IDE MCP Server")}</strong>
                <span className="ag-badge">{builtinStatus.running ? tl("Aktif") : tl("Siaga")}</span>
              </div>
              <div className="ag-card-sub mono">
                {builtinStatus.tools} tools · {builtinStatus.resources} resources · {builtinStatus.prompts} prompts
                {builtinStatus.url ? ` · ${builtinStatus.url}` : ""}
              </div>
            </div>
          )}

          {loading ? (
            <p className="hint">{tl("Memuat…")}</p>
          ) : servers.length === 0 ? (
            <div className="ag-empty">
              <Server size={28} aria-hidden />
              <p>{tl("Belum ada server MCP. Tambahkan server stdio atau HTTP/SSE untuk memperluas tool agen.")}</p>
              <button type="button" className="btn btn-sm btn-primary" onClick={() => setSubTab("registry")}>
                <Cloud size={12} aria-hidden /> {tl("Jelajahi Registry Live")}
              </button>
            </div>
          ) : (
            <ul className="ag-card-list">
              {servers.map((srv) => {
                const k = probeKey(srv);
                const probe = probeResults[k];
                const oauthSt = oauthStatuses[k];
                const isRemote = srv.transport !== "stdio";
                return (
                  <li key={k} className={`ag-card ${srv.enabled ? "" : "is-dim"}`}>
                    <div className="ag-card-head">
                      {srv.transport === "stdio" ? <TerminalSquare size={13} aria-hidden /> : <Globe size={13} aria-hidden />}
                      <strong className="ag-card-title">{srv.name}</strong>
                      <span className="ag-badge">{srv.transport}</span>
                      <span className="ag-badge">{srv.scope === "project" ? tl("Project") : tl("Global")}</span>
                      {isRemote && srv.allowLocalNetwork && <span className="ag-badge">LAN</span>}
                      <span className="spacer" />
                      <input
                        type="checkbox"
                        checked={srv.enabled}
                        onChange={() => void toggleEnabled(srv)}
                        aria-label={tl("Aktifkan server {name}", { name: srv.name })}
                        title={srv.enabled ? tl("Nonaktifkan") : tl("Aktifkan")}
                      />
                    </div>
                    <div className="ag-card-sub mono">
                      {srv.transport === "stdio" ? `${srv.command ?? ""} ${(srv.args ?? []).join(" ")}`.trim() : srv.url}
                    </div>
                    {srv.transport === "stdio" && srv.cwd && (
                      <div className="ag-card-sub mono">cwd: {srv.cwd}</div>
                    )}
                    {isRemote && (
                      <div className="mcp-oauth-row">
                        <span className={`security-badge ${oauthSt?.connected && !oauthSt.expired ? "is-ok" : oauthSt?.expired ? "is-warn" : ""}`}>
                          <KeyRound size={10} aria-hidden />
                          {oauthSt?.connected
                            ? oauthSt.expired
                              ? tl("OAuth kedaluwarsa")
                              : oauthSt.accountLabel
                                ? `${tl("Terhubung")} (${oauthSt.accountLabel})`
                                : tl("Terhubung")
                            : tl("Belum terhubung")}
                        </span>
                        <button
                          type="button"
                          className="btn btn-xs"
                          disabled={oauthBusy === k}
                          onClick={() => void connectOAuth(srv)}
                        >
                          {oauthBusy === k ? <Loader2 size={11} className="spin" aria-hidden /> : <Link2 size={11} aria-hidden />}{" "}
                          {tl("Hubungkan Akun (OAuth)")}
                        </button>
                        {oauthSt?.connected && (
                          <button
                            type="button"
                            className="btn btn-xs"
                            disabled={oauthBusy === k}
                            onClick={() => void disconnectOAuth(srv)}
                          >
                            <Link2Off size={11} aria-hidden /> {tl("Putuskan")}
                          </button>
                        )}
                      </div>
                    )}
                    <div className="ag-card-actions">
                      <button className="btn btn-sm" onClick={() => void probeOne(srv)} disabled={probing === k}>
                        {probing === k ? <Loader2 size={11} className="spin" aria-hidden /> : <Play size={11} aria-hidden />} {tl("Uji & Lihat Tool")}
                      </button>
                      <IconButton
                        label={tl("Edit {name}", { name: srv.name })}
                        onClick={() => {
                          const envSplit = splitSecretRefs(srv.env);
                          const hdrSplit = splitSecretRefs(srv.headers);
                          setDraft({
                            editingId: srv.id,
                            id: srv.id,
                            name: srv.name,
                            scope: srv.scope === "project" ? "project" : "global",
                            transport: srv.transport,
                            command: srv.command ?? "",
                            args: formatArgs(srv.args),
                            cwd: srv.cwd ?? "",
                            env: formatKvLines(envSplit.plain, "="),
                            url: srv.url ?? "",
                            headers: formatKvLines(hdrSplit.plain, ":"),
                            enabled: srv.enabled,
                            allowLocalNetwork: Boolean(srv.allowLocalNetwork),
                            oauth: srv.oauth,
                            preservedSecretEnv: envSplit.secrets,
                            preservedSecretHeaders: hdrSplit.secrets,
                          });
                        }}
                      >
                        <Pencil size={12} />
                      </IconButton>
                      <IconButton label={tl("Hapus {name}", { name: srv.name })} onClick={() => void removeServer(srv)}>
                        <Trash2 size={12} />
                      </IconButton>
                    </div>
                    {probe && (
                      <div className={`ag-probe ${probe.ok ? "ok" : "bad"}`}>
                        {probe.ok ? (
                          <>
                            <span>{tl("{n} tool tersedia", { n: probe.tools.length })}</span>
                            {probe.tools.length > 0 && (
                              <ul className="ag-tool-list">
                                {probe.tools.map((t) => (
                                  <li key={t.name} className="ag-tool-row">
                                    <span className="ag-tool-info">
                                      <code>{t.name}</code>
                                      {t.description && <span> — {t.description}</span>}
                                    </span>
                                    <button
                                      type="button"
                                      className="btn btn-sm"
                                      onClick={() => selectPlaygroundTool({ key: `${srv.id}::${t.name}`, serverId: srv.id, serverName: srv.name, tool: t })}
                                      title={tl("Uji tool di Playground")}
                                    >
                                      <FlaskConical size={11} aria-hidden /> {tl("Uji")}
                                    </button>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </>
                        ) : (
                          <span>{probe.error || tl("Gagal terhubung")}</span>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          {servers.some((s) => s.enabled) && (
            <div className="ag-discover">
              <button className="btn btn-sm" onClick={() => void discoverAll()} disabled={discovering}>
                {discovering ? <Loader2 size={12} className="spin" aria-hidden /> : <Wrench size={12} aria-hidden />} {tl("Temukan semua tool aktif")}
              </button>
              {allTools && (
                <div className="ag-discover-res">
                  <span>{tl("Total {n} tool aktif ditemukan.", { n: allTools.tools.length })}</span>
                  {allTools.errors.map((er) => (
                    <div key={er.serverId} className="tone-danger-fg small">
                      {er.serverId}: {er.error}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {availableTools.length > 0 && selectedPgTool && (
            <section className="ag-playground" aria-label={tl("MCP Tool Playground")}>
              <div className="ag-playground-head">
                <FlaskConical size={13} aria-hidden />
                <strong>{tl("MCP Tool Playground")}</strong>
                <span className="spacer" />
                <IconButton
                  label={tl("Reset argumen dari skema")}
                  onClick={() => {
                    setPgArgs(schemaToTemplate(selectedPgTool.tool.inputSchema));
                    setPgRes(null);
                  }}
                >
                  <RotateCcw size={12} />
                </IconButton>
              </div>
              <label className="ag-field">
                <span>{tl("Pilih tool")}</span>
                <select
                  className="input select"
                  value={selectedPgTool.key}
                  onChange={(e) => {
                    const hit = availableTools.find((t) => t.key === e.target.value);
                    if (hit) selectPlaygroundTool(hit);
                  }}
                  aria-label={tl("Pilih tool MCP")}
                >
                  {availableTools.map((it) => (
                    <option key={it.key} value={it.key}>
                      {it.serverName} · {it.tool.name}
                    </option>
                  ))}
                </select>
              </label>
              {selectedPgTool.tool.description && (
                <div className="hint small">{selectedPgTool.tool.description}</div>
              )}
              <label className="ag-field">
                <span>{tl("Argumen JSON")}</span>
                <textarea
                  className="input textarea mono"
                  rows={5}
                  value={pgArgs}
                  onChange={(e) => setPgArgs(e.target.value)}
                  spellCheck={false}
                  aria-label={tl("Argumen JSON tool MCP")}
                />
              </label>
              {pgJsonError && <div className="tone-danger-fg small">{pgJsonError}</div>}
              <div className="ag-form-actions">
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => void runPlaygroundTool()}
                  disabled={pgRunning || !!pgJsonError}
                >
                  {pgRunning ? <Loader2 size={12} className="spin" aria-hidden /> : <Play size={12} aria-hidden />} {tl("Jalankan Tool")}
                </button>
                {pgRes && (
                  <>
                    <span className="hint small">{pgRes.ms} ms</span>
                    <span className="spacer" />
                    <IconButton
                      label={tl("Salin hasil")}
                      onClick={() => {
                        void navigator.clipboard.writeText(pgRes.text);
                        setPgCopied(true);
                        setTimeout(() => setPgCopied(false), 1200);
                      }}
                    >
                      {pgCopied ? <Check size={12} /> : <Copy size={12} />}
                    </IconButton>
                  </>
                )}
              </div>
              {pgRes && (
                <pre className={`ag-playground-res selectable ${pgRes.isError ? "is-error" : ""}`}>
                  {pgRes.text}
                </pre>
              )}
            </section>
          )}
          <section className="ag-playground" aria-label={tl("MCP Resources & Prompts")}>
            <div className="ag-playground-head mcp-caps-head">
              <span className="mcp-caps-title">
                <BookOpen size={13} aria-hidden />
                <strong>{tl("MCP Resources & Prompts")}</strong>
              </span>
              <button type="button" className="btn btn-xs mcp-caps-btn" disabled={loadingCaps} onClick={() => void discoverFullMcp()}>
                {loadingCaps ? <Loader2 size={11} className="spin" aria-hidden /> : <RefreshCw size={11} aria-hidden />} {tl("Muat Resources & Prompts")}
              </button>
            </div>
            {resources.length > 0 && (
              <ul className="ag-tool-list">
                {resources.map((r) => (
                  <li key={`${r.serverId}:${r.resource.uri}`} className="ag-tool-row">
                    <span className="ag-tool-info">
                      <FileText size={11} aria-hidden /> <code>{r.resource.name || r.resource.uri}</code>
                      <span className="hint"> ({r.serverName})</span>
                    </span>
                    <button type="button" className="btn btn-xs" onClick={() => void readResource(r.serverId, r.resource.uri)}>
                      {tl("Baca")}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {resourcePreview && (
              <pre className="ag-playground-res selectable">
                {`${resourcePreview.uri}\n\n${resourcePreview.text}`}
              </pre>
            )}
            {prompts.length > 0 && (
              <ul className="ag-tool-list">
                {prompts.map((p) => (
                  <li key={`${p.serverId}:${p.prompt.name}`} className="ag-tool-row">
                    <span className="ag-tool-info">
                      <MessageSquareText size={11} aria-hidden /> <code>{p.prompt.name}</code>
                      {p.prompt.description && <span> — {p.prompt.description}</span>}
                    </span>
                    <button type="button" className="btn btn-xs" onClick={() => void runPromptTemplate(p.serverId, p.prompt)}>
                      {tl("Jalankan")}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {promptPreview && (
              <pre className="ag-playground-res selectable">
                {`/${promptPreview.name}\n\n${promptPreview.text}`}
              </pre>
            )}
          </section>
        </div>
      )}
    </div>
  );
}

function McpGalleryAndSkillPacks({ cwd, onInstalled }: { cwd: string | null | undefined; onInstalled: () => Promise<void> }) {
  const [packSource, setPackSource] = useState("");
  const [packPreview, setPackPreview] = useState<{ files: { rel: string; sha256: string }[]; warnings: string[] } | null>(null);
  const [installingId, setInstallingId] = useState<string | null>(null);

  const installGallery = async (item: (typeof MCP_GALLERY)[number]) => {
    const ok = await confirmDialog(
      tl("Pasang MCP {name}?", { name: item.name }),
      tl("Server MCP `{cmd}` akan ditambahkan ke konfigurasi global.", { cmd: [item.command, ...(item.args ?? [])].join(" ") }),
      tl("Pasang")
    );
    if (!ok) return;
    setInstallingId(item.id);
    try {
      const secretEnv: Record<string, string> = {};
      for (const f of item.envFields) {
        if (f.secret) {
          const val = await promptDialog(`${item.name} — ${f.label}`, {
            message: f.key,
            placeholder: f.placeholder ?? f.key,
            password: true,
            okLabel: tl("Simpan"),
            validate: (v) => (f.required && !v.trim() ? tl("{label} wajib diisi.", { label: f.label }) : null),
          });
          if (val === null) {
            setInstallingId(null);
            return;
          }
          if (val.trim()) secretEnv[f.key] = val.trim();
        }
      }
      await api.mcpGalleryInstall(cwd, {
        id: item.id,
        name: item.name,
        transport: item.transport,
        scope: "global",
        command: item.command,
        args: item.args,
        url: item.url,
        secretEnv,
      });
      await onInstalled();
      toast(tl("MCP {name} berhasil dipasang.", { name: item.name }), "success");
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setInstallingId(null);
    }
  };

  return (
    <div className="ag-gallery-section">
      <div className="ag-card-head">
        <strong className="ag-section-title">{tl("Katalog Offline Bawaan")}</strong>
        <span className="ag-badge">{tl("Fallback Offline")}</span>
      </div>
      <p className="hint small">
        {tl("Katalog terkurasi bawaan untuk mode offline. Untuk daftar terbaru dan lengkap, gunakan tab Registry Live.")}
      </p>
      <div className="ag-gallery-grid">
        {MCP_GALLERY.map((item) => (
          <div key={item.id} className="ag-gallery-card">
            <div className="ag-gallery-head">
              <strong>{item.name}</strong>
              <button
                type="button"
                className="btn btn-xs"
                disabled={installingId === item.id}
                onClick={() => void installGallery(item)}
              >
                {installingId === item.id ? tl("Memasang…") : tl("Pasang")}
              </button>
            </div>
            <span className="hint">{tl(item.description)}</span>
          </div>
        ))}
      </div>

      <strong className="ag-section-title">{tl("Skill Pack Manager")}</strong>
      <div className="ag-skill-pack-form">
        <input
          className="input"
          aria-label={tl("Sumber Skill Pack (owner/repo atau folder lokal)")}
          placeholder={tl("owner/repo atau /path/to/pack")}
          value={packSource}
          onChange={(e) => setPackSource(e.target.value)}
        />
        <div className="ag-skill-pack-actions">
          <button
            type="button"
            className="btn btn-xs"
            disabled={!packSource.trim()}
            onClick={() => void api.skillPackPreview(packSource).then(setPackPreview).catch((e) => toast(errMsg(e), "error"))}
          >
            {tl("Pratinjau")}
          </button>
          <button
            type="button"
            className="btn btn-xs btn-claude"
            disabled={!packSource.trim()}
            onClick={() =>
              void api
                .skillPackInstall(packSource, { scope: "global", root: cwd })
                .then((r) => {
                  setPackPreview(null);
                  setPackSource("");
                  toast(tl("{n} skill berhasil dipasang.", { n: r.installed }), "success");
                })
                .catch((e) => toast(errMsg(e), "error"))
            }
          >
            {tl("Pasang Global")}
          </button>
          {cwd && (
            <button
              type="button"
              className="btn btn-xs"
              disabled={!packSource.trim()}
              onClick={() =>
                void api
                  .skillPackInstall(packSource, { scope: "project", root: cwd })
                  .then((r) => {
                    setPackPreview(null);
                    setPackSource("");
                    toast(tl("{n} skill berhasil dipasang.", { n: r.installed }), "success");
                  })
                  .catch((e) => toast(errMsg(e), "error"))
              }
            >
              {tl("Pasang Proyek")}
            </button>
          )}
        </div>
      </div>
      {packPreview && (
        <div className="ag-pack-preview">
          <div className="hint small">
            {packPreview.files.map((f) => `${f.rel} (${f.sha256.slice(0, 10)}…)`).join(", ") || tl("(tidak ada berkas)")}
          </div>
          {packPreview.warnings.length > 0 && (
            <div className="security-banner">
              <span>{packPreview.warnings.join(" · ")}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
