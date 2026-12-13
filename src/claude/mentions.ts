// Konteks @ di kotak pesan agen: @problems, @terminal, @git-diff, @git-log, @open-editors, @db, @browser,
// serta @path/to/file dan @folder.
// Mention tetap berupa teks di pesan; saat dikirim, isinya disusun sebagai bagian konteks.

import * as docs from "../editor/documents";
import { tl } from "../i18n";
import { api } from "../lib/ipc";
import { isInside, join, normalizePath, relative } from "../lib/paths";
import { getState } from "../state/store";

export interface ContextMention {
  id: "problems" | "terminal" | "git-diff" | "git-log" | "open-editors" | "db" | "browser" | "codebase" | "memory" | "test-fail" | "pr" | "issue";
  label: string;
  hint: string;
}

export const MENTIONS: ContextMention[] = [
  { id: "codebase", label: "@codebase", hint: tl("Cari berkas & simbol paling relevan di workspace secara lokal (BM25)") },
  { id: "memory", label: "@memory", hint: tl("Memori proyek persisten (.alexel/memory/)") },
  { id: "test-fail", label: "@test-fail", hint: tl("Kegagalan test terakhir & stack trace untuk diperbaiki AI") },
  { id: "pr", label: "@pr", hint: tl("Ringkasan Pull Request GitHub terbaru (atau @pr#123)") },
  { id: "issue", label: "@issue", hint: tl("Daftar Issue GitHub terbuka (atau @issue#123)") },
  { id: "problems", label: "@problems", hint: tl("Error & peringatan di panel Masalah") },
  { id: "terminal", label: "@terminal", hint: tl("Output terakhir terminal aktif") },
  { id: "git-diff", label: "@git-diff", hint: tl("Perubahan yang belum di-commit") },
  { id: "git-log", label: "@git-log", hint: tl("Riwayat commit Git terbaru") },
  { id: "open-editors", label: "@open-editors", hint: tl("Daftar berkas yang sedang terbuka") },
  { id: "db", label: "@db", hint: tl("Skema database yang tersambung (tanpa data & password)") },
  { id: "browser", label: "@browser", hint: tl("Screenshot, error console/jaringan & elemen inspect dari tab Browser") },
];

const BUILTIN_IDS = new Set<string>(MENTIONS.map((m) => m.id));
const MENTION_RE = /(^|\s)@(?:(pr|issue)(?:#\d+)?|(codebase|memory|test-fail|problems|terminal|git-diff|git-log|open-editors|db|browser))(?=$|[\s.,;:!?)])/g;
const PATH_MENTION_RE = /(^|\s)@(?:"([^"\n]+)"|([^\s@]+))/g;

/** Mention konteks bawaan di pesan, urut & tanpa duplikat. */
export function parseMentions(prompt: string): ContextMention["id"][] {
  const out: ContextMention["id"][] = [];
  for (const m of prompt.matchAll(MENTION_RE)) {
    const id = (m[2] ?? m[3]) as ContextMention["id"];
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

/** Mention berkas atau folder (@path/to/file, @folder), urut & tanpa duplikat. */
export function parsePathMentions(prompt: string): string[] {
  const out: string[] = [];
  for (const m of prompt.matchAll(PATH_MENTION_RE)) {
    const raw = (m[2] ?? m[3] ?? "").replace(/[.,;:!?)\]]+$/, "");
    if (!raw || BUILTIN_IDS.has(raw) || /^(?:pr|issue)#\d+$/.test(raw)) continue;
    if (!out.includes(raw)) out.push(raw);
  }
  return out;
}

const MAX_PROBLEMS = 100;
const MAX_PROBLEMS_CHARS = 8_000;
const MAX_TERMINAL_CHARS = 6_000;
const MAX_DIFF_CHARS = 40_000;
const MAX_LOG_CHARS = 8_000;
const MAX_MENTION_FILE_CHARS = 30_000;
const MAX_MENTION_TOTAL_CHARS = 60_000;
const MAX_DIR_ENTRIES = 120;
const MAX_DIR_FILE_PREVIEWS = 5;
const MAX_DIR_PREVIEW_CHARS = 3_000;

/** Daftar masalah sebagai teks ringkas `berkas:baris:kolom tingkat pesan (sumber)`. */
export function formatProblems(problems: Record<string, { line: number; col: number; message: string; severity: string; source?: string }[]>, root: string): string {
  const lines: string[] = [];
  const order = { error: 0, warning: 1, info: 2 } as Record<string, number>;
  const all = Object.entries(problems).flatMap(([p, list]) => list.map((x) => ({ p, ...x })));
  all.sort((a, b) => (order[a.severity] ?? 3) - (order[b.severity] ?? 3));
  for (const x of all.slice(0, MAX_PROBLEMS)) lines.push(`${relative(root, x.p)}:${x.line}:${x.col} ${x.severity} ${x.message.replace(/\s+/g, " ")}${x.source ? ` (${x.source})` : ""}`);
  let text = lines.join("\n");
  if (text.length > MAX_PROBLEMS_CHARS) text = text.slice(0, MAX_PROBLEMS_CHARS) + "\n…";
  if (all.length > MAX_PROBLEMS) text += `\n… +${all.length - MAX_PROBLEMS}`;
  return text;
}

function resolveWorkspaceTarget(rawToken: string, baseRoot: string, extraRoots: string[]): { abs: string; rel: string } | null {
  const cleaned = rawToken.replace(/\\/g, "/").replace(/\/+$/, "");
  if (!cleaned || cleaned === "." || cleaned.split("/").includes("..")) return null;
  if (cleaned.startsWith("/") || /^[A-Za-z]:\//.test(cleaned)) {
    const norm = normalizePath(cleaned);
    for (const r of [baseRoot, ...extraRoots].filter(Boolean)) {
      if (isInside(r, norm)) return { abs: norm, rel: relative(r, norm) || cleaned };
    }
    return null;
  }
  if (baseRoot) {
    const candidate = normalizePath(join(baseRoot, cleaned));
    if (isInside(baseRoot, candidate)) return { abs: candidate, rel: relative(baseRoot, candidate) || cleaned };
  }
  for (const er of extraRoots) {
    const name = er.replace(/\/+$/, "").split("/").pop();
    if (name && cleaned.startsWith(`${name}/`)) {
      const sub = cleaned.slice(name.length + 1);
      const candidate = normalizePath(join(er, sub));
      if (isInside(er, candidate)) return { abs: candidate, rel: cleaned };
    }
  }
  return null;
}

async function detectKind(abs: string, preferDir: boolean): Promise<"file" | "dir" | null> {
  if (docs.currentText(abs) != null) return "file";
  try {
    const kinds = await api.pathKinds([abs]);
    if (kinds?.[0] === "file" || kinds?.[0] === "dir") return kinds[0];
    if (kinds?.[0] === null) return null;
  } catch {
    /* fallback bila pathKinds tidak tersedia di mock/test */
  }
  if (preferDir) {
    try {
      await api.listDir(abs);
      return "dir";
    } catch {
      /* bukan folder */
    }
  }
  try {
    await api.readText(abs);
    return "file";
  } catch {
    try {
      await api.listDir(abs);
      return "dir";
    } catch {
      return null;
    }
  }
}

export interface ResolvedMention {
  label: string;
  body: string;
  images?: { media_type: string; data: string }[];
}

/** Isi tiap mention konteks (@problems, @git-log, @browser, @path/to/file, @folder, dll.). */
export async function resolveMentions(prompt: string, opts?: { cwd?: string }): Promise<ResolvedMention[]> {
  const ids = parseMentions(prompt);
  const pathTokens = parsePathMentions(prompt);
  if (!ids.length && !pathTokens.length) return [];
  const s = getState();
  const root = opts?.cwd || s.root || "";
  const extraRoots = opts?.cwd ? [] : s.extraRoots;
  const out: ResolvedMention[] = [];

  for (const id of ids) {
    if (id === "problems") {
      const text = formatProblems(s.problems, root);
      out.push({ label: tl("Masalah di project (@problems)"), body: text ? "```\n" + text + "\n```" : tl("(tidak ada masalah)") });
    } else if (id === "terminal") {
      const key = s.activeTerminal ?? s.terminals[s.terminals.length - 1]?.key;
      const { recentOutput } = await import("../terminal/terminals");
      const sess = s.terminals.find((t) => t.key === key);
      const text = key ? recentOutput(key, MAX_TERMINAL_CHARS) : "";
      out.push({ label: `${tl("Output terminal")}${sess?.command ? ` (${sess.command})` : ""} (@terminal)`, body: text ? "```\n" + text + "\n```" : tl("(terminal kosong)") });
    } else if (id === "git-diff") {
      const repo = opts?.cwd || s.git?.root || root;
      let body = tl("(bukan repo git)");
      if (repo && (opts?.cwd || s.git?.is_repo)) {
        const c = await api.gitCommitContext(repo).catch(() => null);
        if (c) {
          const diff = c.diff ? (c.diff.length > MAX_DIFF_CHARS ? c.diff.slice(0, MAX_DIFF_CHARS) + "\n…" : c.diff) : "";
          body = diff ? "```diff\n" + diff + "\n```" : tl("(tidak ada perubahan)");
        }
      }
      out.push({ label: tl("Perubahan git yang belum di-commit (@git-diff)"), body });
    } else if (id === "git-log") {
      const repo = opts?.cwd || s.git?.root || root;
      let body = tl("(bukan repo git)");
      if (repo && (opts?.cwd || s.git?.is_repo)) {
        const commits = await api.gitLog(repo, 20, false).catch(() => null);
        if (commits?.length) {
          let text = commits
            .map((c) => `- ${c.short} ${c.subject}${c.author ? ` (${c.author})` : ""}${c.refs ? ` [${c.refs}]` : ""}`)
            .join("\n");
          if (text.length > MAX_LOG_CHARS) text = text.slice(0, MAX_LOG_CHARS) + "\n…";
          body = "```\n" + text + "\n```";
        } else if (commits) {
          body = tl("(belum ada commit)");
        }
      }
      out.push({ label: tl("Riwayat commit Git (@git-log)"), body });
    } else if (id === "db") {
      const { useDb } = await import("../db/state");
      const conns = useDb.getState().conns.filter((c) => c.connected);
      const parts: string[] = [];
      for (const c of conns.slice(0, 4)) {
        const text = await api.dbSchemaText(c.id, 8000).catch(() => "");
        if (text) parts.push(`### ${c.name} (${c.kind}${c.readOnly ? ", read-only" : ""})\n\`\`\`\n${text}\n\`\`\``);
      }
      out.push({ label: tl("Skema database (@db)"), body: parts.join("\n\n") || tl("(tidak ada database yang tersambung)") });
    } else if (id === "browser") {
      const br = await import("../browser/state");
      const viewId = br.activeBrowserViewId();
      const tabId = br.activeBrowserTabId();
      const targetId = viewId != null ? String(viewId) : tabId ?? "active";
      const [tel, cap] = await Promise.all([
        br.browserTelemetryCall(targetId).catch(() => null),
        br.browserCaptureCall(targetId).catch(() => null),
      ]);
      if (!tel && !cap) {
        out.push({ label: tl("Tab Browser (@browser)"), body: tl("(tidak ada tab Browser yang terbuka)") });
      } else {
        const lines: string[] = [];
        if (tel?.url) lines.push(`- URL: ${tel.url}`);
        if (tel?.title) lines.push(`- Title: ${tel.title}`);
        if (cap) lines.push(`- Viewport: ${cap.width}×${cap.height}`);
        if (tel?.inspected) {
          const ins = tel.inspected;
          lines.push("\n#### Inspected Element");
          lines.push(`- Selector: \`${ins.selector}\``);
          lines.push(`- Tag: \`<${ins.tag}>\``);
          if (ins.text) lines.push(`- Text: ${JSON.stringify(ins.text)}`);
          lines.push(`- Rect: x=${ins.rect.x}, y=${ins.rect.y}, width=${ins.rect.width}, height=${ins.rect.height}`);
          const styleEntries = Object.entries(ins.styles ?? {});
          if (styleEntries.length) {
            lines.push(`- Styles: ${styleEntries.map(([k, v]) => `${k}: ${v}`).join("; ")}`);
          }
        }
        if (tel?.console?.length) {
          lines.push("\n#### Console Warnings / Errors");
          lines.push("```");
          for (const c of tel.console.slice(-20)) {
            lines.push(`[${c.level}] ${c.message}${c.sourceId ? ` (${c.sourceId}:${c.line ?? 0})` : ""}`);
          }
          lines.push("```");
        }
        if (tel?.network?.length) {
          lines.push("\n#### Failed Network Requests");
          lines.push("```");
          for (const n of tel.network.slice(-20)) {
            lines.push(`${n.method ? `${n.method} ` : ""}${n.url} -> ${n.status ?? n.error ?? "failed"}`);
          }
          lines.push("```");
        }
        const images: { media_type: string; data: string }[] = [];
        if (cap?.dataUrl) {
          const m = /^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/.exec(cap.dataUrl);
          if (m) images.push({ media_type: m[1], data: m[2] });
        }
        out.push({
          label: tl("Tab Browser (@browser)"),
          body: lines.join("\n") || tl("(halaman browser kosong)"),
          ...(images.length ? { images } : {}),
        });
      }
    } else if (id === "codebase") {
      const q = prompt.replace(/@codebase\b/g, "").trim();
      const hits = root ? await api.codebaseSearch(root, q, { limit: 8, maxSnippetChars: 1400 }).catch(() => []) : [];
      if (!hits.length) {
        out.push({ label: tl("Indeks Codebase (@codebase)"), body: tl("(tidak ditemukan berkas relevan)") });
      } else {
        let total = 0;
        const blocks: string[] = [];
        for (const h of hits) {
          if (total >= 24_000) break;
          const syms = h.symbols.length ? `Symbols: ${h.symbols.map((s) => `${s.name}:${s.line}`).join(", ")}\n` : "";
          const blk = `### ${h.rel} (score ${h.score})\n${syms}\`\`\`\n${h.snippet}\n\`\`\``;
          total += blk.length;
          blocks.push(blk);
        }
        out.push({ label: tl("Indeks Codebase (@codebase)"), body: blocks.join("\n\n") });
      }
    } else if (id === "memory") {
      const mem = root ? await api.agentMemoryContext(root, { maxChars: 6000 }).catch(() => "") : "";
      out.push({
        label: tl("Memori Proyek (@memory)"),
        body: mem || tl("(belum ada memori proyek atau workspace belum dipercaya)"),
      });
    } else if (id === "test-fail") {
      const tf = root ? await api.testLastFailures(root).catch(() => null) : null;
      if (!tf || !tf.cases.length) {
        out.push({ label: tl("Kegagalan Test (@test-fail)"), body: tl("(belum ada test gagal yang tercatat)") });
      } else {
        const txt = tf.cases
          .slice(0, 12)
          .map((c) => `### ${c.name}${c.file ? ` (${relative(root, c.file)}${c.line ? `:${c.line}` : ""})` : ""}\n\`\`\`\n${(c.stack || c.error || "failed").slice(0, 2000)}\n\`\`\``)
          .join("\n\n");
        out.push({ label: tl("Kegagalan Test ({fw}) (@test-fail)", { fw: tf.framework }), body: txt });
      }
    } else if (id === "pr") {
      const numMatch = /@pr#(\d+)/.exec(prompt);
      if (root && numMatch) {
        const pr = await api.ghPrView(root, numMatch[1]).catch(() => null);
        out.push({
          label: `GitHub PR #${numMatch[1]} (@pr)`,
          body: pr ? `#${pr.number} ${pr.title} (${pr.headRefName} → ${pr.baseRefName})\n${pr.body ?? ""}` : tl("(PR tidak ditemukan)"),
        });
      } else {
        const list = root ? await api.ghPrList(root, "open").catch(() => []) : [];
        out.push({
          label: tl("Pull Request GitHub (@pr)"),
          body: list.length
            ? list.slice(0, 10).map((p) => `- #${p.number} ${p.title} (${p.headRefName} → ${p.baseRefName}) @${p.author}`).join("\n")
            : tl("(tidak ada PR terbuka atau belum terhubung ke GitHub)"),
        });
      }
    } else if (id === "issue") {
      const numMatch = /@issue#(\d+)/.exec(prompt);
      if (root && numMatch) {
        const iss = await api.ghIssueView(root, numMatch[1]).catch(() => null);
        out.push({
          label: `GitHub Issue #${numMatch[1]} (@issue)`,
          body: iss ? `#${iss.number} ${iss.title}\n${iss.body ?? ""}` : tl("(Issue tidak ditemukan)"),
        });
      } else {
        const list = root ? await api.ghIssueList(root, "open").catch(() => []) : [];
        out.push({
          label: tl("Issues GitHub (@issue)"),
          body: list.length
            ? list.slice(0, 10).map((i) => `- #${i.number} ${i.title} (${i.state}) @${i.author}`).join("\n")
            : tl("(tidak ada Issue terbuka atau belum terhubung ke GitHub)"),
        });
      }
    } else {
      const tabs = Object.values(s.tabs).filter((t) => t.kind === "text");
      out.push({ label: tl("Berkas yang sedang terbuka (@open-editors)"), body: tabs.map((t) => `- ${relative(root, t.id)}${t.dirty ? ` ${tl("(belum disimpan)")}` : ""}`).join("\n") || tl("(tidak ada)") });
    }
  }

  let usedChars = 0;
  const seenAbs = new Set<string>();
  for (const token of pathTokens) {
    if (usedChars >= MAX_MENTION_TOTAL_CHARS) break;
    const resolved = resolveWorkspaceTarget(token, root, extraRoots);
    if (!resolved) continue;
    const absKey = /^[A-Za-z]:\//.test(resolved.abs) ? resolved.abs.toLowerCase() : resolved.abs;
    if (seenAbs.has(absKey)) continue;
    seenAbs.add(absKey);
    const kind = await detectKind(resolved.abs, token.endsWith("/"));
    if (!kind) continue;
    if (kind === "file") {
      let text = docs.currentText(resolved.abs);
      if (text == null) {
        try {
          text = (await api.readText(resolved.abs)).content;
        } catch {
          continue;
        }
      }
      const budget = Math.min(MAX_MENTION_FILE_CHARS, MAX_MENTION_TOTAL_CHARS - usedChars);
      if (budget <= 0) break;
      const cut = text.length > budget;
      const shown = cut ? text.slice(0, budget) + `\n…${tl("(dipotong)")}` : text;
      usedChars += shown.length;
      out.push({ label: tl("Berkas {file}", { file: `${resolved.rel} (@${resolved.rel})` }), body: "```\n" + shown + "\n```" });
    } else {
      const entries = await api.listDir(resolved.abs).catch(() => []);
      const nested = await api.listFiles(resolved.abs).catch(() => []);
      const lines = nested.length
        ? nested.slice(0, MAX_DIR_ENTRIES).map((p) => `- ${resolved.rel}/${p}`)
        : entries.slice(0, MAX_DIR_ENTRIES).map((e) => `- ${resolved.rel}/${e.name}${e.is_dir ? "/" : ""}`);
      const more = Math.max(0, (nested.length || entries.length) - MAX_DIR_ENTRIES);
      if (more > 0) lines.push(`… +${more}`);
      const previews: string[] = [];
      for (const e of entries.filter((x) => !x.is_dir).slice(0, MAX_DIR_FILE_PREVIEWS)) {
        if (usedChars >= MAX_MENTION_TOTAL_CHARS) break;
        const txt = docs.currentText(e.path) ?? (await api.readText(e.path).then((r) => r.content).catch(() => null));
        if (txt == null) continue;
        const chunk = txt.length > MAX_DIR_PREVIEW_CHARS ? txt.slice(0, MAX_DIR_PREVIEW_CHARS) + `\n…${tl("(dipotong)")}` : txt;
        usedChars += chunk.length;
        previews.push(`#### ${resolved.rel}/${e.name}\n\`\`\`\n${chunk}\n\`\`\``);
      }
      const listing = lines.join("\n") || tl("(folder kosong)");
      const body = previews.length ? `${listing}\n\n${previews.join("\n\n")}` : listing;
      usedChars += listing.length;
      out.push({ label: tl("Folder {dir}", { dir: `${resolved.rel} (@${resolved.rel})` }), body });
    }
  }
  return out;
}
