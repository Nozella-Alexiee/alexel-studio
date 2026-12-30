// Built-in default file icon resolver backed by MIT-licensed VS Code Seti Icon Theme.
// Installed extension icon themes (via useIconUrl) always take precedence over Seti.

import setiJson from "../assets/seti/vs-seti-icon-theme.json";

interface SetiIconDef {
  fontCharacter: string;
  fontColor?: string;
}

interface SetiSection {
  file?: string;
  fileExtensions?: Record<string, string>;
  fileNames?: Record<string, string>;
  languageIds?: Record<string, string>;
}

interface SetiThemeJson extends SetiSection {
  iconDefinitions: Record<string, SetiIconDef>;
  light?: SetiSection;
}

interface CompiledLookup {
  file: string;
  fileExtensions: Map<string, string>;
  fileNames: Map<string, string>;
  languageIds: Map<string, string>;
}

export interface SetiGlyph {
  char: string;
  color?: string;
}

const raw = setiJson as SetiThemeJson;

const DEFS = new Map<string, SetiGlyph>();
for (const [id, def] of Object.entries(raw.iconDefinitions ?? {})) {
  const hex = def.fontCharacter?.replace(/^\\/, "");
  const cp = hex ? parseInt(hex, 16) : NaN;
  if (!Number.isFinite(cp)) continue;
  DEFS.set(id, { char: String.fromCodePoint(cp), color: def.fontColor });
}

const toLowerMap = (obj?: Record<string, string>) =>
  new Map(Object.entries(obj ?? {}).map(([k, v]) => [k.toLowerCase(), v]));

function compileLookup(base: SetiSection, over?: SetiSection): CompiledLookup {
  return {
    file: over?.file ?? base.file ?? "_default",
    fileExtensions: toLowerMap({ ...(base.fileExtensions ?? {}), ...(over?.fileExtensions ?? {}) }),
    fileNames: toLowerMap({ ...(base.fileNames ?? {}), ...(over?.fileNames ?? {}) }),
    languageIds: toLowerMap({ ...(base.languageIds ?? {}), ...(over?.languageIds ?? {}) }),
  };
}

const DARK = compileLookup(raw);
const LIGHT = compileLookup(raw, raw.light);

const EXT_LANG: Record<string, string> = {
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "javascriptreact",
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "typescriptreact",
  json: "json",
  jsonc: "jsonc",
  json5: "json5",
  jsonl: "jsonl",
  md: "markdown",
  markdown: "markdown",
  mdx: "markdown",
  py: "python",
  pyw: "python",
  pyi: "python",
  rs: "rust",
  go: "go",
  html: "html",
  htm: "html",
  css: "css",
  scss: "scss",
  sass: "sass",
  less: "less",
  php: "php",
  java: "java",
  c: "c",
  h: "c",
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  hh: "cpp",
  cs: "csharp",
  sh: "shellscript",
  bash: "shellscript",
  zsh: "shellscript",
  fish: "shellscript",
  yml: "yaml",
  yaml: "yaml",
  xml: "xml",
  plist: "xml",
  svg: "xml",
  vue: "vue",
  svelte: "svelte",
  rb: "ruby",
  swift: "swift",
  kt: "kotlin",
  kts: "kotlin",
  dart: "dart",
  lua: "lua",
  sql: "sql",
  mysql: "sql",
  pgsql: "sql",
  sqlite: "sql",
  toml: "toml",
  ini: "properties",
  env: "dotenv",
  bat: "bat",
  cmd: "bat",
  ps1: "powershell",
  psm1: "powershell",
  r: "r",
  pl: "perl",
  hs: "haskell",
  ex: "elixir",
  exs: "elixir",
  clj: "clojure",
  scala: "scala",
  groovy: "groovy",
  gradle: "gradle",
  graphql: "graphql",
  gql: "graphql",
  prisma: "prisma",
  tf: "terraform",
  tex: "latex",
  jl: "julia",
  txt: "plaintext",
  log: "log",
  diff: "ignore",
  patch: "ignore",
};

function resolveSpecialLang(base: string): string | null {
  if (base === "dockerfile" || base.startsWith("dockerfile.")) return "dockerfile";
  if (/^(docker-)?compose(\..+)?\.ya?ml$/.test(base)) return "dockercompose";
  if (base === "makefile" || base === "gnumakefile") return "makefile";
  if (base === ".env" || base.startsWith(".env.")) return "dotenv";
  if (base === ".gitignore" || base === ".dockerignore" || base === ".npmignore" || base.startsWith(".git")) return "ignore";
  return null;
}

const FALLBACK_GLYPH: SetiGlyph = { char: "\uE023", color: "#d4d7d6" };

/** Resolve a filename to the official VS Code Seti font character & color. */
export function resolveSetiIcon(filename: string, light = false): SetiGlyph {
  const L = light ? LIGHT : DARK;
  const base = (filename.split(/[\\/]/).pop() ?? filename).trim().toLowerCase();
  if (!base) return DEFS.get(L.file) ?? FALLBACK_GLYPH;

  const byName = L.fileNames.get(base);
  if (byName && DEFS.has(byName)) return DEFS.get(byName)!;

  const specialLang = resolveSpecialLang(base);
  if (specialLang) {
    const id = L.languageIds.get(specialLang);
    if (id && DEFS.has(id)) return DEFS.get(id)!;
  }

  // Match compound extensions longest-first (e.g. spec.tsx -> tsx, d.ts -> ts).
  const parts = base.split(".");
  for (let i = 1; i < parts.length; i++) {
    const suffix = parts.slice(i).join(".");
    const hit = L.fileExtensions.get(suffix);
    if (hit && DEFS.has(hit)) return DEFS.get(hit)!;
  }

  const ext = parts.length > 1 ? parts[parts.length - 1] : "";
  const lang = EXT_LANG[ext];
  if (lang) {
    const id = L.languageIds.get(lang);
    if (id && DEFS.has(id)) return DEFS.get(id)!;
  }

  return DEFS.get(L.file) ?? FALLBACK_GLYPH;
}
