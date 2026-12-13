import { ArrowLeft, BookOpen, Check, Copy, FileText, FlaskConical, Globe, Loader2, MessageSquareText, Pencil, Play, Plus, RefreshCw, RotateCcw, Server, TerminalSquare, Trash2, Wrench } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { IconButton } from "../components/ui";
import { lang, tl } from "../i18n";
import { api, errMsg } from "../lib/ipc";
import { MCP_GALLERY } from "../agents/mcpGallery";
import { confirmDialog, promptDialog, toast, useStore } from "../state/store";
import {
  isUnwiredIpcError,
  mcpCallTool,
  mcpListTools,
  mcpLoad,
  mcpProbe,
  mcpSaveGlobal,
  mcpSaveProject,
  type DiscoveredMcpTool,
  type McpProbeResult,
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
});

interface PlaygroundTool {
  key: string;
  serverId: string;
  serverName: string;
  tool: McpToolDef;
}

export function McpManager({ onClose, cwd }: { onClose: () => void; cwd?: string }) {
  const storeRoot = useStore((s) => s.root);
  const root = cwd || storeRoot;
  const [servers, setServers] = useState<McpServerConfig[]>([]);
  const [loading, setLoading] = useState(true);
  const [unwired, setUnwired] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [probing, setProbing] = useState<string | null>(null);
  const [probeResults, setProbeResults] = useState<Record<string, McpProbeResult>>({});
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
    } catch (e) {
      if (isUnwiredIpcError(e)) setUnwired(true);
      else toast(errMsg(e), "error");
    } finally {
      setLoading(false);
    }
  }, [root]);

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

  return (
    <div className="ag-subpanel">
      <div className="ag-subhead">
        <IconButton label={tl("Kembali ke percakapan")} onClick={onClose}>
          <ArrowLeft size={14} />
        </IconButton>
        <Server size={14} aria-hidden />
        <strong>{tl("MCP Servers")}</strong>
        <span className="spacer" />
        <IconButton label={tl("Muat ulang")} onClick={() => void reload()}>
          <RefreshCw size={13} />
        </IconButton>
        <button className="btn btn-sm btn-primary" onClick={() => setDraft(emptyDraft(root ? "project" : "global"))}>
          <Plus size={12} aria-hidden /> {tl("Tambah")}
        </button>
      </div>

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
            </div>
          ) : (
            <ul className="ag-card-list">
              {servers.map((srv) => {
                const k = probeKey(srv);
                const probe = probeResults[k];
                return (
                  <li key={k} className={`ag-card ${srv.enabled ? "" : "is-dim"}`}>
                    <div className="ag-card-head">
                      {srv.transport === "stdio" ? <TerminalSquare size={13} aria-hidden /> : <Globe size={13} aria-hidden />}
                      <strong className="ag-card-title">{srv.name}</strong>
                      <span className="ag-badge">{srv.transport}</span>
                      <span className="ag-badge">{srv.scope === "project" ? tl("Project") : tl("Global")}</span>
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
            <div className="ag-playground-head">
              <BookOpen size={13} aria-hidden />
              <strong>{tl("MCP Resources & Prompts")}</strong>
              <span className="spacer" />
              <button type="button" className="btn btn-xs" disabled={loadingCaps} onClick={() => void discoverFullMcp()}>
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

          <McpGalleryAndSkillPacks cwd={cwd} onInstalled={reload} />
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
      <strong className="ag-section-title">{tl("Galeri MCP 1-Klik")}</strong>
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
