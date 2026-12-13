import { ArrowLeft, Check, KeyRound, Loader2, Play, Plus, RefreshCw, ShieldAlert, Sparkles, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { IconButton } from "../components/ui";
import { tl } from "../i18n";
import { errMsg } from "../lib/ipc";
import { confirmDialog, toast } from "../state/store";
import {
  byokGetConfig,
  byokListModels,
  byokSaveConfig,
  byokSetKey,
  byokTestConnection,
  isUnwiredIpcError,
  type ByokProfile,
  type ByokProvider,
  type ByokPublicConfig,
} from "./agentIpc";
import { activeSessionTab, refreshByokSession, selectAgent } from "./claude";

export function ByokSettings({ onClose }: { onClose: () => void }) {
  const [cfg, setCfg] = useState<ByokPublicConfig | null>(null);
  const [selectedId, setSelectedId] = useState<string>("");
  const [draft, setDraft] = useState<ByokProfile | null>(null);
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [fetchedModels, setFetchedModels] = useState<{ value: string; displayName: string }[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; latencyMs: number; model: string; error?: string } | null>(null);
  const [unwired, setUnwired] = useState(false);

  const reload = useCallback(async (preferredId?: string) => {
    try {
      const data = await byokGetConfig();
      setCfg(data);
      setSelectedId((prev) => {
        const want = preferredId ?? prev;
        const id = want && data.profiles.some((p) => p.id === want) ? want : data.activeProfileId;
        const prof = data.profiles.find((p) => p.id === id) ?? data.profiles[0] ?? null;
        setDraft(prof ? { ...prof } : null);
        return id;
      });
      setUnwired(false);
    } catch (e) {
      if (isUnwiredIpcError(e)) setUnwired(true);
      else toast(errMsg(e), "error");
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const pickProfile = (id: string) => {
    setSelectedId(id);
    const prof = cfg?.profiles.find((p) => p.id === id);
    if (prof) setDraft({ ...prof });
    setApiKeyInput("");
    setTestResult(null);
    setFetchedModels([]);
  };

  const addCustomProfile = () => {
    const id = `custom-${Date.now().toString(36)}`;
    const prof: ByokProfile = {
      id,
      name: tl("Penyedia Kustom"),
      provider: "openai",
      baseUrl: "http://localhost:11434/v1",
      model: "qwen2.5-coder:7b",
      requiresKey: false,
    };
    if (cfg) {
      setCfg({ ...cfg, profiles: [...cfg.profiles, prof] });
    }
    setSelectedId(id);
    setDraft(prof);
    setApiKeyInput("");
    setTestResult(null);
  };

  const saveProfile = async (activate = false) => {
    if (!cfg || !draft) return;
    if (!draft.name.trim()) return toast(tl("Nama tidak boleh kosong."), "error");
    if (!/^https?:\/\/\S+$/i.test(draft.baseUrl.trim())) return toast(tl("Base URL harus diawali http:// atau https://."), "error");
    if (!draft.model.trim()) return toast(tl("Nama model tidak boleh kosong."), "error");
    const cleanDraft: ByokProfile = {
      ...draft,
      name: draft.name.trim(),
      baseUrl: draft.baseUrl.trim(),
      model: draft.model.trim(),
    };
    const updatedProfiles = cfg.profiles.some((p) => p.id === cleanDraft.id)
      ? cfg.profiles.map((p) => (p.id === cleanDraft.id ? cleanDraft : p))
      : [...cfg.profiles, cleanDraft];
    try {
      await byokSaveConfig({
        activeProfileId: activate ? draft.id : cfg.activeProfileId,
        profiles: updatedProfiles,
      });
      if (apiKeyInput.trim()) {
        await byokSetKey(draft.id, apiKeyInput.trim());
        setApiKeyInput("");
      }
      await reload(draft.id);
      const resetModel = activate || draft.id === (cfg.activeProfileId || draft.id);
      await refreshByokSession({ profileId: activate ? draft.id : undefined, resetModel });
      toast(tl("Konfigurasi BYOK disimpan."), "success");
      if (activate) {
        if (activeSessionTab()?.agent !== "byok") await selectAgent("byok");
        onClose();
      }
    } catch (e) {
      toast(errMsg(e), "error");
    }
  };

  const deleteProfile = async () => {
    if (!cfg || !draft || cfg.profiles.length <= 1) return;
    const ok = await confirmDialog(tl("Hapus profil {name}?", { name: draft.name }), tl("API key tersimpan untuk profil ini tidak akan dipakai lagi."), tl("Hapus"), true);
    if (!ok) return;
    const remaining = cfg.profiles.filter((p) => p.id !== draft.id);
    const nextActive = cfg.activeProfileId === draft.id ? remaining[0].id : cfg.activeProfileId;
    try {
      await byokSetKey(draft.id, null).catch(() => {});
      await byokSaveConfig({ activeProfileId: nextActive, profiles: remaining });
      await reload(nextActive);
      await refreshByokSession({ profileId: nextActive, resetModel: cfg.activeProfileId === draft.id });
    } catch (e) {
      toast(errMsg(e), "error");
    }
  };

  const clearSavedKey = async () => {
    if (!draft) return;
    try {
      await byokSetKey(draft.id, null);
      setDraft({ ...draft, hasKey: false });
      await reload(draft.id);
      await refreshByokSession();
      toast(tl("API key dihapus."), "info");
    } catch (e) {
      toast(errMsg(e), "error");
    }
  };

  const loadModels = async () => {
    if (!draft) return;
    setLoadingModels(true);
    try {
      const list = await byokListModels({ profile: draft, ...(apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : {}) });
      setFetchedModels(list);
      if (!list.length) toast(tl("Tidak ada model ditemukan dari endpoint ini."), "info");
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setLoadingModels(false);
    }
  };

  const testConn = async () => {
    if (!draft) return;
    setTesting(true);
    setTestResult(null);
    try {
      const r = await byokTestConnection({ profile: draft, ...(apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : {}) });
      setTestResult(r);
    } catch (e) {
      setTestResult({ ok: false, latencyMs: 0, model: draft.model, error: errMsg(e) });
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="ag-subpanel">
      <div className="ag-subhead">
        <IconButton label={tl("Kembali ke percakapan")} onClick={onClose}>
          <ArrowLeft size={14} />
        </IconButton>
        <KeyRound size={14} aria-hidden />
        <strong>{tl("BYOK / Local LLM")}</strong>
        <span className="spacer" />
        <button className="btn btn-sm" onClick={addCustomProfile}>
          <Plus size={12} aria-hidden /> {tl("Profil baru")}
        </button>
      </div>

      {unwired && (
        <p className="ag-banner-info">{tl("Handler IPC BYOK belum tersambung di proses utama (akan aktif setelah integrasi Wave 2).")}</p>
      )}
      {cfg && !cfg.persistentSecrets && !unwired && (
        <p className="ag-banner-warn">
          <ShieldAlert size={13} aria-hidden /> {tl("Keychain OS tidak tersedia; API key hanya disimpan selama sesi aplikasi berjalan.")}
        </p>
      )}

      {draft && cfg && (
        <div className="ag-subbody">
          <div className="ag-form-row" style={{ flexWrap: "wrap" }}>
            <label className="ag-field" style={{ minWidth: 140 }}>
              <span>{tl("Profil")}</span>
              <select className="input select" style={{ width: "100%", minWidth: 0 }} value={selectedId} onChange={(e) => pickProfile(e.target.value)} aria-label={tl("Pilih profil BYOK")}>
                {cfg.profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.id === cfg.activeProfileId ? `★ ${p.name}` : p.name}
                  </option>
                ))}
              </select>
            </label>
            {cfg.profiles.length > 1 && (
              <IconButton label={tl("Hapus profil {name}", { name: draft.name })} onClick={() => void deleteProfile()}>
                <Trash2 size={13} />
              </IconButton>
            )}
          </div>

          <div className="ag-form">
            <div className="ag-form-row" style={{ flexWrap: "wrap" }}>
              <label className="ag-field" style={{ minWidth: 130 }}>
                <span>{tl("Nama tampilan")}</span>
                <input className="input" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} aria-label={tl("Nama tampilan profil")} />
              </label>
              <label className="ag-field" style={{ minWidth: 150 }}>
                <span>{tl("Protokol")}</span>
                <select className="input select" style={{ width: "100%", minWidth: 0 }} value={draft.provider} onChange={(e) => setDraft({ ...draft, provider: e.target.value as ByokProvider })} aria-label={tl("Protokol API")}>
                  <option value="openai">OpenAI / Ollama / LM Studio</option>
                  <option value="anthropic">Anthropic Messages</option>
                  <option value="gemini">Google Gemini REST</option>
                </select>
              </label>
            </div>

            <label className="ag-field">
              <span>Base URL</span>
              <input className="input mono" value={draft.baseUrl} onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })} aria-label="Base URL" />
            </label>

            <div className="ag-form-row" style={{ flexWrap: "wrap" }}>
              <label className="ag-field" style={{ minWidth: 140 }}>
                <span>Model</span>
                <input className="input mono" value={draft.model} onChange={(e) => setDraft({ ...draft, model: e.target.value })} aria-label="Model" />
              </label>
              <button className="btn btn-sm" onClick={() => void loadModels()} disabled={loadingModels} title={tl("Ambil daftar model dari endpoint")}>
                {loadingModels ? <Loader2 size={12} className="spin" aria-hidden /> : <RefreshCw size={12} aria-hidden />} {tl("Muat model")}
              </button>
            </div>

            {fetchedModels.length > 0 && (
              <label className="ag-field">
                <span>{tl("Pilih dari endpoint")}</span>
                <select className="input select mono" style={{ width: "100%", minWidth: 0 }} value={draft.model} onChange={(e) => setDraft({ ...draft, model: e.target.value })} aria-label={tl("Daftar model endpoint")}>
                  {fetchedModels.map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.displayName}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <p className="ag-banner-info" style={{ margin: "2px 0" }}>
              <Sparkles size={12} aria-hidden />
              <span>
                Ghost-Text FIM:{" "}
                {draft.provider === "anthropic"
                  ? "claude-3-5-haiku-20241022"
                  : draft.provider === "gemini"
                    ? "gemini-2.5-flash / gemini-2.5-flash-lite"
                    : /11434|ollama/i.test(`${draft.baseUrl} ${draft.id} ${draft.name}`)
                      ? "Ollama native FIM (/api/generate · qwen2.5-coder:7b)"
                      : "Codestral / gpt-4o-mini / OpenRouter"}
              </span>
            </p>

            <label className="ag-check">
              <input type="checkbox" checked={draft.requiresKey !== false} onChange={(e) => setDraft({ ...draft, requiresKey: e.target.checked })} />
              <span>{tl("Endpoint ini membutuhkan API key")}</span>
            </label>

            {draft.requiresKey !== false && (
              <div className="ag-form-row">
                <label className="ag-field">
                  <span>API Key</span>
                  <input
                    className="input mono"
                    type="password"
                    value={apiKeyInput}
                    placeholder={draft.hasKey ? tl("(tersimpan aman — ketik untuk mengganti)") : "sk-..."}
                    onChange={(e) => setApiKeyInput(e.target.value)}
                    aria-label="API Key"
                  />
                </label>
                {draft.hasKey && (
                  <button className="btn btn-sm" onClick={() => void clearSavedKey()} title={tl("Hapus API key tersimpan")}>
                    {tl("Hapus Key")}
                  </button>
                )}
              </div>
            )}

            <div className="ag-form-actions">
              <button className="btn btn-sm" onClick={() => void testConn()} disabled={testing}>
                {testing ? <Loader2 size={12} className="spin" aria-hidden /> : <Play size={12} aria-hidden />} {tl("Uji koneksi")}
              </button>
              <button className="btn btn-sm" onClick={() => void saveProfile(false)}>
                <Check size={12} aria-hidden /> {tl("Simpan")}
              </button>
              <button className="btn btn-sm btn-primary" onClick={() => void saveProfile(true)}>
                <Sparkles size={12} aria-hidden /> {tl("Simpan & Pakai")}
              </button>
            </div>

            {testResult && (
              <div className={`ag-probe ${testResult.ok ? "ok" : "bad"}`}>
                {testResult.ok
                  ? tl("Terhubung ke {model} ({ms} ms).", { model: testResult.model, ms: testResult.latencyMs })
                  : testResult.error || tl("Gagal terhubung.")}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
