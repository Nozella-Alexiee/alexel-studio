import { Boxes, CheckCircle2, Code2, FolderCheck, Globe, KeyRound, Link2Off, Lock, Plus, RefreshCw, Server, Shield, ShieldAlert, ShieldCheck, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { isFolderTrusted, trustFolders } from "../app/workspaceTrust";
import * as A from "../app/actions";
import { persistSettings } from "../app/persist";
import {
  agentPluginRemove,
  agentPluginsList,
  agentSkillsListDetailed,
  mcpOAuthDisconnect,
  mcpOAuthStatus,
  type AgentSkillEntry,
  type InstalledAgentPlugin,
  type McpOAuthStatus,
  type McpServerConfig,
} from "../claude/agentIpc";
import { useFocusTrap } from "../components/Overlays";
import { tl } from "../i18n";
import { api, errMsg, pickFolder, type SecurityAuditEntry, type SecurityStatus } from "../lib/ipc";
import { getState, setState, toast, useStore } from "../state/store";

type TabId = "workspace" | "extensions" | "mcp" | "audit";
const ALL_CAPS = ["filesystem", "network", "terminal", "env"] as const;
type ExtCap = (typeof ALL_CAPS)[number];

export function SecurityCenter() {
  const open = useStore((s) => s.securityCenterOpen);
  const root = useStore((s) => s.root);
  const restricted = useStore((s) => s.restricted);
  const trustedFolders = useStore((s) => s.settings.trustedFolders);
  const trustedExts = useStore((s) => s.settings.trustedExts);
  const extCapabilities = useStore((s) => s.settings.extCapabilities);
  const extNetworkAllowlist = useStore((s) => s.settings.extNetworkAllowlist ?? {});

  const [tab, setTab] = useState<TabId>("workspace");
  const [status, setStatus] = useState<SecurityStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [capBusy, setCapBusy] = useState<Record<string, boolean>>({});
  const capBusyRef = useRef<Set<string>>(new Set());
  const [domainDraft, setDomainDraft] = useState<Record<string, string>>({});
  const [mcpOAuthList, setMcpOAuthList] = useState<{ server: McpServerConfig; status: McpOAuthStatus }[]>([]);
  const [plugins, setPlugins] = useState<InstalledAgentPlugin[]>([]);
  const [scriptSkills, setScriptSkills] = useState<AgentSkillEntry[]>([]);
  const [auditFilter, setAuditFilter] = useState<"all" | SecurityAuditEntry["category"]>("all");
  const box = useRef<HTMLDivElement>(null);

  const close = useCallback(() => setState({ securityCenterOpen: false }), []);
  useFocusTrap(box, close, open);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      await persistSettings(true);
      const curRoot = getState().root;
      const [data, plugRes, skillsRes] = await Promise.all([
        api.securityStatus(curRoot),
        agentPluginsList(curRoot).catch(() => ({ items: [] as InstalledAgentPlugin[] })),
        agentSkillsListDetailed(curRoot).catch(() => ({ items: [] as AgentSkillEntry[], projectTrusted: false })),
      ]);
      setStatus(data);
      setPlugins(plugRes.items);
      setScriptSkills(skillsRes.items.filter((sk) => Boolean(sk.hasScripts || (sk.scripts && sk.scripts.length > 0))));

      // Periksa status OAuth 2.1 lokal (Keychain) untuk semua server MCP remote
      const allMcp: McpServerConfig[] = [
        ...(data.mcp.global ?? []).map((s) => ({ ...(s as unknown as McpServerConfig), scope: "global" as const })),
        ...(data.mcp.project ?? []).map((s) => ({ ...(s as unknown as McpServerConfig), scope: "project" as const })),
      ].filter((s) => s && s.transport && s.transport !== "stdio");
      const oauthEntries = await Promise.all(
        allMcp.map(async (srv) => {
          try {
            const st = await mcpOAuthStatus(srv);
            return st.connected ? { server: srv, status: st } : null;
          } catch {
            return null;
          }
        })
      );
      setMcpOAuthList(oauthEntries.filter((x): x is { server: McpServerConfig; status: McpOAuthStatus } => x !== null));
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) void refresh();
  }, [open, refresh]);

  if (!open) return null;

  const isTrustedRoot = !!root && isFolderTrusted(root, trustedFolders);

  const addTrustedFolder = async () => {
    const picked = await pickFolder();
    if (!picked) return;
    trustFolders([picked]);
    await refresh();
  };

  const revokeTrustedFolder = async (folder: string) => {
    const next = trustedFolders.filter((f) => f !== folder);
    A.updateSettings({ trustedFolders: next });
    await A.whenSettingsSynced();
    await api.securityAuditRecord({ category: "trust", action: "revoke_workspace", target: folder, decision: "revoked" }).catch(() => {});
    await refresh();
  };

  const toggleExtensionTrust = async (extId: string, grant: boolean) => {
    const next = grant
      ? [...trustedExts, ...(trustedExts.some((id) => id.toLowerCase() === extId.toLowerCase()) ? [] : [extId])]
      : trustedExts.filter((id) => id.toLowerCase() !== extId.toLowerCase());
    A.updateSettings({ trustedExts: next });
    await A.whenSettingsSynced();
    await api.securityAuditRecord({
      category: "extension",
      action: grant ? "grant_extension_trust" : "revoke_extension_trust",
      target: extId,
      decision: grant ? "allowed" : "revoked",
    }).catch(() => {});
    await refresh();
  };

  const toggleExtCapability = async (extId: string, cap: ExtCap, fallbackCaps?: ExtCap[]) => {
    const key = extId.toLowerCase();
    if (capBusyRef.current.has(key)) return;
    capBusyRef.current.add(key);
    setCapBusy((b) => ({ ...b, [key]: true }));
    try {
      const prevMap = getState().settings.extCapabilities ?? {};
      const curCaps: ExtCap[] = prevMap[key] ?? fallbackCaps ?? [...ALL_CAPS];
      const hasCap = curCaps.includes(cap);
      const nextCaps: ExtCap[] = hasCap ? curCaps.filter((c) => c !== cap) : [...curCaps, cap];
      const nextMap = { ...prevMap, [key]: nextCaps };
      A.updateSettings({ extCapabilities: nextMap });
      await persistSettings(true);
      try {
        await api.exthostUpdateCapabilities(extId, nextMap, cap, !hasCap);
      } catch (e) {
        A.updateSettings({ extCapabilities: prevMap });
        await persistSettings(true);
        toast(errMsg(e), "error");
        return;
      }
      await refresh();
    } finally {
      capBusyRef.current.delete(key);
      setCapBusy((b) => {
        const next = { ...b };
        delete next[key];
        return next;
      });
    }
  };

  const toggleMcpEnabled = async (scope: "global" | "project", index: number) => {
    if (!status) return;
    try {
      const list = [...(scope === "global" ? status.mcp.global : status.mcp.project)];
      const cur = list[index];
      if (!cur) return;
      list[index] = { ...cur, enabled: !cur.enabled };
      if (scope === "global") await api.mcpSaveGlobal(list);
      else if (root) await api.mcpSaveProject(root, list);
      await refresh();
    } catch (e) {
      toast(errMsg(e), "error");
    }
  };

  const moveMcpScope = async (from: "global" | "project", index: number) => {
    if (!status || !root || !isTrustedRoot) {
      toast(tl("Workspace aktif harus dipercaya untuk mengubah cakupan MCP proyek."), "error");
      return;
    }
    try {
      const globalList = [...status.mcp.global];
      const projectList = [...status.mcp.project];
      let movedId = "mcp";
      if (from === "global") {
        const [item] = globalList.splice(index, 1);
        if (!item) return;
        movedId = String(item.id ?? "mcp");
        projectList.push({ ...item, scope: "project" });
      } else {
        const [item] = projectList.splice(index, 1);
        if (!item) return;
        movedId = String(item.id ?? "mcp");
        globalList.push({ ...item, scope: "global" });
      }
      await api.mcpSaveGlobal(globalList);
      await api.mcpSaveProject(root, projectList);
      await api.securityAuditRecord({
        category: "mcp",
        action: "move_mcp_scope",
        target: movedId,
        decision: "allowed",
        detail: from === "global" ? "global -> project" : "project -> global",
      }).catch(() => {});
      await refresh();
    } catch (e) {
      toast(errMsg(e), "error");
    }
  };

  const clearAudit = async () => {
    try {
      await api.securityAuditClear();
      await refresh();
    } catch (e) {
      toast(errMsg(e), "error");
    }
  };

  const addAllowDomain = async (extId: string) => {
    const key = extId.toLowerCase();
    const raw = (domainDraft[key] ?? "").trim().toLowerCase().replace(/^https?:\/\//, "").split("/")[0];
    if (!raw || !/^[a-z0-9*.-]{1,253}$/.test(raw)) {
      toast(tl("Masukkan domain valid (mis. api.github.com atau *.example.com)."), "error");
      return;
    }
    const prev = getState().settings.extNetworkAllowlist ?? {};
    const cur = prev[key] ?? [];
    if (cur.includes(raw)) return;
    const next = { ...prev, [key]: [...cur, raw] };
    A.updateSettings({ extNetworkAllowlist: next });
    await persistSettings(true);
    await api.exthostUpdateCapabilities(extId, getState().settings.extCapabilities ?? {}, "network", true).catch(() => {});
    setDomainDraft((d) => ({ ...d, [key]: "" }));
    await api.securityAuditRecord({
      category: "extension",
      action: "allow_network_domain",
      target: extId,
      decision: "allowed",
      detail: raw,
    }).catch(() => {});
  };

  const removeAllowDomain = async (extId: string, domain: string) => {
    const key = extId.toLowerCase();
    const prev = getState().settings.extNetworkAllowlist ?? {};
    const remaining = (prev[key] ?? []).filter((d) => d !== domain);
    const next = { ...prev };
    if (remaining.length) next[key] = remaining;
    else delete next[key];
    A.updateSettings({ extNetworkAllowlist: next });
    await persistSettings(true);
    await api.exthostUpdateCapabilities(extId, getState().settings.extCapabilities ?? {}, "network", false).catch(() => {});
    await api.securityAuditRecord({
      category: "extension",
      action: "revoke_network_domain",
      target: extId,
      decision: "revoked",
      detail: domain,
    }).catch(() => {});
  };

  const revokeMcpOAuth = async (srv: McpServerConfig) => {
    try {
      const scope = srv.scope ?? "global";
      await (scope === "project" && root ? mcpOAuthDisconnect(srv.id, scope, root) : mcpOAuthDisconnect(srv.id, scope));
      await api.securityAuditRecord({
        category: "mcp",
        action: "revoke_mcp_oauth",
        target: srv.id,
        decision: "revoked",
      }).catch(() => {});
      await refresh();
      toast(tl("Token OAuth untuk {name} diputuskan.", { name: srv.name }), "info");
    } catch (e) {
      toast(errMsg(e), "error");
    }
  };

  const removeInstalledPlugin = async (p: InstalledAgentPlugin) => {
    try {
      await agentPluginRemove(p.id, { scope: p.scope, root });
      await api.securityAuditRecord({
        category: "agent",
        action: "remove_agent_plugin",
        target: p.id,
        decision: "revoked",
      }).catch(() => {});
      await refresh();
    } catch (e) {
      toast(errMsg(e), "error");
    }
  };

  const extraTrustedExts = trustedExts.filter((id) => !(status?.installedCodeExts ?? []).some((e) => e.id.toLowerCase() === id.toLowerCase()));
  const filteredAudit = (status?.auditLog ?? []).filter((e) => auditFilter === "all" || e.category === auditFilter);

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="dialog security-dialog" role="dialog" aria-modal="true" aria-labelledby="sec-title" ref={box}>
        <div className="security-head">
          <h2 id="sec-title" className="dialog-title">
            <ShieldCheck size={16} aria-hidden />
            {tl("Pusat Keamanan & Kepercayaan")}
          </h2>
          <div className="security-head-actions">
            <button type="button" className="icon-btn" onClick={() => void refresh()} aria-label={tl("Muat ulang")} title={tl("Muat ulang")} disabled={loading}>
              <RefreshCw size={14} className={loading ? "spin" : ""} aria-hidden />
            </button>
            <button type="button" className="icon-btn" onClick={close} aria-label={tl("Tutup")} title={tl("Tutup")}>
              <X size={15} aria-hidden />
            </button>
          </div>
        </div>

        <div className="security-tabs" role="tablist" aria-label={tl("Kategori keamanan")}>
          <button type="button" role="tab" aria-selected={tab === "workspace"} className={`security-tab ${tab === "workspace" ? "is-active" : ""}`} onClick={() => setTab("workspace")}>
            <FolderCheck size={13} aria-hidden /> {tl("Workspace")} ({trustedFolders.length})
          </button>
          <button type="button" role="tab" aria-selected={tab === "extensions"} className={`security-tab ${tab === "extensions" ? "is-active" : ""}`} onClick={() => setTab("extensions")}>
            <Shield size={13} aria-hidden /> {tl("Ekstensi")} ({trustedExts.length})
          </button>
          <button type="button" role="tab" aria-selected={tab === "mcp"} className={`security-tab ${tab === "mcp" ? "is-active" : ""}`} onClick={() => setTab("mcp")}>
            <Server size={13} aria-hidden /> {tl("Server MCP")} ({(status?.mcp.global.length ?? 0) + (status?.mcp.project.length ?? 0)})
          </button>
          <button type="button" role="tab" aria-selected={tab === "audit"} className={`security-tab ${tab === "audit" ? "is-active" : ""}`} onClick={() => setTab("audit")}>
            <Lock size={13} aria-hidden /> {tl("Integritas & Audit")}
          </button>
        </div>

        <div className="security-body">
          {tab === "workspace" && (
            <div className="security-pane">
              <div className="security-card">
                <div className="security-card-row">
                  <div>
                    <div className="security-label">{tl("Workspace aktif")}</div>
                    <div className="mono security-path">{root ?? tl("Belum ada folder terbuka")}</div>
                  </div>
                  {root && (
                    <span className={`security-badge ${restricted ? "is-warn" : isTrustedRoot ? "is-ok" : ""}`}>
                      {restricted ? <ShieldAlert size={12} aria-hidden /> : <CheckCircle2 size={12} aria-hidden />}
                      {restricted ? tl("Mode terbatas") : isTrustedRoot ? tl("Dipercaya") : tl("Aman (tanpa skrip otomatis)")}
                    </span>
                  )}
                </div>
                {root && !isTrustedRoot && (
                  <div className="security-card-actions">
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => { trustFolders([root]); void refresh(); }}>
                      {tl("Percayai workspace ini")}
                    </button>
                  </div>
                )}
              </div>

              <div className="security-toolbar">
                <span className="hint">{tl("Folder terpercaya mengizinkan task folder, server MCP proyek, dan ekstensi berkode.")}</span>
                <button type="button" className="btn btn-sm" onClick={() => void addTrustedFolder()}>
                  {tl("+ Percayai Folder…")}
                </button>
              </div>

              <div className="security-list">
                {trustedFolders.length === 0 ? (
                  <p className="hint">{tl("Belum ada folder terpercaya.")}</p>
                ) : (
                  trustedFolders.map((folder) => (
                    <div key={folder} className="security-row">
                      <span className="mono security-path">{folder}</span>
                      <button type="button" className="btn btn-sm" onClick={() => void revokeTrustedFolder(folder)}>
                        {tl("Cabut")}
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {tab === "extensions" && (
            <div className="security-pane">
              <p className="hint">{tl("Ekstensi berkode berjalan di proses host terisolasi dan memerlukan kepercayaan eksplisit sebelum diaktifkan.")}</p>
              <div className="security-list">
                {(status?.installedCodeExts ?? []).map((ext) => {
                  const granted = trustedExts.some((id) => id.toLowerCase() === ext.id.toLowerCase());
                  const extKey = ext.id.toLowerCase();
                  const caps = extCapabilities?.[extKey] ?? ext.capabilities ?? ALL_CAPS;
                  const domains = extNetworkAllowlist[extKey] ?? [];
                  return (
                    <div key={ext.id} className="security-card">
                      <div className="security-row" style={{ border: "none", padding: 0, background: "transparent" }}>
                        <div>
                          <div className="security-label">
                            {ext.name} <span className="hint mono">v{ext.version}</span>
                          </div>
                          <div className="hint mono">{ext.id}</div>
                        </div>
                        <div style={{ display: "flex", gap: 4, alignItems: "center", flexWrap: "wrap" }}>
                          {granted &&
                            ALL_CAPS.map((cap) => {
                              const hasCap = caps.includes(cap);
                              const label = cap === "filesystem" ? "FS" : cap === "network" ? "Net" : cap === "terminal" ? "Term" : "Env";
                              return (
                                <button
                                  key={cap}
                                  type="button"
                                  className={`chip ${hasCap ? "is-on" : ""}`}
                                  title={`${cap}: ${hasCap ? tl("diizinkan") : tl("diblokir")}`}
                                  disabled={Boolean(capBusy[extKey])}
                                  onClick={() => void toggleExtCapability(ext.id, cap, ext.capabilities)}
                                >
                                  {label}
                                </button>
                              );
                            })}
                          <button type="button" className={`btn btn-sm ${granted ? "" : "btn-primary"}`} onClick={() => void toggleExtensionTrust(ext.id, !granted)}>
                            {granted ? tl("Cabut kepercayaan") : tl("Percayai")}
                          </button>
                        </div>
                      </div>
                      {granted && caps.includes("network") && (
                        <div className="sec-allow-box">
                          <div className="hint small">
                            <Globe size={11} aria-hidden /> {tl("Allowlist domain jaringan (kosong = semua domain diizinkan)")}
                          </div>
                          {domains.length > 0 && (
                            <div className="sec-allow-tags">
                              {domains.map((dom) => (
                                <span key={dom} className="security-badge">
                                  <span className="mono">{dom}</span>
                                  <button
                                    type="button"
                                    className="ag-tab-close"
                                    aria-label={tl("Hapus domain {domain}", { domain: dom })}
                                    onClick={() => void removeAllowDomain(ext.id, dom)}
                                  >
                                    <X size={10} />
                                  </button>
                                </span>
                              ))}
                            </div>
                          )}
                          <div className="sec-allow-add">
                            <input
                              className="input mono"
                              placeholder="api.github.com"
                              value={domainDraft[extKey] ?? ""}
                              onChange={(e) => setDomainDraft((d) => ({ ...d, [extKey]: e.target.value }))}
                              aria-label={tl("Tambah domain jaringan untuk {name}", { name: ext.name })}
                            />
                            <button type="button" className="btn btn-xs" onClick={() => void addAllowDomain(ext.id)}>
                              <Plus size={11} aria-hidden /> {tl("Tambah")}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
                {extraTrustedExts.map((id) => (
                  <div key={id} className="security-row">
                    <div>
                      <div className="security-label mono">{id}</div>
                      <div className="hint">{tl("Dipercaya di pengaturan (belum terpasang)")}</div>
                    </div>
                    <button type="button" className="btn btn-sm" onClick={() => void toggleExtensionTrust(id, false)}>
                      {tl("Cabut kepercayaan")}
                    </button>
                  </div>
                ))}
                {(status?.installedCodeExts.length ?? 0) === 0 && extraTrustedExts.length === 0 && (
                  <p className="hint">{tl("Tidak ada ekstensi berkode yang terpasang atau dipercaya.")}</p>
                )}
              </div>

              <div className="security-subtitle">
                <Boxes size={13} aria-hidden /> {tl("Agent Plugins & Status Persetujuan Skrip")}
              </div>
              <div className="security-list">
                {plugins.length === 0 && scriptSkills.length === 0 ? (
                  <p className="hint">{tl("Tidak ada Agent Plugin terpasang atau skill berskrip aktif.")}</p>
                ) : (
                  <>
                    {plugins.map((p) => (
                      <div key={`plg-${p.scope}-${p.id}`} className="security-row">
                        <div>
                          <div className="security-label">
                            {p.name} <span className="ag-badge">{p.scope}</span>
                          </div>
                          <div className="hint small">
                            {p.hasScripts
                              ? tl("Memiliki skrip — memerlukan persetujuan per eksekusi")
                              : tl("Hanya dokumen/konfigurasi (hooks non-eksekusi)")}
                          </div>
                        </div>
                        <button type="button" className="btn btn-sm" onClick={() => void removeInstalledPlugin(p)}>
                          {tl("Hapus")}
                        </button>
                      </div>
                    ))}
                    {scriptSkills.map((sk) => (
                      <div key={`sk-${sk.id}`} className="security-row">
                        <div>
                          <div className="security-label">
                            <Code2 size={12} aria-hidden /> /{sk.name} <span className="ag-badge">{sk.scope}</span>
                          </div>
                          <div className="hint small">
                            {tl("Skrip dalam scripts/ selalu memerlukan persetujuan eksplisit sebelum dijalankan.")}
                          </div>
                        </div>
                        <span className="security-badge is-warn">{tl("Persetujuan per eksekusi")}</span>
                      </div>
                    ))}
                  </>
                )}
              </div>
            </div>
          )}

          {tab === "mcp" && (
            <div className="security-pane">
              {status?.mcp.projectHasFile && !status.mcp.projectTrusted && (
                <div className="security-banner">
                  <ShieldAlert size={14} aria-hidden />
                  <span>{tl("Konfigurasi .alexel/mcp.json di workspace ini diblokir karena folder belum dipercaya.")}</span>
                </div>
              )}

              <div className="security-subtitle">{tl("Cakupan Global (userData/mcp.json)")}</div>
              <div className="security-list">
                {(status?.mcp.global ?? []).length === 0 ? (
                  <p className="hint">{tl("Belum ada server MCP global.")}</p>
                ) : (
                  status!.mcp.global.map((srv, idx) => (
                    <div key={`g-${String(srv.id ?? idx)}`} className="security-row">
                      <div>
                        <div className="security-label">{String(srv.name || srv.id || "MCP")}</div>
                        <div className="hint mono">{String(srv.transport ?? "stdio")} · {String(srv.command ?? srv.url ?? "")}</div>
                      </div>
                      <div className="security-row-actions">
                        {root && isTrustedRoot && (
                          <button type="button" className="btn btn-sm" onClick={() => void moveMcpScope("global", idx)}>
                            {tl("Pindah ke Proyek")}
                          </button>
                        )}
                        <button type="button" className={`btn btn-sm ${srv.enabled !== false ? "btn-primary" : ""}`} onClick={() => void toggleMcpEnabled("global", idx)}>
                          {srv.enabled !== false ? tl("Aktif") : tl("Nonaktif")}
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>

              <div className="security-subtitle">{tl("Cakupan Proyek (.alexel/mcp.json)")}</div>
              <div className="security-list">
                {(status?.mcp.project ?? []).length === 0 ? (
                  <p className="hint">{tl("Tidak ada server MCP proyek aktif.")}</p>
                ) : (
                  status!.mcp.project.map((srv, idx) => (
                    <div key={`p-${String(srv.id ?? idx)}`} className="security-row">
                      <div>
                        <div className="security-label">{String(srv.name || srv.id || "MCP")}</div>
                        <div className="hint mono">{String(srv.transport ?? "stdio")} · {String(srv.command ?? srv.url ?? "")}</div>
                      </div>
                      <div className="security-row-actions">
                        <button type="button" className="btn btn-sm" onClick={() => void moveMcpScope("project", idx)}>
                          {tl("Pindah ke Global")}
                        </button>
                        <button type="button" className={`btn btn-sm ${srv.enabled !== false ? "btn-primary" : ""}`} onClick={() => void toggleMcpEnabled("project", idx)}>
                          {srv.enabled !== false ? tl("Aktif") : tl("Nonaktif")}
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
              <div className="security-subtitle">{tl("Token OAuth 2.1 MCP Aktif")}</div>
              <div className="security-list">
                {mcpOAuthList.length === 0 ? (
                  <p className="hint">{tl("Belum ada token OAuth 2.1 MCP yang aktif.")}</p>
                ) : (
                  mcpOAuthList.map(({ server, status: st }) => (
                    <div key={`oauth-${server.scope}-${server.id}`} className="security-row">
                      <div>
                        <div className="security-label">
                          <KeyRound size={12} aria-hidden /> {server.name}
                          <span className={`security-badge ${st.expired ? "is-warn" : "is-ok"}`}>
                            {st.expired ? tl("OAuth kedaluwarsa") : tl("Terhubung")}
                          </span>
                        </div>
                        <div className="hint mono">
                          {st.authorizationServer || server.url || server.id}
                          {st.scope ? ` · scope: ${st.scope}` : ""}
                        </div>
                      </div>
                      <button type="button" className="btn btn-sm" onClick={() => void revokeMcpOAuth(server)}>
                        <Link2Off size={12} aria-hidden /> {tl("Cabut Token")}
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {tab === "audit" && (
            <div className="security-pane">
              <div className="security-grid">
                <div className="security-card">
                  <div className="security-label">
                    <ShieldCheck size={13} aria-hidden /> {tl("Tanda tangan pembaruan")}
                  </div>
                  <div className="hint">
                    {tl("Integritas biner: SHA-512 aktif")} ·{" "}
                    {status?.updater.ed25519Configured
                      ? tl("Ed25519 aktif ({fp})", { fp: status.updater.pubKeyFingerprint ?? "" })
                      : tl("Ed25519 opsional (ALEXEL_UPDATE_PUBKEY belum diset)")}
                  </div>
                </div>
                <div className="security-card">
                  <div className="security-label">
                    <KeyRound size={13} aria-hidden /> {tl("Keychain OS (safeStorage)")}
                  </div>
                  <div className="hint">
                    {status?.keychain.persistent ? tl("Enkripsi OS permanen aktif") : tl("Penyimpanan sesi sementara (enkripsi OS tidak tersedia)")} ·{" "}
                    {tl("{n} rahasia tersimpan", { n: status?.keychain.count ?? 0 })}
                  </div>
                </div>
              </div>

              <div className="security-toolbar" style={{ display: "flex", flexWrap: "nowrap", alignItems: "center", gap: 8 }}>
                <select
                  className="input select"
                  style={{ width: "auto", minWidth: 160, flex: "0 1 auto" }}
                  aria-label={tl("Filter kategori audit")}
                  value={auditFilter}
                  onChange={(e) => setAuditFilter(e.target.value as "all" | SecurityAuditEntry["category"])}
                >
                  <option value="all">{tl("Semua kategori")}</option>
                  <option value="trust">{tl("Workspace")}</option>
                  <option value="extension">{tl("Ekstensi")}</option>
                  <option value="mcp">MCP</option>
                  <option value="agent">{tl("Agen AI")}</option>
                  <option value="updater">{tl("Updater")}</option>
                  <option value="secret">{tl("Rahasia")}</option>
                </select>
                <button type="button" className="btn btn-sm" onClick={() => void clearAudit()} disabled={!filteredAudit.length}>
                  <Trash2 size={12} aria-hidden /> {tl("Bersihkan log")}
                </button>
              </div>

              <div className="security-list">
                {filteredAudit.length === 0 ? (
                  <p className="hint">{tl("Belum ada catatan audit izin.")}</p>
                ) : (
                  filteredAudit.map((entry) => (
                    <div key={entry.id} className="security-row">
                      <div>
                        <div className="security-label">
                          <span className="mono">{entry.category}</span> · {entry.action}
                        </div>
                        <div className="hint mono">
                          {entry.target}
                          {entry.detail ? ` — ${entry.detail}` : ""}
                        </div>
                      </div>
                      <div className="security-row-actions">
                        <span className={`security-badge ${entry.decision === "denied" || entry.decision === "revoked" ? "is-warn" : entry.decision === "allowed" ? "is-ok" : ""}`}>
                          {entry.decision}
                        </span>
                        <span className="hint mono">{new Date(entry.ts).toLocaleTimeString()}</span>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default SecurityCenter;
