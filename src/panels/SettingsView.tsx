import { BatteryCharging, Leaf, Plug, X } from "lucide-react";
import React, { useEffect, useRef, useState } from "react";
import { serverStatus, type ServerStatus } from "../editor/lsp";
import { COMMANDS, commandWithKeys, defaultKeysOf, keysOf, prettyKeys, recordCombo } from "../app/commands";
import * as A from "../app/actions";
import { PenguinMascot, showNoziPeek } from "../components/PenguinMascot";
import { IconButton, Segmented } from "../components/ui";
import { ACCENTS, DESIGNS, type DesignInfo } from "../design/designs";
import { confirmDialog, isSaver, promptDialog, toast, toastOnError, useStore, type Settings } from "../state/store";
import { detectAgent, selectAgent, useAgentSessions, type ActiveAgentId } from "../claude/claude";
import { visibleAgents, agentInfo, type AgentId } from "../agents/registry";
import { api, errMsg, isMac, on, openExternal, type CodebaseIndexStats, type EmbeddingConfigView, type EmbeddingProvider } from "../lib/ipc";
import { effortLabel, effortLevelsFor, EFFORTS, modelChoices, PERM_MODES, selectedModel } from "../claude/options";
import { lang, tl } from "../i18n";
import { ExtensionSettings } from "./ExtensionSettings";

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="set-row">
      <div className="set-label">
        <div>{label}</div>
        {hint && <div className="hint">{hint}</div>}
      </div>
      <div className="set-control">{children}</div>
    </div>
  );
}

function Toggle({ value, onChange, label }: { value: boolean; onChange: (v: boolean) => void; label: string }) {
  return <button role="switch" aria-checked={value} aria-label={label} className={`switch ${value ? "is-on" : ""}`} onClick={() => onChange(!value)} />;
}

/** Miniatur tata letak tiap desain (digambar dengan CSS, bukan gambar). */
function LayoutThumb({ d }: { d: DesignInfo }) {
  const id = d.shell;
  return (
    <div className={`thumb thumb-${id}`} aria-hidden>
      <div className="t-bar" />
      <div className="t-body">
        {(id === "studio" || id === "control") && <div className="t-rail" />}
        <div className="t-side" />
        <div className="t-main">
          <div className="t-code" />
          {id === "aurora" && <div className="t-dock" />}
          {id === "control" && <div className="t-panel" />}
          {id === "zen" && <div className="t-omni" />}
        </div>
        <div className="t-right" />
      </div>
      {d.penguin && (
        <div className="thumb-penguin">
          <PenguinMascot variant={d.penguin} size={30} />
        </div>
      )}
    </div>
  );
}

function LanguageServers() {
  const [list, setList] = useState<ServerStatus[] | null>(null);
  const refresh = () =>
    void serverStatus(true)
      .then(setList)
      .catch((e) => console.warn("Status server bahasa", e));
  /** Pasang/hapus server bahasa: galat yang lolos (mis. modul gagal dimuat) ditampilkan, daftar tetap disegarkan. */
  const manage = (action: "installServer" | "removeServer", s: ServerStatus) =>
    void toastOnError(
      import("../extensions/servers").then(async (m) => void (await m[action](s))),
      (error) => tl("Gagal mengelola server bahasa {name}: {error}", { name: s.name, error })
    ).finally(refresh);
  useEffect(refresh, []);
  return (
    <section className="set-section">
      <h2>{tl("Server bahasa (autocomplete & go-to-definition)")}</h2>
      <p className="hint">{tl("TypeScript/JavaScript sudah dibundel. Bahasa lain memakai server yang terpasang di komputermu. Pintasan: F12 ke definisi (atau {mod}+klik), F2 rename, {fmt} format, {refs} referensi.", { mod: isMac ? "⌘" : "Ctrl", fmt: prettyKeys("Shift+Alt+F"), refs: prettyKeys("Shift+F12") })}</p>
      {list === null ? (
        <p className="hint">{tl("Memeriksa…")}</p>
      ) : list.length === 0 ? (
        <p className="hint">{tl("Hanya tersedia di aplikasi desktop.")}</p>
      ) : (
        list.map((s) => (
          <Row key={s.id} label={s.name} hint={s.bundled ? tl("Dibundel bersama Alexel Studio") : s.managed ? (s.available ? tl("Terpasang dari Alexel Studio (v{v})", { v: s.version ?? "" }) : tl("Pasang sekali klik dari Open VSX")) : s.available ? tl("Terpasang") : s.install ?? undefined}>
            {s.managed ? (
              s.available ? (
                <>
                  <span className="tone-success-fg">{tl("Aktif")}</span>
                  <button className="btn btn-sm btn-ghost" onClick={() => manage("removeServer", s)}>
                    {tl("Hapus")}
                  </button>
                </>
              ) : (
                <button className="btn btn-sm btn-primary" onClick={() => manage("installServer", s)}>
                  {tl("Pasang")}
                </button>
              )
            ) : s.available ? (
              <span className="tone-success-fg">{tl("Aktif")}</span>
            ) : (
              <button
                className="btn btn-sm"
                onClick={() =>
                  void import("../terminal/terminals").then(async (m) => {
                    await m.newTerminal({ kind: "run", title: tl("Pasang {name}", { name: s.id }), command: s.install! });
                  })
                }
              >
                {tl("Pasang")}
              </button>
            )}
          </Row>
        ))
      )}
      {list && list.length > 0 && (
        <button className="btn btn-sm btn-ghost" onClick={refresh}>
          {tl("Periksa ulang")}
        </button>
      )}
    </section>
  );
}

function Keybindings() {
  const over = useStore((st) => st.settings.keybindings);
  const [editing, setEditing] = useState<string | null>(null);
  const [warn, setWarn] = useState<string | null>(null);
  const list = COMMANDS.filter((c) => !c.hidden).sort((a, b) => a.group.localeCompare(b.group) || a.label.localeCompare(b.label));
  useEffect(() => {
    if (!editing) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") return setEditing(null);
      const next = { ...useStore.getState().settings.keybindings };
      if (e.key === "Backspace" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        next[editing] = "";
        setWarn(null);
      } else {
        const combo = recordCombo(e);
        if (!combo) return;
        const other = commandWithKeys(combo);
        setWarn(other && other.id !== editing ? tl("{keys} sebelumnya dipakai \"{cmd}\" dan dilepas dari perintah itu.", { keys: prettyKeys(combo), cmd: other.label }) : null);
        if (other && other.id !== editing) next[other.id] = "";
        next[editing] = combo;
      }
      A.updateSettings({ keybindings: next });
      setEditing(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [editing]);
  return (
    <>
      {warn && <p className="hint tone-warning-fg">{warn}</p>}
      <table className="shortcut-table">
        <tbody>
          {list.map((c) => {
            const changed = c.id in over;
            const k = keysOf(c);
            return (
              <tr key={c.id} className={changed ? "is-changed" : ""}>
                <td>
                  <span className="hint">{c.group}:</span> {c.label}
                </td>
                <td>{editing === c.id ? <span className="kbd is-recording">{tl("Tekan kombinasi…")}</span> : k ? <kbd className="kbd">{prettyKeys(k)}</kbd> : <span className="hint">—</span>}</td>
                <td className="shortcut-actions">
                  {!c.shownKeys && (
                    <button className="link-btn" onClick={() => setEditing(c.id)}>
                      {tl("Ubah")}
                    </button>
                  )}
                  {changed && (
                    <button
                      className="link-btn"
                      onClick={() => {
                        const next = { ...over };
                        delete next[c.id];
                        setWarn(null);
                        A.updateSettings({ keybindings: next });
                      }}
                      title={defaultKeysOf(c.id) ? tl("Bawaan: {keys}", { keys: prettyKeys(defaultKeysOf(c.id)) }) : tl("Bawaan: tanpa shortcut")}
                    >
                      {tl("Kembalikan")}
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </>
  );
}

/** Profil pengaturan bernama + ekspor/impor JSON (src/app/profiles.ts). */
function Profiles() {
  const [names, setNames] = useState<string[]>([]);
  const [pick, setPick] = useState("");
  const reload = () => void import("../app/profiles").then((P) => P.loadProfiles()).then((all) => {
    const n = Object.keys(all).sort();
    setNames(n);
    setPick((cur) => (n.includes(cur) ? cur : n[0] ?? ""));
  });
  useEffect(reload, []);
  const P = () => import("../app/profiles");
  return (
    <>
      <Row label={tl("Profil tersimpan")} hint={tl("Simpan pengaturan & shortcut sekarang sebagai profil, lalu ganti kapan saja. Izin ekstensi tidak ikut.")}>
        <div className="set-inline">
          <select className="input select" value={pick} onChange={(e) => setPick(e.target.value)} aria-label={tl("Profil tersimpan")} disabled={!names.length}>
            {!names.length && <option value="">{tl("(belum ada)")}</option>}
            {names.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
          <button className="btn btn-sm" disabled={!pick} onClick={() => void P().then((m) => m.applyProfile(pick))}>
            {tl("Pakai")}
          </button>
          <button className="btn btn-sm" disabled={!pick} onClick={() => void P().then((m) => m.deleteProfile(pick)).then(reload)}>
            {tl("Hapus")}
          </button>
        </div>
      </Row>
      <Row label={tl("Kelola profil")} hint={tl("Ekspor ke berkas JSON (beserta daftar ekstensi) untuk dipakai di komputer lain.")}>
        <div className="set-inline">
          <button className="btn btn-sm" onClick={() => void P().then((m) => m.saveProfileAs()).then(reload)}>
            {tl("Simpan sebagai profil…")}
          </button>
          <button className="btn btn-sm" onClick={() => void P().then((m) => m.exportProfile())}>
            {tl("Ekspor…")}
          </button>
          <button className="btn btn-sm" onClick={() => void P().then((m) => m.importProfile())}>
            {tl("Impor…")}
          </button>
        </div>
      </Row>
    </>
  );
}

export default function SettingsView() {
  const s = useStore((st) => st.settings);
  const power = useStore((st) => st.power);
  const saver = useStore((st) => isSaver(st));
  const claude = useStore((st) => st.claude);
  const agentStatus = useStore((st) => st.agentStatus);
  const models = useStore((st) => st.claudeModels);
  const modelsByAgent = useAgentSessions((st) => st.modelsByAgent);
  const activeTabAgent = useAgentSessions((st) => st.tabs.find((t) => t.key === st.activeTabKey)?.agent);
  const activeAgentInfo = agentInfo(s.agent);
  const activeAgentStatus = agentStatus[s.agent] ?? (s.agent === "claude" ? claude : null);
  const isClaudeAgent = s.agent === "claude";
  const agentPref = s.agentPrefs[s.agent] ?? {};
  const rawAgentModels = modelsByAgent[s.agent as ActiveAgentId] ?? (activeTabAgent === s.agent ? models : []);
  const agentModelChoices = isClaudeAgent
    ? modelChoices(rawAgentModels)
    : [{ value: "default", displayName: tl("Bawaan"), description: tl("Model bawaan agen") }, ...rawAgentModels.filter((m) => m.value !== "default")];
  const savedAgentModel = isClaudeAgent ? s.claudeModel : (agentPref.model ?? "default");
  const agentModelValue = agentModelChoices.some((m) => m.value === savedAgentModel) ? savedAgentModel : "default";
  const selectedAgentModelObj = selectedModel(rawAgentModels, agentModelValue);
  const agentEffortLevels = activeAgentInfo.caps.effort
    ? effortLevelsFor(s.agent, selectedAgentModelObj, activeAgentStatus?.efforts)
    : null;
  const agentEffortOptions = agentEffortLevels
    ? [EFFORTS[0], ...agentEffortLevels.map((id) => ({ id, label: effortLabel(id) }))]
    : [EFFORTS[0]];
  const savedAgentEffort = isClaudeAgent ? s.claudeEffort : (agentPref.effort ?? "auto");
  const agentEffortValue = agentEffortOptions.some((e) => e.id === savedAgentEffort) ? savedAgentEffort : "auto";
  const agentModeChoices = isClaudeAgent ? PERM_MODES : activeAgentInfo.caps.modes;
  const savedAgentMode = isClaudeAgent ? s.claudeMode : (agentPref.mode ?? agentModeChoices[0]?.id ?? "default");
  const agentModeValue = agentModeChoices.some((m) => m.id === savedAgentMode) ? savedAgentMode : (agentModeChoices[0]?.id ?? "default");
  const set = (p: Partial<Settings>) => A.updateSettings(p);
  const setAgentModel = (nextModel: string) => {
    const nextLevels = activeAgentInfo.caps.effort
      ? effortLevelsFor(s.agent, selectedModel(rawAgentModels, nextModel), activeAgentStatus?.efforts)
      : null;
    const resetEffort = savedAgentEffort !== "auto" && (nextLevels === null || !nextLevels.includes(savedAgentEffort));
    if (isClaudeAgent) {
      set({ claudeModel: nextModel, ...(resetEffort ? { claudeEffort: "auto" } : {}) });
    } else {
      set({
        agentPrefs: {
          ...s.agentPrefs,
          [s.agent]: { ...agentPref, model: nextModel, ...(resetEffort ? { effort: "auto" } : {}) },
        },
      });
    }
  };
  const setAgentEffort = (nextEffort: string) => {
    if (isClaudeAgent) set({ claudeEffort: nextEffort });
    else set({ agentPrefs: { ...s.agentPrefs, [s.agent]: { ...agentPref, effort: nextEffort } } });
  };
  const setAgentMode = (nextMode: string) => {
    if (isClaudeAgent) set({ claudeMode: nextMode as Settings["claudeMode"] });
    else set({ agentPrefs: { ...s.agentPrefs, [s.agent]: { ...agentPref, mode: nextMode } } });
  };
  const [q, setQ] = useState("");
  const [noHits, setNoHits] = useState(false);
  const rootEl = useRef<HTMLDivElement>(null);
  // Saring baris, kartu desain & bagian berdasarkan teksnya (judul, label, petunjuk).
  useEffect(() => {
    const el = rootEl.current;
    if (!el) return;
    const applyFilter = () => {
      const needle = q.trim().toLowerCase();
      let hits = 0;
      for (const sec of el.querySelectorAll<HTMLElement>(".set-section")) {
        const head = sec.querySelector("h2")?.textContent?.toLowerCase() ?? "";
        const headHit = !!needle && head.includes(needle);
        let any = false;
        for (const row of sec.querySelectorAll<HTMLElement>(".set-row, .shortcut-table tr, .design-card")) {
          const hit = !needle || headHit || (row.textContent ?? "").toLowerCase().includes(needle);
          row.style.display = hit ? "" : "none";
          if (hit) any = true;
        }
        const show = !needle || headHit || any;
        sec.style.display = show ? "" : "none";
        if (show && needle) hits++;
      }
      setNoHits(!!needle && hits === 0);
    };
    applyFilter();
    if (!q.trim()) return;
    let raf = 0;
    const mo = new MutationObserver(() => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        mo.disconnect();
        applyFilter();
        mo.observe(el, { childList: true, subtree: true, characterData: true });
      });
    });
    mo.observe(el, { childList: true, subtree: true, characterData: true });
    return () => {
      if (raf) cancelAnimationFrame(raf);
      mo.disconnect();
    };
  }, [q]);

  return (
    <div className="settings" ref={rootEl}>
      <div className="settings-top">
        <h1>{tl("Pengaturan")}</h1>
        <input className="input settings-search" type="search" placeholder={tl("Cari pengaturan…")} value={q} onChange={(e) => setQ(e.target.value)} aria-label={tl("Cari pengaturan")} autoFocus />
        <button className="btn btn-sm" onClick={() => void A.openSettingsJson()} title={tl("Edit semua pengaturan sebagai JSON")}>
          {tl("Buka settings.json")}
        </button>
        <IconButton label={tl("Tutup")} onClick={() => void A.closeTab("alexel:settings")}>
          <X size={15} />
        </IconButton>
      </div>
      {q && noHits && <p className="hint">{tl("Tidak ada pengaturan yang cocok dengan \"{q}\".", { q })}</p>}

      <section className="set-section">
        <h2>{tl("Desain")}</h2>
        <p className="hint">{tl("Ganti kapan saja. Tata letak, warna, font, dan kepadatan ikut berubah. Shortcut: {keys}.", { keys: prettyKeys("Ctrl+Mod+T") })}</p>
        {(["Pinguin", "Klasik"] as const).map((group) => (
          <React.Fragment key={group}>
            <h3 className="design-group-title">{group === "Pinguin" ? tl("Identitas Nozi") : tl("Klasik")}</h3>
            <div className="design-cards">
              {DESIGNS.filter((d) => d.group === group).map((d) => (
                <button key={d.id} className={`design-card ${s.design === d.id ? "is-on" : ""}`} onClick={() => A.setDesign(d.id)} aria-pressed={s.design === d.id} style={{ "--sw-bg": d.swatch.bg, "--sw-panel": d.swatch.panel, "--sw-accent": d.swatch.accent, "--sw-text": d.swatch.text, "--sw-alt": d.swatch.alt } as React.CSSProperties}>
                  <LayoutThumb d={d} />
                  <div className="design-name">{d.name}</div>
                  <div className="design-tag">{d.tagline}</div>
                </button>
              ))}
            </div>
          </React.Fragment>
        ))}
        <Row label={tl("Warna aksen")} hint={tl("Khusus desain yang sedang dipakai.")}>
          <div className="accent-row">
            <button className={`accent-dot auto ${!s.accent ? "is-on" : ""}`} onClick={() => set({ accent: null })} aria-label={tl("Bawaan desain")}>
              A
            </button>
            {ACCENTS[s.design].map((c) => (
              <button key={c} className={`accent-dot ${s.accent === c ? "is-on" : ""}`} style={{ background: c }} onClick={() => set({ accent: c })} aria-label={`${tl("Aksen")} ${c}`} />
            ))}
          </div>
        </Row>
        <Row label={tl("Tata letak")} hint={tl("Lebar panel yang kamu geser disimpan per desain.")}>
          <button className="btn btn-sm" onClick={A.resetLayout}>
            {tl("Kembalikan bawaan")}
          </button>
        </Row>
        <Row label={tl("Tur singkat")} hint={tl("Kenalan lagi dengan fitur utama: seret tab, AI inline, dan maskot.")}>
          <button className="btn btn-sm" onClick={() => void import("../components/Tour").then((m) => m.startTour())}>
            {tl("Mulai tur")}
          </button>
        </Row>
        {s.design === "antartika" && (
          <Row label={tl("Nozi di sidebar")} hint={tl("Nozi kecil dengan tips di bawah Explorer (desain Pinguin).")}>
            <button
              className="btn btn-sm"
              onClick={showNoziPeek}
            >
              {tl("Munculkan lagi")}
            </button>
          </Row>
        )}
      </section>

      <section className="set-section">
        <h2>Editor</h2>
        <Row label={tl("Ukuran huruf")}>
          <div className="stepper">
            <button className="btn btn-sm" onClick={() => set({ fontSize: Math.max(9, s.fontSize - 1) })} aria-label={tl("Perkecil")}>−</button>
            <span className="mono">{s.fontSize}px</span>
            <button className="btn btn-sm" onClick={() => set({ fontSize: Math.min(28, s.fontSize + 1) })} aria-label={tl("Perbesar")}>+</button>
          </div>
        </Row>
        <Row label={tl("Lebar tab")}>
          <Segmented label={tl("Lebar tab")} value={String(s.tabSize)} onChange={(v) => set({ tabSize: Number(v) })} options={[{ id: "2", label: "2" }, { id: "4", label: "4" }, { id: "8", label: "8" }]} />
        </Row>
        <Row label={tl("Integrasi editor untuk agen")} hint={tl("Agen AI (Claude Code, Codex, dll.) yang kamu jalankan di terminal Alexel Studio bisa melihat seleksi, berkas terbuka, dan masalah di editor, serta menampilkan diff untuk kamu setujui. Hanya lewat 127.0.0.1 dengan token acak. Panel Agen AI sudah mengirim konteks sendiri.")}>
          <Toggle label={tl("Integrasi editor untuk agen")} value={s.ideIntegration} onChange={(v) => set({ ideIntegration: v })} />
        </Row>
        <Row label={tl("Rapikan saat menyimpan")} hint={tl("Prettier untuk JS/TS, JSON, CSS, HTML, Markdown, dan YAML. Aturan di .prettierrc dipakai.")}>
          <Toggle label={tl("Rapikan saat menyimpan")} value={s.formatOnSave} onChange={(v) => set({ formatOnSave: v })} />
        </Row>
        <Row label={tl("Git blame di baris aktif")} hint={tl("Penulis, waktu, dan pesan commit terakhir untuk baris kursor, seperti GitLens.")}>
          <Toggle label={tl("Git blame di baris aktif")} value={s.gitBlame} onChange={(v) => set({ gitBlame: v })} />
        </Row>
        <Row label={tl("Garis bantu indentasi")}>
          <Toggle label={tl("Garis bantu indentasi")} value={s.indentGuides} onChange={(v) => set({ indentGuides: v })} />
        </Row>
        <Row label={tl("Warnai pasangan kurung")} hint={tl("Kurung ( [ { diberi warna per kedalaman supaya pasangannya mudah dilihat.")}>
          <Toggle label={tl("Warnai pasangan kurung")} value={s.bracketColors} onChange={(v) => set({ bracketColors: v })} />
        </Row>
        <Row label={tl("Kotak warna")} hint={tl("Contoh warna di depan #hex, rgb(), dan hsl(); klik untuk memilih warna.")}>
          <Toggle label={tl("Kotak warna")} value={s.colorSwatches} onChange={(v) => set({ colorSwatches: v })} />
        </Row>
        <Row label="Sticky scroll" hint={tl("Baris pembuka fungsi/kelas/blok yang sedang digulir tetap terlihat di atas editor.")}>
          <Toggle label="Sticky scroll" value={s.stickyScroll} onChange={(v) => set({ stickyScroll: v })} />
        </Row>
        <Row label="Emmet" hint={tl("Ketik singkatan seperti ul>li*3 lalu Tab di HTML, CSS, dan JSX.")}>
          <Toggle label="Emmet" value={s.emmet} onChange={(v) => set({ emmet: v })} />
        </Row>
        <Row label={tl("AI Ghost-Text Autocomplete")} hint={tl("Saran kode otomatis abu-abu (FIM) saat mengetik lewat Ollama / BYOK. Tab terima penuh, {word} terima per kata, Esc tutup.", { word: isMac ? "⌘→" : "Ctrl+→" })}>
          <Toggle
            label={tl("AI Ghost-Text Autocomplete")}
            value={(s as Settings & { ghostComplete?: boolean }).ghostComplete ?? true}
            onChange={(v) => set({ ghostComplete: v } as Partial<Settings>)}
          />
        </Row>
        <Row label={tl("Inlay hints")} hint={tl("Tampilkan tipe variabel dan nama parameter dari server bahasa langsung di dalam kode.")}>
          <Toggle label={tl("Inlay hints")} value={s.inlayHints !== false} onChange={(v) => set({ inlayHints: v })} />
        </Row>
        <Row label={tl("Sorot kemunculan simbol")} hint={tl("Sorot semua kemunculan simbol yang sama dengan posisi kursor.")}>
          <Toggle label={tl("Sorot kemunculan simbol")} value={s.occurrencesHighlight !== false} onChange={(v) => set({ occurrencesHighlight: v })} />
        </Row>
        <Row label={tl("Tampilkan spasi")} hint={tl("Tampilkan spasi dan tab sebagai titik dan panah samar.")}>
          <Toggle label={tl("Tampilkan spasi")} value={s.showWhitespace === true} onChange={(v) => set({ showWhitespace: v })} />
        </Row>
        <Row label={tl("Semantic highlighting")} hint={tl("Warnai token (fungsi, parameter, properti, tipe) memakai data semantik dari server bahasa.")}>
          <Toggle label={tl("Semantic highlighting")} value={s.semanticHighlighting !== false} onChange={(v) => set({ semanticHighlighting: v })} />
        </Row>
        <Row label="CodeLens" hint={tl("Tampilkan tautan aksi dari server bahasa di atas simbol (mis. jumlah referensi).")}>
          <Toggle label="CodeLens" value={s.codeLens !== false} onChange={(v) => set({ codeLens: v })} />
        </Row>
        <Row label={tl("Linked editing (HTML/JSX)")} hint={tl("Ubah nama tag pembuka dan penutup HTML/JSX/XML/Vue secara bersamaan.")}>
          <Toggle label={tl("Linked editing (HTML/JSX)")} value={s.linkedEditing !== false} onChange={(v) => set({ linkedEditing: v })} />
        </Row>
        <Row label={tl("Lampu Aksi Cepat (Lightbulb)")} hint={tl("Tampilkan tombol lampu di baris kursor saat ada perbaikan cepat atau diagnostik.")}>
          <Toggle label={tl("Lampu Aksi Cepat (Lightbulb)")} value={s.quickFixLightbulb !== false} onChange={(v) => set({ quickFixLightbulb: v })} />
        </Row>
        <Row label={tl("Modifier multi-cursor")} hint={tl("Tombol klik untuk menambah kursor; tombol sebaliknya dipakai untuk klik-definisi.")}>
          <Segmented
            label={tl("Modifier multi-cursor")}
            value={s.multiCursorModifier ?? "alt"}
            onChange={(v) => set({ multiCursorModifier: v })}
            options={[
              { id: "alt", label: "Alt + Click" },
              { id: "ctrlCmd", label: "Cmd/Ctrl + Click" },
            ]}
          />
        </Row>
        <Row label={tl("Garis kolom (Rulers)")} hint={tl("Tampilkan garis panduan vertikal pada kolom tertentu (mis. 80, 120).")}>
          <Segmented
            label={tl("Garis kolom (Rulers)")}
            value={(s.rulers ?? []).join(",")}
            onChange={(v) => set({ rulers: v ? v.split(",").map(Number).filter(Boolean) : [] })}
            options={[
              { id: "", label: tl("Mati") },
              { id: "80", label: "80" },
              { id: "80,120", label: "80, 120" },
            ]}
          />
        </Row>
        <Row label={tl("Mode pembaca layar")} hint={tl("Umumkan nomor baris, panjang seleksi, dan diagnostik lewat aria-live.")}>
          <Toggle label={tl("Mode pembaca layar")} value={s.screenReaderMode === true} onChange={(v) => set({ screenReaderMode: v })} />
        </Row>
        <Row label={tl("Snippet kustom pengguna")} hint={tl("{n} snippet tersimpan lintas bahasa.", { n: (s.userSnippets ?? []).length })}>
          <button className="btn btn-sm" onClick={() => void import("./SnippetManagerModal").then((m) => m.openSnippetManager())}>
            {tl("Kelola Snippet Pengguna…")}
          </button>
        </Row>
        <Row label={tl("Bungkus baris panjang")}>
          <Toggle label={tl("Bungkus baris")} value={s.wordWrap} onChange={(v) => set({ wordWrap: v })} />
        </Row>
        <Row label="Minimap" hint={tl("Otomatis mati di mode hemat daya.")}>
          <Toggle label="Minimap" value={s.minimap} onChange={(v) => set({ minimap: v })} />
        </Row>
        <Row label={tl("Simpan otomatis")} hint={tl(s.autoSave === "delay" ? "Menyimpan 1,2 detik setelah berhenti mengetik." : s.autoSave === "focus" ? "Menyimpan saat pindah tab atau jendela kehilangan fokus." : "Simpan sendiri dengan Simpan.")}>
          <Segmented
            label={tl("Simpan otomatis")}
            value={s.autoSave}
            onChange={(v) => set({ autoSave: v })}
            options={[
              { id: "off", label: tl("Mati") },
              { id: "delay", label: tl("Setelah jeda") },
              { id: "focus", label: tl("Saat pindah") },
            ]}
          />
        </Row>
        <Row label={tl("Bahasa aplikasi")} hint={tl("Aplikasi dimuat ulang untuk mengganti bahasa.")}>
          <Segmented
            label={tl("Bahasa aplikasi")}
            value={s.language}
            onChange={(v) => void A.setAppLanguage(v)}
            options={[
              { id: "auto", label: tl("Mengikuti sistem") },
              { id: "id", label: "Indonesia" },
              { id: "en", label: "English" },
            ]}
          />
        </Row>
        <Row label={tl("Cek pembaruan otomatis")} hint={tl("Sekali sehari menanyakan versi terbaru ke GitHub Releases. Tidak ada data lain yang dikirim.")}>
          <Toggle label={tl("Cek pembaruan otomatis")} value={s.updateCheck} onChange={(v) => set({ updateCheck: v })} />
        </Row>
        <Row label={tl("Periksa pembaruan")} hint={tl("Windows, macOS, dan Linux (AppImage) bisa memperbarui langsung dari sini; file diverifikasi dengan SHA-512 dari rilis GitHub.")}>
          <button className="btn btn-sm" onClick={() => void A.checkForUpdates(true)}>
            {tl("Periksa sekarang")}
          </button>
        </Row>
        <Row label={tl("RAM & CPU di status bar")} hint={tl("Pemakaian memori dan prosesor Alexel Studio.")}>
          <Toggle label={tl("RAM & CPU di status bar")} value={s.showResources} onChange={(v) => set({ showResources: v })} />
        </Row>
      </section>

      <section className="set-section">
        <h2>
          <Leaf size={16} aria-hidden /> {tl("Mode hemat daya")}
        </h2>
        <p className="hint">{tl("Mengurangi polling, animasi, minimap, dan pemindaian di latar saat laptop memakai baterai.")}</p>
        <Row label={tl("Aktifkan")} hint={power ? `${tl("Sekarang")}: ${power.on_battery ? tl("baterai") : tl("listrik")}${power.percent != null ? ` ${power.percent}%` : ""}${power.low_power_mode ? " · Low Power Mode" : ""}` : undefined}>
          <Segmented
            label={tl("Mode hemat daya")}
            value={s.powerMode}
            onChange={(v) => set({ powerMode: v })}
            options={[
              { id: "auto", label: tl("Otomatis") },
              { id: "on", label: tl("Selalu") },
              { id: "off", label: tl("Mati") },
            ]}
          />
        </Row>
        <div className={`power-state ${saver ? "on" : ""}`}>
          {saver ? <Leaf size={14} /> : power?.on_battery ? <BatteryCharging size={14} /> : <Plug size={14} />}
          {saver ? tl("Hemat daya sedang aktif") : tl("Performa penuh")}
        </div>
      </section>

      <section className="set-section">
        <h2>Git Bot</h2>
        <Row label={tl("Setiap simpan")} hint={tl("Hanya berkas yang disimpan yang di-commit. Dilewati saat merge/rebase, konflik, atau berkas mirip rahasia (.env, .pem).")}>
          <Segmented
            label="Git Bot"
            value={s.gitBot}
            onChange={(v) => set({ gitBot: v })}
            options={[
              { id: "off", label: tl("Mati") },
              { id: "commit", label: "Commit" },
              { id: "push", label: "Commit + push" },
            ]}
          />
        </Row>
      </section>

      <section className="set-section">
        <h2 id="set-agents">{tl("Agen AI")}</h2>
        <Row label={tl("Agen bawaan")} hint={tl("Agen yang dipakai panel Agen AI. Pasang agen lain dari panel Ekstensi → Agen AI.")}>
          <select className="input select" value={s.agent} onChange={(e) => void selectAgent(e.target.value as AgentId)} aria-label={tl("Agen AI")}>
            {visibleAgents(s.acpCommand, s.agent).map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </Row>
        <Row label={tl("Perintah agen ACP")} hint={tl("Untuk agen lain yang mendukung Agent Client Protocol, mis. my-agent --acp. Dijalankan di folder project.")}>
          <input className="input" value={s.acpCommand} placeholder={tl("perintah --acp")} onChange={(e) => set({ acpCommand: e.target.value })} aria-label={tl("Perintah agen ACP")} />
        </Row>
        <Row label={tl("Status {name}", { name: activeAgentInfo.name })} hint={activeAgentStatus?.path ?? undefined}>
          <span className={activeAgentStatus?.installed ? "tone-success-fg" : "tone-danger-fg"}>
            {activeAgentStatus ? (activeAgentStatus.installed ? activeAgentStatus.version || tl("Terpasang") : activeAgentStatus.error || tl("Belum terpasang")) : tl("belum diperiksa")}
          </span>
          <button className="btn btn-sm" onClick={() => void detectAgent(s.agent)}>
            {tl("Periksa ulang")}
          </button>
        </Row>
        <Row label={tl("Tampilkan isi sebelum dikirim")} hint={tl("Setiap pesan, kamu melihat dulu persis teks dan berkas yang akan dikirim ke agen.")}>
          <Toggle label={tl("Konfirmasi kirim")} value={s.claudeConfirm} onChange={(v) => set({ claudeConfirm: v })} />
        </Row>
        <Row label={tl("Tinjau perubahan agen di editor")} hint={tl("Setelah agen mengubah berkas yang terbuka, bagian yang berubah ditandai di editor. Terima atau tolak per bagian.")}>
          <Toggle label={tl("Tinjau perubahan agen")} value={s.agentReview} onChange={(v) => set({ agentReview: v })} />
        </Row>
        <Row label={tl("Sertakan berkas aktif secara bawaan")}>
          <Toggle label={tl("Sertakan berkas aktif")} value={s.claudeIncludeFile} onChange={(v) => set({ claudeIncludeFile: v })} />
        </Row>
        <Row label={tl("Izinkan mode berbahaya")} hint={tl("Menampilkan \"Lewati semua izin\" di pemilih mode: semua edit dan perintah jalan tanpa bertanya. Hanya untuk sandbox tanpa data penting. Tidak pernah jadi mode awal.")}>
          <Toggle
            label={tl("Izinkan mode berbahaya")}
            value={s.allowDangerousModes}
            onChange={(v) => {
              if (!v) return set({ allowDangerousModes: false });
              void confirmDialog(tl("Izinkan mode berbahaya?"), tl("Dengan mode ini agen bisa menghapus berkas atau menjalankan perintah apa pun tanpa bertanya. Aktifkan hanya di sandbox atau VM tanpa data penting."), tl("Izinkan"), true).then((ok) => ok && set({ allowDangerousModes: true }));
            }}
          />
        </Row>
        <Row label={tl("Model untuk AI inline")} hint={tl("Cepat memakai model ringan dengan effort rendah (±15 detik). Bawaan mengikuti model agen aktif, bisa beberapa menit.")}>
          <Segmented
            label={tl("Model AI inline")}
            value={s.claudeInlineModel}
            onChange={(v) => set({ claudeInlineModel: v })}
            options={[
              { id: "fast", label: tl("Cepat") },
              { id: "default", label: tl("Bawaan") },
            ]}
          />
        </Row>
        <h3 className="set-sub">{tl("Opsi model & izin (bawaan)")}</h3>
        {agentModeChoices.length > 0 && (
          <Row label={tl("Mode izin bawaan")} hint={agentModeChoices.find((m) => m.id === agentModeValue)?.hint}>
            <Segmented label={tl("Mode izin")} value={agentModeValue} onChange={setAgentMode} options={agentModeChoices.map((m) => ({ id: m.id, label: m.label }))} />
          </Row>
        )}
        <Row label={tl("Model bawaan")} hint={tl("Bisa diganti per percakapan dari bawah kotak pesan.")}>
          <select className="input select" value={agentModelValue} onChange={(e) => setAgentModel(e.target.value)} aria-label={tl("Model bawaan")}>
            {agentModelChoices.map((m) => (
              <option key={m.value} value={m.value}>
                {m.displayName}
              </option>
            ))}
          </select>
        </Row>
        {agentEffortLevels !== null && (
          <Row label={tl("Effort bawaan")} hint={tl("Effort lebih tinggi = berpikir lebih lama dan lebih teliti.")}>
            <select className="input select" value={agentEffortValue} onChange={(e) => setAgentEffort(e.target.value)} aria-label={tl("Effort bawaan")}>
              {agentEffortOptions.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.label}
                </option>
              ))}
            </select>
          </Row>
        )}
      </section>

      <LanguageServers />

      <CodebaseIntelligenceSettings />

      <ExtensionSettings />

      <section className="set-section">
        <h2>{tl("Terminal & berkas")}</h2>
        <Row label={tl("Ukuran huruf terminal")}>
          <div className="stepper">
            <button className="btn btn-sm" onClick={() => set({ terminalFontSize: Math.max(9, s.terminalFontSize - 1) })} aria-label={tl("Perkecil")}>−</button>
            <span className="mono">{s.terminalFontSize}px</span>
            <button className="btn btn-sm" onClick={() => set({ terminalFontSize: Math.min(24, s.terminalFontSize + 1) })} aria-label={tl("Perbesar")}>+</button>
          </div>
        </Row>
        <Row label={tl("Tanya sebelum memindah ke Trash")}>
          <Toggle label={tl("Konfirmasi hapus")} value={s.confirmDelete} onChange={(v) => set({ confirmDelete: v })} />
        </Row>
      </section>

      <section className="set-section" id="set-security">
        <h2>{tl("Keamanan & Kepercayaan")}</h2>
        <Row label={tl("Pusat Keamanan & Kepercayaan")} hint={tl("Kelola folder terpercaya, ekstensi berkode, cakupan server MCP, integritas pembaruan, keychain OS, dan log audit izin.")}>
          <button className="btn btn-sm" onClick={A.openSecurityCenter}>
            {tl("Buka Pusat Keamanan")}
          </button>
        </Row>
      </section>

      <SyncAndGitHubSettings />

      <section className="set-section" id="set-profiles">
        <h2>{tl("Profil")}</h2>
        <Profiles />
      </section>

      <section className="set-section" id="set-keys">
        <h2>{tl("Shortcut keyboard")}</h2>
        <p className="hint">{tl("Klik Ubah lalu tekan kombinasi baru. Esc membatalkan, Backspace melepas shortcut.")}</p>
        <Keybindings />
      </section>

      <section className="set-section">
        <button className="btn btn-danger btn-sm" onClick={A.resetSettings}>
          {tl("Kembalikan semua pengaturan")}
        </button>
      </section>
    </div>
  );
}

function SyncAndGitHubSettings() {
  const [ghUser, setGhUser] = useState<string | null>(null);
  const [ghBusy, setGhBusy] = useState(false);
  const [deviceCode, setDeviceCode] = useState<{ userCode: string; verificationUri: string } | null>(null);
  const [pat, setPat] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [gistId, setGistId] = useState("");
  const [gitUrl, setGitUrl] = useState("");

  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    const load = () => {
      void api
        .ghStatus()
        .then((st) => {
          if (aliveRef.current) setGhUser(st.authenticated ? st.user?.login ?? "authenticated" : null);
        })
        .catch(() => {});
    };
    load();
    window.addEventListener("alexel:gh-auth", load);
    const unsubCode = on<{ userCode: string; verificationUri: string }>("github-auth-code", (p) => {
      if (aliveRef.current) setDeviceCode(p);
    });
    return () => {
      aliveRef.current = false;
      window.removeEventListener("alexel:gh-auth", load);
      void unsubCode.then((fn) => fn());
    };
  }, []);

  const refreshGh = async () => {
    const st = await api.ghStatus().catch(() => null);
    if (aliveRef.current) {
      setGhUser(st?.authenticated ? st.user?.login ?? "authenticated" : null);
    }
  };

  const ghLogout = async () => {
    const ok = await confirmDialog(
      tl("Keluar dari akun GitHub?"),
      tl("Token GitHub di OS Keychain dan sesi gh CLI akan dihapus."),
      tl("Keluar"),
      true
    );
    if (!ok) return;
    try {
      await api.ghLogout();
      await refreshGh();
      window.dispatchEvent(new Event("alexel:gh-auth"));
      toast(tl("Berhasil keluar dari akun GitHub."), "info");
    } catch (e) {
      toast(errMsg(e), "error");
    }
  };

  const ghLoginPat = async () => {
    if (ghBusy || !pat.trim()) return;
    setGhBusy(true);
    try {
      await api.ghLoginToken(pat.trim());
      if (!aliveRef.current) return;
      setPat("");
      await refreshGh();
      window.dispatchEvent(new Event("alexel:gh-auth"));
      toast(tl("Berhasil masuk ke GitHub."), "success");
    } catch (e) {
      if (aliveRef.current) toast(errMsg(e), "error");
    } finally {
      if (aliveRef.current) setGhBusy(false);
    }
  };

  const cancelRef = useRef(false);

  const cancelGhLogin = async () => {
    cancelRef.current = true;
    try {
      await api.ghLoginCancel();
    } catch {
      /* abaikan */
    }
    if (!aliveRef.current) return;
    setDeviceCode(null);
    setGhBusy(false);
  };

  const ghLoginWeb = async () => {
    if (ghBusy) return;
    cancelRef.current = false;
    setGhBusy(true);
    try {
      const st = await api.ghLoginWeb();
      if (!aliveRef.current) return;
      setDeviceCode(null);
      setGhUser(st.authenticated ? st.user?.login ?? "authenticated" : null);
      toast(tl("Berhasil masuk ke GitHub sebagai @{user}", { user: st.user?.login ?? "" }), "success");
      window.dispatchEvent(new Event("alexel:gh-auth"));
    } catch (e) {
      if (aliveRef.current) {
        setDeviceCode(null);
        if (!cancelRef.current) toast(errMsg(e), "error");
      }
    } finally {
      cancelRef.current = false;
      if (aliveRef.current) setGhBusy(false);
    }
  };

  return (
    <section className="set-section" id="set-sync">
      <h2>{tl("Akun GitHub & Sinkronisasi")}</h2>
      <Row label={tl("Akun GitHub")} hint={tl("Masuk via GitHub OAuth Browser atau PAT terenkripsi di OS Keychain untuk PR, Issues, Clone, & Gist Sync.")}>
        {ghUser ? (
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <span className="tone-success-fg">@{ghUser}</span>
            <button type="button" className="btn btn-sm" onClick={() => void ghLogout()}>
              {tl("Keluar")}
            </button>
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 6, width: "100%", alignItems: "flex-end" }}>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", justifyContent: "flex-end", width: "100%" }}>
              <button type="button" className="btn btn-sm btn-primary" disabled={ghBusy} onClick={() => void ghLoginWeb()}>
                {ghBusy ? tl("Menunggu otorisasi…") : tl("Masuk via Browser")}
              </button>
              {ghBusy && (
                <button type="button" className="btn btn-sm" onClick={() => void cancelGhLogin()}>
                  {tl("Batal")}
                </button>
              )}
              <input
                type="password"
                className="input"
                aria-label={tl("Personal Access Token GitHub")}
                placeholder="PAT (ghp_...)"
                value={pat}
                disabled={ghBusy}
                onChange={(e) => setPat(e.target.value)}
              />
              <button
                type="button"
                className="btn btn-sm"
                disabled={ghBusy || !pat.trim()}
                onClick={() => void ghLoginPat()}
              >
                {tl("Simpan PAT")}
              </button>
            </div>
            {deviceCode && (
              <div className="gh-device-code" style={{ width: "100%" }}>
                <div>
                  {tl("Masukkan kode di browser")}: <strong className="mono">{deviceCode.userCode}</strong>{" "}
                  <button
                    type="button"
                    className="btn btn-xs"
                    onClick={() =>
                      void navigator.clipboard
                        ?.writeText(deviceCode.userCode)
                        .then(() => toast(tl("Disalin"), "success"))
                        .catch(() => toast(tl("Tidak bisa menyalin ke clipboard."), "error"))
                    }
                  >
                    {tl("Salin")}
                  </button>
                </div>
                {deviceCode.verificationUri && (
                  <div className="hint" style={{ fontSize: 11, marginTop: 4 }}>
                    <button type="button" className="link" onClick={() => void openExternal(deviceCode.verificationUri)}>
                      {deviceCode.verificationUri}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </Row>
      <Row label={tl("Passphrase Enkripsi (AES-256-GCM)")} hint={tl("Opsional (direkomendasikan). Semua API key & secrets.json selalu dikecualikan dari sync.")}>
        <input
          type="password"
          className="input"
          aria-label={tl("Passphrase enkripsi sync")}
          placeholder={tl("Passphrase opsional…")}
          value={passphrase}
          onChange={(e) => setPassphrase(e.target.value)}
        />
      </Row>
      <Row label={tl("GitHub Gist Sync")} hint={tl("Simpan atau pulihkan pengaturan & skill global ke Gist pribadi.")}>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", justifyContent: "flex-end", width: "100%" }}>
          <input
            className="input"
            aria-label={tl("GitHub Gist ID")}
            placeholder={tl("Gist ID (kosong = buat baru)")}
            value={gistId}
            onChange={(e) => setGistId(e.target.value)}
          />
          <button
            type="button"
            className="btn btn-sm"
            onClick={() =>
              void api
                .syncPushGist(gistId || undefined, passphrase || undefined)
                .then((r) => {
                  setGistId(r.gistId);
                  toast(tl("Sync ke Gist berhasil: {id}", { id: r.gistId }), "success");
                })
                .catch((e) => toast(errMsg(e), "error"))
            }
          >
            {tl("Push Gist")}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={!gistId.trim()}
            onClick={() =>
              void api
                .syncPullGist(gistId, passphrase || undefined)
                .then((r) => toast(tl("Sync dipulihkan ({n} skills)", { n: r.skillsRestored }), "success"))
                .catch((e) => toast(errMsg(e), "error"))
            }
          >
            {tl("Pull Gist")}
          </button>
        </div>
      </Row>
      <Row label={tl("Private Git Repo Sync")} hint={tl("Sinkronkan ke repositori Git pribadi (https:// atau ssh://).")}>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", justifyContent: "flex-end", width: "100%" }}>
          <input
            className="input"
            aria-label={tl("URL repo Git sync")}
            placeholder="https://github.com/user/dotfiles.git"
            value={gitUrl}
            onChange={(e) => setGitUrl(e.target.value)}
          />
          <button
            type="button"
            className="btn btn-sm"
            disabled={!gitUrl.trim()}
            onClick={() => void api.syncPushGit(gitUrl, passphrase || undefined).then(() => toast(tl("Push Git sync berhasil"), "success")).catch((e) => toast(errMsg(e), "error"))}
          >
            {tl("Push Git")}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={!gitUrl.trim()}
            onClick={() => void api.syncPullGit(gitUrl, passphrase || undefined).then(() => toast(tl("Pull Git sync berhasil"), "success")).catch((e) => toast(errMsg(e), "error"))}
          >
            {tl("Pull Git")}
          </button>
        </div>
      </Row>
      <Row label={tl("Ekspor & Impor Bundle JSON")}>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", justifyContent: "flex-end" }}>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() =>
              void api
                .syncExport(passphrase || undefined)
                .then((txt) => {
                  if (!navigator.clipboard?.writeText) throw new Error(tl("Tidak bisa menyalin ke clipboard."));
                  return navigator.clipboard.writeText(txt).then(() => toast(tl("Bundle sync disalin ke clipboard"), "success"));
                })
                .catch((e) => toast(errMsg(e), "error"))
            }
          >
            {tl("Salin Bundle Sync")}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() =>
              void promptDialog(tl("Impor Bundle Sync"), {
                message: tl("Tempel JSON bundle sync yang diekspor dari perangkat lain."),
                placeholder: '{"version":1,...}',
                okLabel: tl("Impor"),
              }).then((txt) => {
                if (!txt) return;
                return api
                  .syncImport(txt, passphrase || undefined)
                  .then((r) => toast(tl("Sync dipulihkan ({n} skills)", { n: r.skillsRestored }), "success"))
                  .catch((e) => toast(errMsg(e), "error"));
              })
            }
          >
            {tl("Impor Bundle Sync")}
          </button>
        </div>
      </Row>
    </section>
  );
}

const EMBED_PROVIDER_DEFAULTS: Record<EmbeddingProvider, { model: string; baseUrl: string; needsKey: boolean; hasUrl: boolean }> = {
  none: { model: "", baseUrl: "", needsKey: false, hasUrl: false },
  ollama: { model: "nomic-embed-text", baseUrl: "http://127.0.0.1:11434", needsKey: false, hasUrl: true },
  onnx: { model: "Xenova/all-MiniLM-L6-v2", baseUrl: "", needsKey: false, hasUrl: false },
  openai: { model: "text-embedding-3-small", baseUrl: "https://api.openai.com/v1", needsKey: true, hasUrl: true },
  voyage: { model: "voyage-code-3", baseUrl: "https://api.voyageai.com/v1", needsKey: true, hasUrl: true },
  gemini: { model: "text-embedding-004", baseUrl: "https://generativelanguage.googleapis.com/v1beta", needsKey: true, hasUrl: true },
};

function CodebaseIntelligenceSettings() {
  const root = useStore((s) => s.root);
  const [stats, setStats] = useState<CodebaseIndexStats | null>(null);
  const [cfg, setCfg] = useState<EmbeddingConfigView | null>(null);
  const [provider, setProvider] = useState<EmbeddingProvider>("none");
  const [model, setModel] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [autoEmbed, setAutoEmbed] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [sanitizedNote, setSanitizedNote] = useState<string | null>(null);
  const [busy, setBusy] = useState<"reindex" | "save" | "test" | "embed" | null>(null);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  useEffect(() => {
    let alive = true;
    void api
      .codebaseEmbedConfigGet()
      .then((c) => {
        if (!alive) return;
        setCfg(c);
        setProvider(c.provider);
        setModel(c.model);
        setBaseUrl(c.baseUrl);
        setAutoEmbed(c.autoEmbed);
      })
      .catch((e) => {
        if (alive) toast(errMsg(e), "error");
      });
    if (root) {
      void api
        .codebaseIndexStats(root)
        .then((st) => {
          if (alive) setStats(st);
        })
        .catch((e) => {
          if (alive) toast(errMsg(e), "error");
        });
    } else {
      setStats(null);
    }
    return () => {
      alive = false;
    };
  }, [root]);

  const onProviderChange = (next: EmbeddingProvider) => {
    setProvider(next);
    const def = EMBED_PROVIDER_DEFAULTS[next];
    setModel(def.model);
    setBaseUrl(def.baseUrl);
    setApiKey("");
    setSanitizedNote(null);
  };

  const meta = EMBED_PROVIDER_DEFAULTS[provider];
  const savedHasKey = cfg?.hasKeyByProvider?.[provider] ?? false;
  const hasUnsaved =
    cfg !== null &&
    (cfg.provider !== provider ||
      cfg.model !== model ||
      cfg.baseUrl !== baseUrl ||
      cfg.autoEmbed !== autoEmbed ||
      apiKey.trim().length > 0);

  const save = async (clearKey = false) => {
    setBusy("save");
    try {
      const submitted = {
        provider,
        model: model.trim(),
        baseUrl: baseUrl.trim().replace(/\/+$/, ""),
        autoEmbed,
      };
      const next = await api.codebaseEmbedConfigSave({
        provider,
        model,
        baseUrl,
        autoEmbed,
        ...(clearKey ? { apiKey: null } : apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      });
      if (!aliveRef.current) return;
      setCfg(next);
      setProvider(next.provider);
      setModel(next.model);
      setBaseUrl(next.baseUrl);
      setAutoEmbed(next.autoEmbed);
      setApiKey("");
      const wasSanitized =
        next.provider !== submitted.provider ||
        next.model !== submitted.model ||
        (EMBED_PROVIDER_DEFAULTS[next.provider].hasUrl && next.baseUrl !== submitted.baseUrl) ||
        next.autoEmbed !== submitted.autoEmbed;
      setSanitizedNote(
        wasSanitized
          ? lang === "en"
            ? "Invalid or empty values were reset to safe defaults."
            : "Nilai tidak valid atau kosong disesuaikan ke bawaan."
          : null
      );
      toast(
        wasSanitized
          ? lang === "en"
            ? "Embedding configuration saved (invalid values reset to defaults)."
            : "Konfigurasi embedding disimpan (nilai tidak valid disesuaikan ke bawaan)."
          : tl("Konfigurasi embedding disimpan."),
        wasSanitized ? "info" : "success"
      );
      if (root) {
        void api
          .codebaseIndexStats(root)
          .then((st) => {
            if (aliveRef.current) setStats(st);
          })
          .catch((e) => {
            if (aliveRef.current) toast(errMsg(e), "error");
          });
      }
    } catch (e) {
      if (aliveRef.current) toast(errMsg(e), "error");
    } finally {
      if (aliveRef.current) setBusy(null);
    }
  };

  const testEmbed = async () => {
    setBusy("test");
    try {
      const res = await api.codebaseEmbedTest({
        provider,
        model,
        baseUrl,
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      });
      if (!aliveRef.current) return;
      if (res.ok) {
        toast(tl("Embedding siap: {model} ({dims} dimensi, {ms}ms)", { model: res.model || res.provider, dims: res.dims ?? 0, ms: res.latencyMs }), "success");
      } else {
        toast(tl("Gagal uji embedding: {error}", { error: res.error ?? "error" }), "error");
      }
    } catch (e) {
      if (aliveRef.current) toast(errMsg(e), "error");
    } finally {
      if (aliveRef.current) setBusy(null);
    }
  };

  const reindex = async () => {
    if (!root) return;
    setBusy("reindex");
    try {
      const r = await api.codebaseReindex(root);
      if (!aliveRef.current) return;
      toast(tl("Indeks codebase diperbarui ({files} berkas, {symbols} simbol)", { files: r.files, symbols: r.symbols }), "success");
      const st = await api.codebaseIndexStats(root);
      if (aliveRef.current) setStats(st);
    } catch (e) {
      if (aliveRef.current) toast(errMsg(e), "error");
    } finally {
      if (aliveRef.current) setBusy(null);
    }
  };

  const buildEmbeddings = async () => {
    if (!root) return;
    setBusy("embed");
    try {
      const r = await api.codebaseEmbedSync(root);
      if (!aliveRef.current) return;
      if (r.error) toast(tl("Gagal uji embedding: {error}", { error: r.error }), "error");
      else toast(tl("Embedding selesai: {embedded} baru, {skipped} dilewati ({total} berkas)", { embedded: r.embedded, skipped: r.skipped, total: r.total }), "success");
      const st = await api.codebaseIndexStats(root);
      if (aliveRef.current) setStats(st);
    } catch (e) {
      if (aliveRef.current) toast(errMsg(e), "error");
    } finally {
      if (aliveRef.current) setBusy(null);
    }
  };

  return (
    <section className="set-section" id="set-codebase">
      <h2>{tl("Codebase Intelligence (Worker AST + SQLite FTS5)")}</h2>
      <p className="hint">{tl("Indeks simbol, graf panggilan (Call Hierarchy), dan retrieval @codebase berjalan terisolasi di worker proses tersendiri.")}</p>

      {stats && (
        <div className="ci-badges">
          <span className={`ci-badge ${stats.workerIsolated ? "is-ok" : ""}`}>
            {stats.workerIsolated ? `Worker PID ${stats.workerPid ?? ""}` : "SQLite FTS5"}
          </span>
          <span className="ci-badge">{stats.files} files</span>
          <span className="ci-badge">{stats.symbols} symbols</span>
          <span className="ci-badge">{stats.calls} calls</span>
          <span className="ci-badge">{stats.embeddings} vectors</span>
        </div>
      )}

      <Row label={tl("Status Indeks Workspace")} hint={root ?? tl("Buka folder project dulu.")}>
        <button type="button" className="btn btn-sm" disabled={!root || busy !== null} onClick={() => void reindex()}>
          {tl("Indeks ulang")}
        </button>
      </Row>

      <Row
        label={tl("Provider Embedding (Hybrid Semantic)")}
        hint={tl("Opsional. Jika mati atau offline, pencarian otomatis memakai SQLite FTS5 BM25 + AST lokal.")}
      >
        <select
          className="input select"
          aria-label={tl("Provider Embedding (Hybrid Semantic)")}
          value={provider}
          onChange={(e) => onProviderChange(e.target.value as EmbeddingProvider)}
        >
          <option value="none">{tl("Mati (BM25 + AST lokal saja)")}</option>
          <option value="ollama">{tl("Ollama (Lokal — nomic-embed-text)")}</option>
          <option value="onnx">{tl("ONNX Runtime (Lokal)")}</option>
          <option value="openai">{tl("OpenAI (BYOK)")}</option>
          <option value="voyage">{tl("Voyage AI (BYOK)")}</option>
          <option value="gemini">{tl("Google Gemini (BYOK)")}</option>
        </select>
      </Row>

      {provider !== "none" && (
        <>
          <Row label={tl("Model Embedding")}>
            <input
              className="input"
              aria-label={tl("Model Embedding")}
              value={model}
              placeholder={meta.model}
              onChange={(e) => {
                setModel(e.target.value);
                setSanitizedNote(null);
              }}
            />
          </Row>
          {meta.hasUrl && (
            <Row label={tl("Base URL Embedding")}>
              <input
                className="input"
                aria-label={tl("Base URL Embedding")}
                value={baseUrl}
                placeholder={meta.baseUrl}
                onChange={(e) => {
                  setBaseUrl(e.target.value);
                  setSanitizedNote(null);
                }}
              />
            </Row>
          )}
          {meta.needsKey && (
            <Row
              label={tl("API Key Embedding")}
              hint={tl("Disimpan terenkripsi di OS Keychain (tidak pernah dikirim balik ke UI). Kosongkan untuk mempertahankan key tersimpan.")}
            >
              <div style={{ display: "flex", gap: 6, alignItems: "center", justifyContent: "flex-end", width: "100%" }}>
                {savedHasKey && <span className="tone-success-fg">{tl("Key tersimpan")}</span>}
                <input
                  type="password"
                  className="input"
                  aria-label={tl("API Key Embedding")}
                  placeholder={tl("Masukkan API key…")}
                  value={apiKey}
                  onChange={(e) => {
                    setApiKey(e.target.value);
                    setSanitizedNote(null);
                  }}
                />
                {savedHasKey && (
                  <button type="button" className="btn btn-sm btn-ghost" disabled={busy !== null} onClick={() => void save(true)}>
                    {tl("Hapus Key")}
                  </button>
                )}
              </div>
            </Row>
          )}
          <Row label={tl("Bangun embedding otomatis saat reindex")}>
            <Toggle
              label={tl("Bangun embedding otomatis saat reindex")}
              value={autoEmbed}
              onChange={(v) => {
                setAutoEmbed(v);
                setSanitizedNote(null);
              }}
            />
          </Row>
        </>
      )}

      {(hasUnsaved || sanitizedNote) && (
        <p className="hint" role="status" style={{ marginTop: 4 }}>
          {hasUnsaved
            ? lang === "en"
              ? "Unsaved changes — save configuration before building embeddings."
              : "Ada perubahan belum disimpan — simpan konfigurasi sebelum membangun embedding."
            : sanitizedNote}
        </p>
      )}

      <Row label="">
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", justifyContent: "flex-end" }}>
          <button type="button" className="btn btn-sm btn-primary" disabled={busy !== null} onClick={() => void save(false)}>
            {tl("Simpan Konfigurasi")}
          </button>
          {provider !== "none" && (
            <>
              <button type="button" className="btn btn-sm" disabled={busy !== null} onClick={() => void testEmbed()}>
                {tl("Uji Embedding")}
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={!root || busy !== null || hasUnsaved || !cfg || cfg.provider === "none"}
                title={
                  hasUnsaved
                    ? lang === "en"
                      ? "Save configuration first"
                      : "Simpan konfigurasi terlebih dahulu"
                    : undefined
                }
                onClick={() => void buildEmbeddings()}
              >
                {tl("Bangun Embedding Sekarang")}
              </button>
            </>
          )}
        </div>
      </Row>
    </section>
  );
}
