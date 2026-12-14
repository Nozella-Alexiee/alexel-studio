// Kecocokan ekstensi VS Code dengan Alexel Studio, dihitung dari package.json-nya sebelum diunduh.
// Alexel Studio memakai kontribusi data (tema, tema ikon, snippet, grammar, konfigurasi
// bahasa) serta kode (`main`) yang dijalankan extension host v5 setelah dipercaya pemakai.

import { MANAGED, TOOL_SERVERS } from "./managedServers";

export type CompatLevel = "full" | "partial" | "host" | "host-supported" | "host-partial" | "none";

export interface Compatibility {
  level: CompatLevel;
  /** Kontribusi data yang akan dipakai, mis. ["themes", "snippets"]. */
  data: string[];
  /** Ekstensi membawa kode (main): dijalankan extension host setelah dipercaya. */
  code: boolean;
  /** Bagian yang butuh kode ekstensi, mis. ["commands"]. */
  needs: string[];
  /** Pengganti bawaan Alexel Studio bila ada (kunci terjemahan tl()). */
  alt: string | null;
  /** Server bahasa terkurasi yang bisa dipasang sekali klik untuk ekstensi ini (id server). */
  server: string | null;
  /** Kontribusi atau API vscode.* yang belum dijembatani di Extension Host. */
  unsupported?: string[];
  /** True bila ekstensi merupakan paket proprietary Microsoft yang dibatasi ToS/host check. */
  proprietary?: boolean;
}

export interface ClassifyOptions {
  /** Potongan/isi berkas entry point JS (opsional, untuk deteksi statis ringan API tak didukung). */
  entrySource?: string | null;
}

interface Pkg {
  main?: unknown;
  browser?: unknown;
  contributes?: Record<string, unknown>;
  extensionDependencies?: unknown;
  extensionPack?: unknown;
}

const has = (v: unknown) => (Array.isArray(v) ? v.length > 0 : !!v && typeof v === "object" ? Object.keys(v).length > 0 : !!v);

/** Kontribusi yang sudah dijembatani oleh Alexel Studio v5 Extension Host + loader data. */
const BRIDGED_CONTRIBS = new Set([
  "themes",
  "iconThemes",
  "snippets",
  "grammars",
  "languages",
  "commands",
  "views",
  "viewsContainers",
  "customEditors",
  "debuggers",
  "taskDefinitions",
  "languageModelTools",
  "mcpServerDefinitionProviders",
  "notebooks",
  "configuration",
  "keybindings",
  "menus",
  "submenus",
  "configurationDefaults",
  "viewsWelcome",
  "chatParticipants",
  "breakpoints",
  "problemMatchers",
  "problemPatterns",
  "colors",
  "jsonValidation",
]);

/** Pola panggilan API vscode.* khusus yang belum dijembatani secara penuh. */
const UNBRIDGED_API_PATTERNS: { name: string; re: RegExp }[] = [
  { name: "workspace.registerFileSystemProvider", re: /\bworkspace\.registerFileSystemProvider\b/ },
  { name: "workspace.registerTimelineProvider", re: /\bworkspace\.registerTimelineProvider\b/ },
  { name: "workspace.registerPortAttributesProvider", re: /\bworkspace\.registerPortAttributesProvider\b/ },
  { name: "window.registerWebviewPanelSerializer", re: /\bwindow\.registerWebviewPanelSerializer\b/ },
  { name: "window.registerFileSearchProvider", re: /\bwindow\.registerFileSearchProvider\b/ },
  { name: "window.registerTextSearchProvider", re: /\bwindow\.registerTextSearchProvider\b/ },
  { name: "env.registerExternalUriOpener", re: /\benv\.registerExternalUriOpener\b/ },
];

/** Ekstensi proprietary Microsoft yang dibatasi oleh Microsoft ToS & runtime host check. */
const PROPRIETARY_MS_IDS = new Set([
  "ms-python.vscode-pylance",
  "ms-dotnettools.csdevkit",
  "ms-vscode.cpptools",
  "ms-vscode.cpptools-extension-pack",
  "ms-vscode-remote.remote-ssh",
  "ms-vscode-remote.remote-containers",
  "ms-vscode-remote.remote-wsl",
  "ms-vscode-remote.vscode-remote-extensionpack",
]);

export const isProprietaryMicrosoftExt = (id: string): boolean => PROPRIETARY_MS_IDS.has(id.trim().toLowerCase());

/** Kontribusi yang berjalan tanpa kode. `languages` dihitung hanya bila membawa konfigurasi/grammar. */
export function dataContributions(pkg: Pkg): string[] {
  const c = pkg.contributes ?? {};
  const out: string[] = [];
  if (has(c.themes)) out.push("themes");
  if (has(c.iconThemes)) out.push("iconThemes");
  if (has(c.snippets)) out.push("snippets");
  if (has(c.grammars)) out.push("grammars");
  const langs = Array.isArray(c.languages) ? (c.languages as { configuration?: unknown }[]) : [];
  if (langs.some((l) => l?.configuration)) out.push("languageConfiguration");
  return out;
}

/** Kontribusi yang butuh kode ekstensi (dijalankan di Extension Host setelah dipercaya). */
export function codeContributions(pkg: Pkg): string[] {
  const c = pkg.contributes ?? {};
  const out: string[] = [];
  for (const k of ["commands", "debuggers", "taskDefinitions", "customEditors", "views", "viewsContainers", "walkthroughs", "languageModelTools", "chatParticipants", "mcpServerDefinitionProviders", "notebooks"]) {
    if (has(c[k])) out.push(k);
  }
  return out;
}

/** Kontribusi di `contributes` yang belum dijembatani oleh Extension Host v5. */
export function unsupportedContributions(pkg: Pkg): string[] {
  const c = pkg.contributes ?? {};
  const out: string[] = [];
  for (const [k, v] of Object.entries(c)) {
    if (has(v) && !BRIDGED_CONTRIBS.has(k)) out.push(k);
  }
  return out;
}

/** Pemindaian statis ringan pada entry point JS untuk mendeteksi API vscode.* yang belum dijembatani. */
export function scanUnsupportedApis(source: string | null | undefined): string[] {
  if (!source || typeof source !== "string") return [];
  const out: string[] = [];
  for (const p of UNBRIDGED_API_PATTERNS) {
    if (p.re.test(source)) out.push(p.name);
  }
  return out;
}

/** Penjelasan pengganti bawaan untuk ekstensi yang paling sering dicari atau proprietary Microsoft. Kunci = id kecil `ns.name`. */
const ALTERNATIVES: Record<string, string> = {
  "esbenp.prettier-vscode": "Format dokumen bawaan memakai Prettier (Shift+Alt+F).",
  "dbaeumer.vscode-eslint": "Masalah di editor datang dari server bahasa; ESLint belum didukung.",
  "eamodio.gitlens": "Panel Git bawaan: perubahan, riwayat, blame, dan tinjau per bagian.",
  "ritwickdey.liveserver": "Pratinjau HTML bawaan (tombol Pratinjau di editor).",
  "ms-vscode.live-server": "Pratinjau HTML bawaan (tombol Pratinjau di editor).",
  "github.copilot": "Panel Agen AI: Claude Code, Codex, Gemini, Antigravity, dan agen ACP.",
  "github.copilot-chat": "Panel Agen AI: Claude Code, Codex, Gemini, Antigravity, dan agen ACP.",
  "continue.continue": "Panel Agen AI: Claude Code, Codex, Gemini, Antigravity, dan agen ACP.",
  "saoudrizwan.claude-dev": "Panel Agen AI: Claude Code, Codex, Gemini, Antigravity, dan agen ACP.",
  "anthropic.claude-code": "Sudah ada di panel Agen AI (Ekstensi → Agen AI).",
  "openai.chatgpt": "Sudah ada di panel Agen AI (Ekstensi → Agen AI).",
  "ms-python.python": "Jalankan Python lewat tombol Run; server bahasa Python diatur di Pengaturan.",
  "ms-python.vscode-pylance": "Ekstensi proprietary Microsoft; gunakan server bahasa Python (Pyright/Basedpyright) di Pengaturan → Server bahasa.",
  "ms-dotnettools.csdevkit": "Ekstensi proprietary Microsoft; gunakan server bahasa C# open-source (OmniSharp/Roslyn) di Pengaturan.",
  "ms-vscode.cpptools": "Ekstensi proprietary Microsoft; gunakan clangd di Pengaturan → Server bahasa.",
  "ms-vscode.cpptools-extension-pack": "Ekstensi proprietary Microsoft; gunakan clangd di Pengaturan → Server bahasa.",
  "ms-vscode-remote.remote-ssh": "Ekstensi proprietary Microsoft; gunakan Remote SSH bawaan Alexel Studio di sidebar Remote.",
  "ms-vscode-remote.remote-containers": "Ekstensi proprietary Microsoft; gunakan Devcontainer bawaan Alexel Studio.",
  "ms-vscode-remote.remote-wsl": "Ekstensi proprietary Microsoft; gunakan WSL bawaan Alexel Studio.",
  "ms-vscode-remote.vscode-remote-extensionpack": "Ekstensi proprietary Microsoft; gunakan Remote (SSH, WSL, Devcontainer) bawaan Alexel Studio.",
  "ms-azuretools.vscode-docker": "Panel Docker bawaan untuk kontainer & image; server bahasa Dockerfile bisa dipasang sekali klik.",
  "streetsidesoftware.code-spell-checker": "Belum ada pemeriksa ejaan bawaan.",
  "usernamehw.errorlens": "Masalah ditampilkan sebaris dengan kodenya di editor.",
  "gruntfuggly.todo-tree": "Panel TODO bawaan di sidebar.",
  "alefragnani.bookmarks": "Belum didukung.",
};

/** Server bahasa terkurasi / auto-install untuk ekstensi (id kecil `ns.name`). */
export const serverFor = (id: string): string | null =>
  [...MANAGED, ...TOOL_SERVERS].find((s) => s.extensionIds.some((e) => e.toLowerCase() === id.toLowerCase()))?.id ?? null;

export const alternativeFor = (id: string): string | null => ALTERNATIVES[id.toLowerCase()] ?? null;

export function classifyManifest(pkg: Pkg, id = "", opts?: ClassifyOptions): Compatibility {
  const data = dataContributions(pkg);
  const code = typeof pkg.main === "string" && !!pkg.main;
  const needs = code ? codeContributions(pkg) : [];
  const alt = alternativeFor(id);
  const server = serverFor(id);

  if (id && isProprietaryMicrosoftExt(id)) {
    return { level: "none", data, code, needs, alt, server, proprietary: true };
  }

  if (code) {
    const unsupported = [...unsupportedContributions(pkg), ...scanUnsupportedApis(opts?.entrySource)];
    const level: CompatLevel = unsupported.length > 0 ? "host-partial" : "host-supported";
    return {
      level,
      data,
      code,
      needs,
      alt,
      server,
      ...(unsupported.length > 0 ? { unsupported } : {}),
    };
  }

  const level: CompatLevel = data.length === 0 ? "none" : "full";
  return { level, data, code, needs, alt, server };
}
