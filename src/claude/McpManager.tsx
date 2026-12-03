import { ArrowLeft, Check, Globe, Loader2, Pencil, Play, Plus, RefreshCw, Server, TerminalSquare, Trash2, Wrench } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { IconButton } from "../components/ui";
import { tl } from "../i18n";
import { errMsg } from "../lib/ipc";
import { confirmDialog, toast, useStore } from "../state/store";
import {
  isUnwiredIpcError,
  mcpListTools,
  mcpLoad,
  mcpProbe,
  mcpSaveGlobal,
  mcpSaveProject,
  type DiscoveredMcpTool,
  type McpProbeResult,
  type McpScope,
  type McpServerConfig,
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

export function McpManager({ onClose }: { onClose: () => void }) {
  const root = useStore((s) => s.root);
  const [servers, setServers] = useState<McpServerConfig[]>([]);
  const [loading, setLoading] = useState(true);
  const [unwired, setUnwired] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [probing, setProbing] = useState<string | null>(null);
  const [probeResults, setProbeResults] = useState<Record<string, McpProbeResult>>({});
  const [allTools, setAllTools] = useState<{ tools: DiscoveredMcpTool[]; errors: { serverId: string; error: string }[] } | null>(null);
  const [discovering, setDiscovering] = useState(false);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const list = await mcpLoad(root);
      setServers(list);
      setUnwired(false);
    } catch (e) {
      if (isUnwiredIpcError(e)) setUnwired(true);
      else toast(errMsg(e), "error");
    } finally {
      setLoading(false);
    }
  }, [root]);

  useEffect(() => {
    void reload();
  }, [reload]);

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
    setProbing(srv.id);
    try {
      const res = await mcpProbe(srv, root);
      setProbeResults((cur) => ({ ...cur, [srv.id]: res }));
    } catch (e) {
      setProbeResults((cur) => ({ ...cur, [srv.id]: { ok: false, tools: [], error: errMsg(e) } }));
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
            env: parseKvLines(draft.env, "="),
          }
        : {
            id,
            name: draft.name.trim() || id,
            transport: draft.transport,
            enabled: draft.enabled,
            scope: draft.scope,
            url: draft.url.trim(),
            headers: parseKvLines(draft.headers, ":"),
          };

    const filtered = servers.filter((s) => !((s.id === (draft.editingId ?? id)) && (s.scope ?? "global") === draft.scope));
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
                <span>{tl("Environment (KEY=VALUE per baris)")}</span>
                <textarea className="input mono" rows={2} value={draft.env} placeholder="API_KEY=..." onChange={(e) => setDraft({ ...draft, env: e.target.value })} aria-label={tl("Environment server")} />
              </label>
            </>
          ) : (
            <>
              <label className="ag-field">
                <span>URL</span>
                <input className="input mono" value={draft.url} placeholder="https://example.com/mcp" onChange={(e) => setDraft({ ...draft, url: e.target.value })} aria-label="URL MCP" />
              </label>
              <label className="ag-field">
                <span>{tl("Headers (Header: Value per baris)")}</span>
                <textarea className="input mono" rows={2} value={draft.headers} placeholder="Authorization: Bearer ..." onChange={(e) => setDraft({ ...draft, headers: e.target.value })} aria-label={tl("Header HTTP")} />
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
                const probe = probeResults[srv.id];
                return (
                  <li key={`${srv.scope ?? "global"}:${srv.id}`} className={`ag-card ${srv.enabled ? "" : "is-dim"}`}>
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
                    <div className="ag-card-actions">
                      <button className="btn btn-sm" onClick={() => void probeOne(srv)} disabled={probing === srv.id}>
                        {probing === srv.id ? <Loader2 size={11} className="spin" aria-hidden /> : <Play size={11} aria-hidden />} {tl("Uji & Lihat Tool")}
                      </button>
                      <IconButton
                        label={tl("Edit {name}", { name: srv.name })}
                        onClick={() =>
                          setDraft({
                            editingId: srv.id,
                            id: srv.id,
                            name: srv.name,
                            scope: srv.scope === "project" ? "project" : "global",
                            transport: srv.transport,
                            command: srv.command ?? "",
                            args: formatArgs(srv.args),
                            cwd: srv.cwd ?? "",
                            env: formatKvLines(srv.env, "="),
                            url: srv.url ?? "",
                            headers: formatKvLines(srv.headers, ":"),
                            enabled: srv.enabled,
                          })
                        }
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
                                  <li key={t.name}>
                                    <code>{t.name}</code>
                                    {t.description && <span> — {t.description}</span>}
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
        </div>
      )}
    </div>
  );
}
