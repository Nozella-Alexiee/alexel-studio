// Halaman detail ekstensi (tab di editor): README, changelog, kecocokan, versi, pasang/perbarui/hapus.

import { BadgeCheck, Download, ExternalLink, Star } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { installExtension, removeExtension, revokeTrust, trustExtension } from "../extensions/install";
import { featureSections } from "../extensions/featureList";
import { useExtHost } from "../exthost/state";
import { useStore } from "../state/store";
import { fetchDetails, type Details } from "../extensions/market";
import { cmpVersion, useExtensions } from "../extensions/registry";
import { Segmented, Spinner } from "../components/ui";
import { errMsg, openExternal } from "../lib/ipc";
import { renderRemoteMarkdown } from "../lib/markdown";
import { lang, tl } from "../i18n";

function formatDownloads(n: number): string {
  const isEn = lang === "en";
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} ${isEn ? "M" : "jt"}`;
  if (n >= 1e3) return `${Math.round(n / 1e3)} ${isEn ? "K" : "rb"}`;
  return String(n);
}
import { CompatBadge, contribList } from "./CompatBadge";

export const EXT_TAB_PREFIX = "alexel:ext:";

/** Parse id tab detail ekstensi: `"ns.name"`, `"ns.name@registryId"`, atau `"ns.name?registry=registryId"`. */
export function parseExtensionTabId(raw: string): { id: string; namespace: string; name: string; registryId: string | null } {
  const clean = raw.startsWith(EXT_TAB_PREFIX) ? raw.slice(EXT_TAB_PREFIX.length) : raw;
  let extId = clean;
  let registryId: string | null = null;
  const qIdx = clean.indexOf("?");
  if (qIdx >= 0) {
    extId = clean.slice(0, qIdx);
    const params = new URLSearchParams(clean.slice(qIdx + 1));
    registryId = params.get("registry") || params.get("registryId") || null;
  } else {
    const atIdx = clean.indexOf("@");
    if (atIdx >= 0) {
      extId = clean.slice(0, atIdx);
      registryId = clean.slice(atIdx + 1) || null;
    }
  }
  const [namespace, ...rest] = extId.split(".");
  return { id: extId, namespace: namespace ?? "", name: rest.join("."), registryId };
}

/** Bentuk id tab detail ekstensi yang membawa `registryId` opsional (`alexel:ext:ns.name@registryId`). */
export function formatExtensionTabId(namespace: string, name: string, registryId?: string | null): string {
  const base = `${EXT_TAB_PREFIX}${namespace}.${name}`;
  return registryId ? `${base}@${registryId}` : base;
}

export default function ExtensionDetail({ id }: { id: string }) {
  const { id: extId, namespace: ns, name, registryId: tabRegistryId } = useMemo(() => parseExtensionTabId(id), [id]);
  const [d, setD] = useState<Details | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tab, setTab] = useState<"readme" | "features" | "changelog">("readme");
  const [version, setVersion] = useState("");
  const [busy, setBusy] = useState(false);
  const installed = useExtensions((s) => s.list.find((e) => e.id === extId));
  const trusted = useStore((s) => s.settings.trustedExts.some((x) => x.toLowerCase() === extId.toLowerCase()));
  const activated = useExtHost((s) => s.activated[extId]);
  const failed = useExtHost((s) => s.failed[extId]);
  const effectiveRegistryId = tabRegistryId ?? (installed?.sourceKind === "registry" ? installed.registryId ?? null : null);

  useEffect(() => {
    let alive = true;
    setD(null);
    setErr(null);
    fetchDetails(ns, name, effectiveRegistryId)
      .then((x) => {
        if (!alive) return;
        setD(x);
        setVersion(x.version);
      })
      .catch((e) => alive && setErr(errMsg(e)));
    return () => {
      alive = false;
    };
  }, [ns, name, effectiveRegistryId]);

  const html = useMemo(
    () => (d && tab !== "features" ? renderRemoteMarkdown(tab === "readme" ? d.readme : d.changelog, d.assetBaseUrl ?? undefined) : ""),
    [d, tab]
  );
  const sections = useMemo(() => featureSections(d?.contributes ?? null), [d]);

  if (err) return <div className="ext-detail pad"><p className="hint">{tl("Gagal menghubungi registry ekstensi: {error}", { error: err })}</p></div>;
  if (!d) return <div className="ext-detail pad"><Spinner /></div>;

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };
  const targetRegistryId = d.registryId ?? effectiveRegistryId;
  const hasUpdate = installed && installed.sourceKind !== "vsix-file" && installed.sourceKind !== "vsix-url" && cmpVersion(d.version, installed.version) > 0;
  const canInstall = d.compat.level !== "none";
  const onClick = (e: React.MouseEvent) => {
    const a = (e.target as HTMLElement).closest("a");
    if (!a) return;
    e.preventDefault();
    const href = a.getAttribute("href") ?? "";
    if (/^https?:|^mailto:/.test(href)) void openExternal(href);
  };

  return (
    <div className="ext-detail">
      <header className="ext-detail-head">
        {d.icon && <img className="ext-detail-icon" src={d.icon} alt="" referrerPolicy="no-referrer" />}
        <div className="ext-detail-title">
          <h1>
            {d.displayName} {d.verified && <BadgeCheck size={16} className="tone-success-fg" aria-label={tl("Penerbit terverifikasi")} />}
          </h1>
          <div className="ext-meta">
            <span>{d.publisher}</span>
            {d.registryName && <span>· {d.registryName}</span>}
            <span>
              · <Download size={11} aria-hidden /> {formatDownloads(d.downloads)}
            </span>
            {d.rating != null && (
              <span>
                · <Star size={11} aria-hidden /> {d.rating.toFixed(1)} ({d.reviews})
              </span>
            )}
            {d.license && <span>· {d.license}</span>}
          </div>
          <p className="ext-detail-desc">{d.description}</p>
          <div className="ext-detail-compat">
            <CompatBadge compat={d.compat} />
            {d.compat.data.length > 0 && <span className="hint">{contribList(d.compat)}</span>}
          </div>
          {d.compat.alt && <p className="hint ext-alt">{tl(d.compat.alt)}</p>}
          {installed?.hasCode && (
            <p className="hint ext-alt">
              {trusted ? (activated !== undefined ? tl("Kode berjalan (aktif dalam {ms} ms).", { ms: activated }) : failed ? tl("Gagal aktif: {error}", { error: failed }) : tl("Kode dipercaya; aktif saat dibutuhkan.")) : tl("Kode belum diizinkan berjalan.")}{" "}
              <button className="ext-link" onClick={() => (trusted ? revokeTrust(installed.id) : void trustExtension(installed))}>
                {trusted ? tl("Cabut izin") : tl("Percayai & jalankan")}
              </button>
            </p>
          )}
          {d.compat.level === "none" && !d.compat.alt && <p className="hint ext-alt">{tl("Ekstensi ini hanya berisi fitur yang butuh kode ekstensi, jadi tidak bisa dipasang di Alexel Studio.")}</p>}
        </div>
        <div className="ext-detail-actions">
          {installed ? (
            <>
              {hasUpdate && (
                <button className="btn btn-primary" disabled={busy} onClick={() => void act(() => installExtension(ns, name, { quiet: true, registryId: targetRegistryId }))}>
                  {busy ? <Spinner size={11} /> : tl("Perbarui ke {v}", { v: d.version })}
                </button>
              )}
              <button className="btn" disabled={busy} onClick={() => void act(() => removeExtension(installed))}>
                {tl("Hapus")}
              </button>
              <span className="hint">{tl("Terpasang")} v{installed.version}</span>
            </>
          ) : (
            <>
              <button
                className="btn btn-primary"
                disabled={busy || !canInstall}
                onClick={() => void act(() => installExtension(ns, name, { version: version !== d.version ? version : undefined, registryId: targetRegistryId }))}
              >
                {busy ? <Spinner size={11} /> : tl("Pasang")}
              </button>
              {d.versions.length > 1 && (
                <select className="input ext-ver" value={version} onChange={(e) => setVersion(e.target.value)} aria-label={tl("Versi")}>
                  {d.versions.slice(0, 40).map((v) => (
                    <option key={v} value={v}>
                      v{v}
                    </option>
                  ))}
                </select>
              )}
            </>
          )}
          {d.homepage && (
            <button className="btn btn-ghost" onClick={() => void openExternal(d.homepage!)}>
              <ExternalLink size={12} aria-hidden /> {tl("Situs")}
            </button>
          )}
        </div>
      </header>
      <Segmented label={tl("Bagian")} value={tab} onChange={setTab} options={[{ id: "readme", label: tl("Detail") }, { id: "features", label: tl("Fitur") }, { id: "changelog", label: "Changelog" }]} />
      {tab === "features" ? (
        <div className="ext-features">
          {sections.length ? (
            sections.map((s) => (
              <section key={s.id}>
                <h3>{s.title}</h3>
                <table className="ext-feat-table">
                  <tbody>
                    {s.rows.slice(0, 200).map((r, i) => (
                      <tr key={i}>
                        <td className="ext-feat-name">{r.name}</td>
                        <td className="ext-feat-detail">{r.detail}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            ))
          ) : (
            <p className="hint pad">{tl("Tidak ada daftar fitur.")}</p>
          )}
        </div>
      ) : html ? <article className="md-preview ext-readme" onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} /> : <p className="hint pad">{tl("Tidak ada isi.")}</p>}
    </div>
  );
}
