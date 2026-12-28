import { CaseSensitive, ChevronDown, ChevronRight, FileText, ListCollapse, Regex, Replace, WholeWord } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import * as A from "../app/actions";
import { FileIcon } from "../components/FileIcon";
import { Empty, IconButton, Spinner } from "../components/ui";
import * as docs from "../editor/documents";
import { globMatch } from "../lib/glob";
import { api, errMsg } from "../lib/ipc";
import { basename, isInside, relative } from "../lib/paths";
import type { SearchMatch, SearchResult } from "../lib/types";
import { confirmDialog, getState, toast, useStore } from "../state/store";
import { useRemote } from "../remote/RemotePanel";
import { lang, tl } from "../i18n";

const MAX_MATCHES = 3000;

export function splitGlobPatterns(raw: string): string[] {
  const out: string[] = [];
  let cur = "";
  let braces = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === "{") braces++;
    else if (ch === "}" && braces > 0) braces--;
    else if (ch === "," && braces === 0) {
      const t = cur.trim();
      if (t) out.push(t);
      cur = "";
      continue;
    }
    cur += ch;
  }
  const t = cur.trim();
  if (t) out.push(t);
  return out;
}

export function parseSearchGlobs(include?: string | null): { includes: string[]; excludes: string[] } {
  const includes: string[] = [];
  const excludes: string[] = [];
  if (!include) return { includes, excludes };
  for (const tok of splitGlobPatterns(include)) {
    const isExclude = tok.startsWith("!");
    const pat = (isExclude ? tok.slice(1) : tok).trim().replace(/\\/g, "/").replace(/^(?:\.\/|\/)+/, "");
    if (!pat) continue;
    const hasGlob = /[*?[{]/.test(pat);
    if (pat.endsWith("/")) {
      const norm = pat.slice(0, -1).includes("/") ? `${pat}**` : `**/${pat}**`;
      (isExclude ? excludes : includes).push(norm);
    } else if (pat.startsWith(".") && !hasGlob && !pat.includes("/")) {
      (isExclude ? excludes : includes).push(`*${pat}`);
    } else if (!hasGlob && !pat.includes("/")) {
      if (isExclude) excludes.push(pat, `**/${pat}/**`);
      else includes.push(`*${pat}*`, `**/*${pat}*/**`);
    } else {
      (isExclude ? excludes : includes).push(pat);
    }
  }
  return { includes, excludes };
}

export function matchSearchGlob(relPath: string, parsed: { includes: string[]; excludes: string[] }): boolean {
  if (parsed.includes.length && !parsed.includes.some((g) => globMatch(g, relPath))) return false;
  if (parsed.excludes.length && parsed.excludes.some((g) => globMatch(g, relPath))) return false;
  return true;
}

function splitScanLines(text: string): string[] {
  const lines: string[] = [];
  let pos = 0;
  while (pos < text.length) {
    const nl = text.indexOf("\n", pos);
    if (nl < 0) {
      lines.push(text.slice(pos));
      break;
    }
    const hasCr = nl > pos && text.charCodeAt(nl - 1) === 13;
    lines.push(text.slice(pos, hasCr ? nl - 1 : nl));
    pos = nl + 1;
  }
  return lines;
}

/** Cari langsung di daftar editor terbuka (memakai isi live di memori + filter glob). */
export function searchOpenEditorTexts(
  items: { path: string; rel: string; text: string }[],
  query: string,
  o: { isRegex: boolean; caseSensitive: boolean; wholeWord: boolean; include?: string | null }
): SearchResult {
  if (!query) return { matches: [], files_searched: 0, truncated: false };
  let pat = o.isRegex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (o.wholeWord) pat = `(?<!\\w)(?:${pat})(?!\\w)`;
  let re: RegExp;
  try {
    re = new RegExp(pat, o.caseSensitive ? "gm" : "gim");
  } catch (e) {
    throw new Error(`Regex tidak valid: ${(e as Error).message}`, { cause: e });
  }
  const globs = parseSearchGlobs(o.include);
  const matches: SearchMatch[] = [];
  let filesSearched = 0;
  for (const item of items) {
    if (!matchSearchGlob(item.rel, globs)) continue;
    filesSearched++;
    const lines = splitScanLines(item.text);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(line))) {
        const col = m.index;
        const len = m[0].length;
        const start = line.length > 240 ? Math.max(0, col - 60) : 0;
        const match: SearchMatch & { textStart?: number } = {
          path: item.path,
          rel: item.rel,
          line: i + 1,
          col: col + 1,
          len,
          text: line.length > 240 ? line.slice(start, start + 240) : line,
          ...(start > 0 ? { textStart: start } : {}),
        };
        matches.push(match);
        if (matches.length >= MAX_MATCHES) {
          return { matches, files_searched: filesSearched, truncated: true };
        }
        if (len === 0 || re.lastIndex <= col) {
          re.lastIndex = col + 1;
          if (re.lastIndex > line.length) break;
        }
      }
    }
  }
  return { matches, files_searched: filesSearched, truncated: false };
}

// State pencarian disimpan di luar komponen: panel ini di-unmount saat pindah ke Explorer/Git,
// dan kata kunci, opsi, serta hasilnya harus tetap ada saat kembali.
const kept = new Map<string, unknown>();
function useKept<T>(key: string, initial: T): [T, (v: T | ((p: T) => T)) => void] {
  const [v, setV] = useState<T>(() => (kept.has(key) ? (kept.get(key) as T) : initial));
  const set = (next: T | ((p: T) => T)) =>
    setV((prev) => {
      const val = typeof next === "function" ? (next as (p: T) => T)(prev) : next;
      kept.set(key, val);
      return val;
    });
  return [v, set];
}
const seqRef = { current: 0 };

/** Cari di semua folder workspace (multi-root) lalu gabungkan hasilnya. */
async function searchAll(q: string, o: Parameters<typeof api.search>[2]): Promise<SearchResult> {
  const roots = A.workspaceRoots();
  const results = await Promise.all(roots.map((r) => api.search(r, q, o)));
  if (results.length === 1) return results[0];
  const name = (r: string) => basename(r) || r;
  return {
    // Path relatif diberi awalan nama folder supaya jelas asalnya.
    matches: results.flatMap((x, i) => (i === 0 ? x.matches : x.matches.map((m) => ({ ...m, rel: `${name(roots[i])}/${m.rel}` })))),
    files_searched: results.reduce((n, x) => n + x.files_searched, 0),
    truncated: results.some((x) => x.truncated),
  };
}

async function openEditorItems(): Promise<{ path: string; rel: string; text: string }[]> {
  const s = getState();
  const roots = A.workspaceRoots(s);
  const ids = [...new Set(s.groups.flatMap((g) => g.tabs))].filter((id) => s.tabs[id]?.kind === "text");
  return Promise.all(
    ids.map(async (id) => {
      let relPath = basename(id);
      for (let i = 0; i < roots.length; i++) {
        if (isInside(roots[i], id)) {
          const r = relative(roots[i], id);
          relPath = i === 0 ? r : `${basename(roots[i])}/${r}`;
          break;
        }
      }
      const live = docs.currentText(id);
      const text = live !== null ? live : await api.readText(id).then((t) => t.content).catch(() => "");
      return { path: id, rel: relPath, text };
    })
  );
}

export default function SearchPanel() {
  const root = useStore((s) => s.root);
  const extraRoots = useStore((s) => s.extraRoots);
  const remoteConns = useRemote((s) => s.conns);
  const activeRemote = useMemo(() => {
    const first = Object.entries(remoteConns).find(([, c]) => c?.root);
    return first ? { target: first[0], root: first[1].root } : null;
  }, [remoteConns]);
  const tabs = useStore((s) => s.tabs);
  const groups = useStore((s) => s.groups);
  const [q, setQ] = useKept("q", "");
  const [rep, setRep] = useKept("rep", "");
  const [showRep, setShowRep] = useKept("showRep", false);
  const [opts, setOpts] = useKept("opts", { isRegex: false, caseSensitive: false, wholeWord: false });
  const [include, setInclude] = useKept("include", "");
  const [openOnly, setOpenOnly] = useKept("openOnly", false);
  // Tanpa folder project (dan tanpa Remote SSH), satu-satunya yang bisa dicari adalah berkas yang terbuka.
  const onlyOpen = openOnly || (!root && !activeRemote);
  const [docTick, setDocTick] = useState(0);
  const mountId = useRef(0);
  if (!mountId.current) mountId.current = Date.now() + Math.random();
  const [res, setRes] = useKept<SearchResult | null>("res", null);
  const [busy, setBusy] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const replacingRef = useRef(false);
  const [err, setErr] = useKept<string | null>("err", null);
  const [collapsed, setCollapsed] = useKept<Record<string, boolean>>("collapsed", {});
  const seq = seqRef;
  const lastKey = useRef(kept.get("key") as string | undefined);

  const openTabSig = useMemo(
    () =>
      [...new Set(groups.flatMap((g) => g.tabs))]
        .filter((id) => tabs[id]?.kind === "text")
        .join("\0"),
    [groups, tabs]
  );

  useEffect(() => {
    const prev = kept.get("root") as string | null | undefined;
    if (prev !== undefined && prev !== root) {
      setCollapsed({});
    }
    kept.set("root", root);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root]);

  useEffect(() => {
    if (!onlyOpen) return;
    const off = docs.onDocTextChange(() => setDocTick((n) => n + 1));
    return () => {
      off();
    };
  }, [onlyOpen]);

  useEffect(() => {
    const canSearch = !!q && (!!root || !!activeRemote || (onlyOpen && !!openTabSig));
    // Kembali ke panel dengan pencarian yang sama (mode project): pakai cache. Mode openOnly selalu segar per mount/edit.
    const key = JSON.stringify([root, extraRoots, activeRemote?.target, activeRemote?.root, q, opts, include, onlyOpen, onlyOpen ? openTabSig : "", onlyOpen ? docTick : 0, onlyOpen ? mountId.current : 0]);
    if (key === lastKey.current && res) return;
    lastKey.current = key;
    kept.set("key", key);
    if (!canSearch) {
      ++seq.current; // batalkan pencarian yang masih berjalan
      setRes(null);
      setErr(null);
      setBusy(false);
      return;
    }
    const id = ++seq.current;
    const t = setTimeout(async () => {
      setBusy(true);
      try {
        const r = onlyOpen
          ? searchOpenEditorTexts(await openEditorItems(), q, { ...opts, include })
          : !root && activeRemote
            ? await api.remoteSearch(activeRemote.target, activeRemote.root, q, { caseSensitive: opts.caseSensitive, regex: opts.isRegex })
            : await searchAll(q, { ...opts, include });
        if (id === seq.current) {
          setRes(r);
          setErr(null);
        }
      } catch (e) {
        if (id === seq.current) {
          setErr(tl(errMsg(e)));
          setRes(null);
        }
      } finally {
        if (id === seq.current) setBusy(false);
      }
    }, onlyOpen ? 120 : 280);
    return () => clearTimeout(t);
    // Hanya masukan pencarian yang memicu ulang. `res` cuma dibaca untuk cache, setter useKept
    // tidak dijamin stabil, dan `seq` adalah ref modul; memasukkannya akan mengulang pencarian tiap render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root, extraRoots, activeRemote?.target, activeRemote?.root, q, opts, include, onlyOpen, openTabSig, docTick]);

  const byFile = useMemo(() => {
    const m = new Map<string, SearchMatch[]>();
    for (const x of res?.matches ?? []) m.set(x.path, [...(m.get(x.path) ?? []), x]);
    return [...m];
  }, [res]);

  const isRemoteOnly = !root && !!activeRemote && !onlyOpen;
  const remoteReplaceHint =
    lang === "en"
      ? "Replace All is unavailable in Remote SSH mode."
      : "Ganti semua tidak tersedia pada mode Remote SSH.";

  const replaceAll = async () => {
    if (replacingRef.current || busy || !res?.matches.length) return;
    if (isRemoteOnly) {
      toast(remoteReplaceHint, "info");
      return;
    }
    if (!root && !onlyOpen) return;
    const files = byFile.map(([p]) => p);
    if (!(await confirmDialog(tl("Ganti {n} kecocokan di {files} berkas?", { n: res.matches.length, files: files.length }), tl("Berkas yang sedang terbuka akan dimuat ulang. Versi lama tersimpan di time-travel."), tl("Ganti semua"), true))) return;
    if (replacingRef.current) return;
    const dirtyOpen = files.filter((f) => useStore.getState().tabs[f]?.dirty);
    if (dirtyOpen.length) {
      toast(tl("Simpan dulu berkas yang sedang diedit sebelum mengganti."), "error");
      return;
    }
    replacingRef.current = true;
    setReplacing(true);
    setBusy(true);
    let replaceAttempted = false;
    try {
      replaceAttempted = true;
      const n = await api.replace(files, q, rep, opts);
      toast(tl("{n} kecocokan diganti", { n }), "success");
    } catch (e) {
      toast(tl(errMsg(e)), "error");
    } finally {
      if (replaceAttempted) {
        await Promise.all(
          files
            .filter((f) => docs.getDoc(f) && !useStore.getState().tabs[f]?.dirty)
            .map((f) => docs.reloadFromDisk(f).catch(() => {}))
        );
        try {
          setRes(onlyOpen ? searchOpenEditorTexts(await openEditorItems(), q, { ...opts, include }) : await searchAll(q, { ...opts, include }));
        } catch {
          /* ignore refresh failure */
        }
      }
      replacingRef.current = false;
      setReplacing(false);
      setBusy(false);
    }
  };

  if (!root && !activeRemote && !openTabSig) return <Empty title={tl("Buka folder dulu")}>{tl("Pencarian berjalan di seluruh project.")}</Empty>;

  const toggle = (k: keyof typeof opts) => setOpts((o) => ({ ...o, [k]: !o[k] }));
  const allCollapsed = byFile.length > 0 && byFile.every(([path]) => collapsed[path]);
  const toggleAllCollapsed = () => {
    if (allCollapsed) setCollapsed({});
    else setCollapsed(Object.fromEntries(byFile.map(([path]) => [path, true])));
  };
  return (
    <div className="search-panel">
      <div className="search-form">
        <div className="search-row">
          <IconButton label={showRep ? tl("Sembunyikan ganti") : tl("Tampilkan ganti")} onClick={() => setShowRep((v) => !v)} className="search-rep-toggle">
            {showRep ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </IconButton>
          <div className="input-wrap">
            <input id="search-input" className="input" placeholder={tl("Cari")} value={q} onChange={(e) => setQ(e.target.value)} aria-label={tl("Cari di project")} spellCheck={false} />
            <div className="input-tools">
              <IconButton label={tl("Cocokkan huruf besar/kecil")} active={opts.caseSensitive} onClick={() => toggle("caseSensitive")}>
                <CaseSensitive size={14} />
              </IconButton>
              <IconButton label={tl("Kata utuh")} active={opts.wholeWord} onClick={() => toggle("wholeWord")}>
                <WholeWord size={14} />
              </IconButton>
              <IconButton label="Regex" active={opts.isRegex} onClick={() => toggle("isRegex")}>
                <Regex size={14} />
              </IconButton>
            </div>
          </div>
        </div>
        {showRep && (
          <div className="search-row indent">
            <input className="input" placeholder={tl("Ganti dengan")} value={rep} onChange={(e) => setRep(e.target.value)} aria-label={tl("Teks pengganti")} spellCheck={false} disabled={isRemoteOnly} />
            <IconButton
              label={isRemoteOnly ? remoteReplaceHint : tl("Ganti semua")}
              onClick={() => void replaceAll()}
              disabled={!res?.matches.length || busy || replacing || isRemoteOnly}
            >
              <Replace size={14} />
            </IconButton>
          </div>
        )}
        <div className="search-row indent">
          <input className="input input-sm" placeholder={tl("Sertakan / kecualikan (mis. *.tsx, !dist/**)")} value={include} onChange={(e) => setInclude(e.target.value)} aria-label={tl("Filter berkas")} spellCheck={false} />
          <IconButton label={tl("Cari hanya di berkas terbuka")} active={onlyOpen} disabled={!root && !activeRemote} onClick={() => setOpenOnly((v) => !v)}>
            <FileText size={14} />
          </IconButton>
        </div>
      </div>
      <div className="search-meta">
        {busy && <Spinner size={12} />}
        {err ? <span className="tone-danger-fg">{err}</span> : res && q ? <span>{tl("{n} hasil di {files} berkas", { n: `${res.matches.length}${res.truncated ? "+" : ""}`, files: byFile.length })}</span> : null}
        {byFile.length > 0 && (
          <>
            <span style={{ flex: 1 }} />
            <button
              type="button"
              className="link"
              style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
              onClick={toggleAllCollapsed}
            >
              <ListCollapse size={12} aria-hidden /> {allCollapsed ? tl("Bentangkan semua hasil") : tl("Ciutkan semua hasil")}
            </button>
          </>
        )}
      </div>
      <div className="search-results" role="tree" aria-label={tl("Hasil pencarian")} aria-busy={busy}>
        {busy && !res && (
          <div className="skeleton-list" aria-hidden>
            {[62, 90, 78, 0, 55, 84].map((w, i) => (w ? <div key={i} className="skeleton" style={{ width: `${w}%` }} /> : <div key={i} className="skeleton-gap" />))}
          </div>
        )}
        {byFile.map(([path, ms]) => (
          <div key={path} className="search-file" role="treeitem" aria-expanded={!collapsed[path]}>
            <button className="search-file-head" onClick={() => setCollapsed((c) => ({ ...c, [path]: !c[path] }))}>
              {collapsed[path] ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
              <FileIcon filename={ms[0].rel} size={14} />
              <span className="search-file-name">{basename(ms[0].rel)}</span>
              <span className="search-file-dir">{ms[0].rel.split(/[\\/]/).slice(0, -1).join("/")}</span>
              <span className="count-badge">{ms.length}</span>
            </button>
            {!collapsed[path] &&
              ms.map((m, i) => {
                const textStart = (m as SearchMatch & { textStart?: number }).textStart ?? 0;
                const offset = Math.max(0, m.col - 1 - textStart);
                const outOfSnippet = offset > m.text.length;
                const before = outOfSnippet ? "" : m.text.slice(0, offset).trimStart();
                const hit = outOfSnippet ? "" : m.text.slice(offset, offset + m.len);
                const after = outOfSnippet ? m.text : m.text.slice(offset + m.len);
                return (
                  <button
                    key={i}
                    className="search-hit"
                    onClick={() => {
                      if (isRemoteOnly && activeRemote) {
                        void api
                          .remoteOpen(activeRemote.target, m.path)
                          .then((localPath) => A.openFile(localPath, { line: m.line, col: m.col, len: m.len }))
                          .catch((e) => toast(tl(errMsg(e)), "error"));
                      } else {
                        void A.openFile(m.path, { line: m.line, col: m.col, len: m.len });
                      }
                    }}
                  >
                    <span className="search-ln">{m.line}</span>
                    <span className="search-text">
                      {!before && !hit && !after ? "\u00a0" : (
                        <>
                          {before.length > 40 ? "…" + before.slice(-40) : textStart > 0 ? "…" + before : before}
                          <mark>{hit}</mark>
                          {after}
                        </>
                      )}
                    </span>
                  </button>
                );
              })}
          </div>
        ))}
      </div>
    </div>
  );
}
