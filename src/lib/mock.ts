// Backend tiruan untuk mode pratinjau browser (npm run dev tanpa Electron).
// Hanya dimuat saat import.meta.env.DEV dan bukan di dalam aplikasi desktop.

import { tl } from "../i18n";
import type { ClaudeModel, FileEntry, GitFile, RunTarget, SearchMatch, Snapshot, TodoItem } from "./types";

const demoPending = new Map<string, () => void>();
const demoTimers = new Map<string, ReturnType<typeof setInterval>>();

const DEMO_EXTENSIONS = [
  {
    id: "dracula-theme.theme-dracula",
    namespace: "dracula-theme",
    name: "theme-dracula",
    version: "2.25.1",
    displayName: "Dracula Official",
    description: "Official Dracula Theme. A dark theme for many editors, shells, and more.",
    downloads: 7850000,
    icon: null,
    verified: true,
    rating: 4.8,
    reviews: 412,
    manifestUrl: null,
    categories: ["Themes"],
  },
  {
    id: "Catppuccin.catppuccin-vsc",
    namespace: "Catppuccin",
    name: "catppuccin-vsc",
    version: "3.15.2",
    displayName: "Catppuccin for VS Code",
    description: "Soothing pastel theme for VS Code & Alexel Studio.",
    downloads: 3420000,
    icon: null,
    verified: true,
    rating: 4.9,
    reviews: 289,
    manifestUrl: null,
    categories: ["Themes"],
  },
  {
    id: "PKief.material-icon-theme",
    namespace: "PKief",
    name: "material-icon-theme",
    version: "5.14.0",
    displayName: "Material Icon Theme",
    description: "Material Design Icons for Visual Studio Code & Open VSX.",
    downloads: 24900000,
    icon: null,
    verified: true,
    rating: 4.9,
    reviews: 1204,
    manifestUrl: null,
    categories: ["Themes"],
  },
  {
    id: "svelte.svelte-vscode",
    namespace: "svelte",
    name: "svelte-vscode",
    version: "109.2.0",
    displayName: "Svelte for VS Code",
    description: "Svelte language support, syntax highlighting, and diagnostics.",
    downloads: 2180000,
    icon: null,
    verified: true,
    rating: 4.7,
    reviews: 158,
    manifestUrl: null,
    categories: ["Programming Languages"],
  },
  {
    id: "Vue.volar",
    namespace: "Vue",
    name: "volar",
    version: "2.1.10",
    displayName: "Vue - Official",
    description: "Language support for Vue 3 single-file components.",
    downloads: 5400000,
    icon: null,
    verified: true,
    rating: 4.6,
    reviews: 310,
    manifestUrl: null,
    categories: ["Programming Languages"],
  },
  {
    id: "dsznajder.es7-react-js-snippets",
    namespace: "dsznajder",
    name: "es7-react-js-snippets",
    version: "4.4.3",
    displayName: "ES7+ React/Redux/React-Native snippets",
    description: "Extensions for React, React-Native and Redux in JS/TS with ES7+ syntax.",
    downloads: 11200000,
    icon: null,
    verified: true,
    rating: 4.8,
    reviews: 520,
    manifestUrl: null,
    categories: ["Snippets"],
  },
  {
    id: "esbenp.prettier-vscode",
    namespace: "esbenp",
    name: "prettier-vscode",
    version: "11.0.0",
    displayName: "Prettier - Code formatter",
    description: "Code formatter using prettier for JS, TS, JSON, CSS, HTML, and Markdown.",
    downloads: 45000000,
    icon: null,
    verified: true,
    rating: 4.7,
    reviews: 1890,
    manifestUrl: null,
    categories: ["Formatters"],
  },
  {
    id: "dbaeumer.vscode-eslint",
    namespace: "dbaeumer",
    name: "vscode-eslint",
    version: "3.0.10",
    displayName: "ESLint",
    description: "Integrates ESLint JavaScript into your editor.",
    downloads: 34200000,
    icon: null,
    verified: true,
    rating: 4.6,
    reviews: 970,
    manifestUrl: null,
    categories: ["Linters"],
  },
  {
    id: "vscodevim.vim",
    namespace: "vscodevim",
    name: "vim",
    version: "1.28.1",
    displayName: "Vim",
    description: "Vim emulation keymap for your editor.",
    downloads: 6800000,
    icon: null,
    verified: true,
    rating: 4.7,
    reviews: 640,
    manifestUrl: null,
    categories: ["Keymaps"],
  },
];
const ROOT = "/Users/demo/alexel-project";
const DEMO_PROJECTS = [
  { path: ROOT, name: "alexel-demo", kind: "React / Vite", git: true },
  { path: "/Users/demo/Projects/toko-online", name: "toko-online", kind: "Laravel", git: true },
  { path: "/Users/demo/Projects/portofolio", name: "portofolio", kind: "Node", git: true },
];

const SEED: Record<string, string> = {
  "src/index.tsx": `import { useState, useEffect } from "react";
import { useDebounce } from "./hooks/useDebounce";

type EditorProps = { path: string; initial: string };

export function Editor({ path, initial }: EditorProps) {
  const [doc, setDoc] = useState(initial);
  const [dirty, setDirty] = useState(false);
  const debounced = useDebounce(doc, 2000);

  // TODO: tampilkan indikator "menyimpan…"
  useEffect(() => {
    if (!dirty) return;
    console.log("Saving", path, debounced.length);
    setDirty(false);
  }, [debounced, dirty, path]);

  return <main>{doc}</main>;
}
`,
  "src/hooks/useDebounce.ts": `import { useEffect, useState } from "react";

export function useDebounce<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}
`,
  "src-tauri/src/api.rs": `use std::fs;
use std::path::Path;

pub fn write_file_text(path: String, content: String) -> Result<(), String> {
    let p = Path::new(&path);
    if let Some(dir) = p.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    // FIXME: tulis atomik lewat berkas sementara
    fs::write(p, content).map_err(|e| e.to_string())
}

pub fn read_file_text(path: String) -> Result<String, String> {
    fs::read_to_string(&path).map_err(|e| e.to_string())
}
`,
  "scripts/analyze.py": `import json
from pathlib import Path


def count_lines(root: str) -> dict:
    totals = {}
    for f in Path(root).rglob("*"):
        if f.suffix in (".ts", ".rs", ".py"):
            n = len(f.read_text().splitlines())
            totals[f.suffix] = totals.get(f.suffix, 0) + n
    return totals


if __name__ == "__main__":
    print(json.dumps(count_lines("."), indent=2))
`,
  "public/index.html": `<!doctype html>
<html lang="id">
<head>
  <meta charset="utf-8" />
  <title>Halo Alexel Studio</title>
  <link rel="stylesheet" href="style.css" />
</head>
<body>
  <main class="card">
    <h1>Halo dari Alexel Studio</h1>
    <p>Edit berkas ini, pratinjau ikut berubah.</p>
  </main>
</body>
</html>
`,
  "public/style.css": `body {
  margin: 0;
  font-family: -apple-system, sans-serif;
  display: grid;
  place-items: center;
  min-height: 100vh;
  background: #f4f1ea;
}

.card {
  padding: 32px 40px;
  border-radius: 16px;
  background: white;
}
`,
  "CLAUDE.md": `# Panduan Proyek (Alexel Studio Demo)

- Gunakan TypeScript strict mode tanpa \`any\` yang tidak perlu.
- Tulis unit test untuk setiap perubahan logika inti.
- Pertahankan tampilan responsif di layar sempit dan lebar.
`,
  ".env": `APP_NAME=AlexelDemo
PORT=1420
DATABASE_URL=postgres://demo:secret@localhost:5432/alexel_demo
OPENAI_API_KEY=sk-demo-placeholder
`,
  ".env.example": `APP_NAME=
PORT=1420
DATABASE_URL=
OPENAI_API_KEY=
`,
  "docker-compose.yml": `services:
  postgres:
    image: postgres:16-alpine
    ports:
      - "5432:5432"
    environment:
      POSTGRES_DB: alexel_demo
  redis:
    image: redis:7-alpine
    ports:
      - "6379:6379"
`,
  "api.http": `### Cek status server lokal
GET http://localhost:1420/
Accept: text/html

### Contoh POST JSON
POST https://httpbin.org/post
Content-Type: application/json

{
  "studio": "Alexel Studio",
  "version": "3.1.0"
}
`,
  "README.md": `# Alexel Studio Demo

Contoh project untuk mencoba **Alexel Studio** di browser.

- Tekan \`⌘P\` untuk membuka berkas
- Tekan \`⌘⇧P\` untuk palette perintah
- Ganti desain di Pengaturan

| Fitur | Shortcut |
| --- | --- |
| Cari di project | ⌘⇧F |
| Terminal | ⌃\` |
`,
  "package.json": `{
  "name": "alexel-demo",
  "private": true,
  "scripts": {
    "dev": "vite",
    "build": "tsc && vite build",
    "test": "vitest run"
  }
}
`,
  "Cargo.toml": `[package]
name = "alexel-demo"
version = "0.1.0"
edition = "2021"
`,
};

const DEMO_PNG =
  "data:image/svg+xml;base64," +
  btoa(
    `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#0e1016"/><rect x="32" y="32" width="576" height="296" rx="14" fill="#161923" stroke="#2e3446"/><text x="320" y="175" font-size="24" text-anchor="middle" fill="#e8ecf6" font-family="sans-serif">Alexel Studio Preview</text><text x="320" y="210" font-size="14" text-anchor="middle" fill="#818a9e" font-family="sans-serif">http://localhost:1420</text></svg>`
  );

export function createMockBackend(emit: (event: string, payload: unknown) => void) {
  // Simpan berkas dengan kunci path relatif agar semua root proyek demo (alexel-project, toko-online, portofolio)
  // bekerja mulus tanpa mismatch path di Explorer, Search, Git, dan CLAUDE.md.
  let activeRoot = ROOT;
  const knownRoots = new Set<string>(DEMO_PROJECTS.map((p) => p.path));

  const files = new Map<string, string>();
  const head = new Map<string, string>();
  for (const [r, c] of Object.entries(SEED)) {
    files.set(r, c);
    head.set(r, c);
  }
  // Satu berkas dimodifikasi dan satu berkas baru supaya panel Git ada isinya.
  files.set("src/index.tsx", SEED["src/index.tsx"].replace("2000", "1500"));
  files.set("notes.md", "# Catatan\n\n- NOTE: coba fitur time-travel\n");

  const extraDirs = new Set<string>();
  const mtimes = new Map<string, number>();
  const staged = new Set<string>();
  const history = new Map<string, { t: number; c: string }[]>();
  const commits = [
    { sha: "c2fb9e0a", short: "c2fb9e0", subject: "feat: minimap dan garis error", author: "Alexel", time_s: Date.now() / 1000 - 7200, refs: "HEAD -> main, origin/main" },
    { sha: "e7b0e8e1", short: "e7b0e8e", subject: "feat: highlight PHP 8", author: "Alexel", time_s: Date.now() / 1000 - 86400, refs: "" },
    { sha: "1175bf73", short: "1175bf7", subject: "feat: panel Git Bot", author: "Alexel", time_s: Date.now() / 1000 - 172800, refs: "" },
  ];
  const stashes: { ref: string; message: string; time_s: number }[] = [];
  const tags: { name: string; sha: string; subject: string }[] = [{ name: "v3.1.0", sha: "c2fb9e0a", subject: "Alexel Studio v3.1.0" }];
  let embedConfig: {
    provider: string;
    model: string;
    baseUrl: string;
    autoEmbed: boolean;
    hasKey: boolean;
    hasKeyByProvider: Record<string, boolean>;
    persistentSecrets: boolean;
  } = {
    provider: "none",
    model: "",
    baseUrl: "",
    autoEmbed: false,
    hasKey: false,
    hasKeyByProvider: { none: false, ollama: false, onnx: false, openai: false, voyage: false, gemini: false },
    persistentSecrets: false,
  };
  const stopDemoRun = (key?: string) => {
    if (!key) return;
    demoPending.delete(key);
    const t = demoTimers.get(key);
    if (t) {
      clearInterval(t);
      demoTimers.delete(key);
    }
  };

  const now = () => Date.now();
  const clean = (p: string) => String(p || "").replace(/\\/g, "/").replace(/\/+$/, "");

  const adoptRoot = (candidate?: string | null) => {
    const c = clean(candidate ?? "");
    if (!c) return activeRoot;
    if (knownRoots.has(c)) {
      activeRoot = c;
      return activeRoot;
    }
    for (const kr of knownRoots) {
      if (c === kr || c.startsWith(kr + "/")) {
        activeRoot = kr;
        return activeRoot;
      }
    }
    if (c.startsWith("/Users/demo/")) {
      const segs = c.split("/");
      // /Users/demo/<proj> atau /Users/demo/Projects/<proj>
      const rootGuess = segs[3] === "Projects" && segs.length >= 5 ? segs.slice(0, 5).join("/") : segs.slice(0, 4).join("/");
      if (rootGuess) {
        knownRoots.add(rootGuess);
        activeRoot = rootGuess;
      }
    }
    return activeRoot;
  };

  const toRel = (p: string): string => {
    const cp = clean(p);
    if (!cp) return "";
    if (cp === activeRoot) return "";
    if (cp.startsWith(activeRoot + "/")) return cp.slice(activeRoot.length + 1);
    for (const kr of knownRoots) {
      if (cp === kr) return "";
      if (cp.startsWith(kr + "/")) return cp.slice(kr.length + 1);
    }
    return cp.replace(/^\/+/, "");
  };

  const toAbs = (relPath: string, rootDir = activeRoot) => (relPath ? `${rootDir}/${relPath}` : rootDir);

  const allDirs = () => {
    const out = new Set<string>([""]);
    for (const r of files.keys()) {
      const parts = r.split("/");
      parts.pop();
      let cur = "";
      for (const seg of parts) {
        cur = cur ? `${cur}/${seg}` : seg;
        out.add(cur);
      }
    }
    for (const d of extraDirs) out.add(d);
    return out;
  };

  const changed = (paths: string[] = []) => emit("fs-changed", { root: activeRoot, paths, git: true });

  // Terminal PTY mock
  const ptys = new Map<number, { cwd: string; line: string }>();
  let ptyNext = 1;
  const prompt = (id: number) => {
    const name = activeRoot.split("/").pop() || "alexel-demo";
    emit("pty-data", { id, data: `\r\n\x1b[32m~/${name}\x1b[0m \x1b[35mmain\x1b[0m ❯ ` });
  };

  // BYOK mock state
  let byokState = {
    activeProfileId: "ollama-local",
    persistentSecrets: true,
    profiles: [
      {
        id: "ollama-local",
        name: "Ollama Local",
        provider: "openai" as const,
        baseUrl: "http://localhost:11434/v1",
        model: "qwen2.5-coder:7b",
        models: ["qwen2.5-coder:7b", "deepseek-coder-v2:16b", "llama3.2:latest"],
        requiresKey: false,
        hasKey: true,
      },
      {
        id: "openrouter",
        name: "OpenRouter",
        provider: "openai" as const,
        baseUrl: "https://openrouter.ai/api/v1",
        model: "anthropic/claude-3.7-sonnet",
        models: ["anthropic/claude-3.7-sonnet", "openai/gpt-4.1", "google/gemini-2.5-pro"],
        requiresKey: true,
        hasKey: true,
      },
      {
        id: "anthropic-direct",
        name: "Anthropic API",
        provider: "anthropic" as const,
        baseUrl: "https://api.anthropic.com",
        model: "claude-sonnet-4-20250514",
        models: ["claude-sonnet-4-20250514", "claude-3-5-haiku-latest"],
        requiresKey: true,
        hasKey: false,
      },
    ],
  };

  // MCP mock state
  let mcpGlobal: Record<string, unknown>[] = [
    {
      id: "filesystem",
      name: "Filesystem (Demo)",
      transport: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-filesystem", "."],
      enabled: true,
      scope: "global",
    },
  ];
  let mcpProject: Record<string, unknown>[] = [];
  let extRegistries = [
    {
      id: "openvsx-public",
      name: "Open VSX",
      kind: "openvsx" as const,
      apiBaseUrl: "https://open-vsx.org/api",
      enabled: true,
      priority: 100,
      trustLevel: "public" as const,
      requireSha256: true,
      federateUpstream: true,
    },
  ];
  let mcpRegistries = [
    {
      id: "official-mcp",
      name: "Official MCP Registry",
      baseUrl: "https://registry.modelcontextprotocol.io",
      enabled: true,
    },
  ];
  const mcpOAuthConnected = new Map<string, { accountLabel?: string; scope?: string; expiresAt: number }>();
  let agentPlugins: {
    id: string;
    name: string;
    version?: string;
    description?: string;
    source?: string;
    scope: "global" | "project";
    skills?: string[];
    commands?: string[];
    mcpServerIds?: string[];
    mcpServers?: string[];
    hookCount?: number;
    hooks?: { event?: string; name?: string; nonExecuting?: boolean }[];
    hasScripts?: boolean;
  }[] = [];
  const demoMcpRegistryServers = [
    {
      name: "io.github.modelcontextprotocol/server-filesystem",
      title: "Filesystem MCP",
      description: "Secure local file system access for MCP clients.",
      version: "1.0.0",
      packages: [{ registryType: "npm", identifier: "@modelcontextprotocol/server-filesystem", version: "latest" }],
      remotes: [],
      registryId: "official-mcp",
      registryName: "Official MCP Registry",
      isLatest: true,
    },
    {
      name: "io.github.github/github-mcp-server",
      title: "GitHub MCP Server",
      description: "Manage repositories, issues, and pull requests via MCP.",
      version: "1.2.0",
      packages: [],
      remotes: [{ type: "streamable-http", url: "https://api.githubcopilot.com/mcp/", headers: [] }],
      registryId: "official-mcp",
      registryName: "Official MCP Registry",
      isLatest: true,
    },
  ];
  let securityAudit: { id: string; ts: number; category: string; action: string; target: string; decision: string; detail?: string }[] = [
    { id: "demo-audit-1", ts: Date.now() - 60_000, category: "trust", action: "trust_workspace", target: ROOT, decision: "allowed", detail: tl("Mode pratinjau") },
  ];

  // Worktree mock state
  const worktrees: { path: string; head: string; branch: string | null; isMain: boolean }[] = [];

  // Docker mock state
  let dockerContainers = [
    {
      id: "dk-pg-1",
      name: "alexel-postgres",
      image: "postgres:16-alpine",
      state: "running",
      status: "Up 2 hours",
      ports: "0.0.0.0:5432->5432/tcp",
      published: [{ host: 5432, container: 5432 }],
      project: "alexel-demo",
      service: "postgres",
      created: "2 days ago",
      db: "postgres" as const,
    },
    {
      id: "dk-rd-2",
      name: "alexel-redis",
      image: "redis:7-alpine",
      state: "running",
      status: "Up 2 hours",
      ports: "0.0.0.0:6379->6379/tcp",
      published: [{ host: 6379, container: 6379 }],
      project: "alexel-demo",
      service: "redis",
      created: "2 days ago",
      db: "redis" as const,
    },
  ];
  let dockerImages = [
    { id: "img-pg", repo: "postgres", tag: "16-alpine", size: "242 MB", created: "3 weeks ago" },
    { id: "img-rd", repo: "redis", tag: "7-alpine", size: "41 MB", created: "2 weeks ago" },
  ];

  // Database mock state
  let dbConns: (Record<string, unknown> & { id: string; name: string; kind: string; connected: boolean })[] = [
    { id: "demo-pg", name: "alexel_demo (Postgres)", kind: "postgres", host: "127.0.0.1", port: 5432, database: "alexel_demo", user: "demo", env: "dev", connected: true },
  ];

  // HTTP secrets mock state
  const httpSecrets = new Set<string>(["DEMO_API_TOKEN"]);

  // Remote SSH & Port Forwarding mock state
  let sshHosts: { target: string; hostname?: string; user?: string; port?: number; source: "config" | "saved" }[] = [
    { target: "staging-web", hostname: "10.0.0.24", user: "deploy", port: 22, source: "config" },
  ];
  let sshForwards: { id: string; hostId: string; target: string; localPort: number; remoteHost: string; remotePort: number; status: "active" | "error" }[] = [];

  // Browser mock state
  let browserSeq = 1;
  const browsers = new Map<number, { url: string; title: string; inspectMode: boolean }>();

  const gitFiles = (): GitFile[] => {
    const out: GitFile[] = [];
    for (const [r, c] of files) {
      const h = head.get(r);
      if (h === c) continue;
      const isStaged = staged.has(r);
      const untracked = h === undefined;
      out.push({
        path: r,
        xy: untracked ? (isStaged ? "A " : "??") : isStaged ? "M " : " M",
        staged: isStaged,
        unstaged: !isStaged,
        untracked: untracked && !isStaged,
        conflicted: false,
      });
    }
    for (const r of head.keys()) {
      if (!files.has(r)) out.push({ path: r, xy: " D", staged: false, unstaged: true, untracked: false, conflicted: false });
    }
    return out;
  };

  const demoLoggedIn = new Map<string, boolean>([
    ["claude", true],
    ["codex", true],
    ["antigravity", true],
  ]);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- mock IPC untuk pratinjau browser; argumen tiap perintah berbeda
  const handlers: Record<string, (a: any) => unknown> = {
    list_dir: ({ dirPath }) => {
      adoptRoot(dirPath);
      const dirRel = toRel(dirPath);
      const prefix = dirRel ? `${dirRel}/` : "";
      const out: FileEntry[] = [];
      const seen = new Set<string>();
      for (const d of allDirs()) {
        if (!d || d === dirRel) continue;
        if (prefix && !d.startsWith(prefix)) continue;
        const rest = prefix ? d.slice(prefix.length) : d;
        if (!rest.includes("/") && !seen.has(d)) {
          seen.add(d);
          out.push({ name: rest, path: toAbs(d), is_dir: true, is_symlink: false });
        }
      }
      for (const [r, c] of files) {
        if (prefix && !r.startsWith(prefix)) continue;
        const rest = prefix ? r.slice(prefix.length) : r;
        if (!rest.includes("/")) {
          out.push({ name: rest, path: toAbs(r), is_dir: false, is_symlink: false, size: c.length, extension: rest.includes(".") ? rest.split(".").pop() : undefined });
        }
      }
      return out.sort((a, b) => Number(b.is_dir) - Number(a.is_dir) || a.name.localeCompare(b.name));
    },
    read_file_text: ({ path }) => {
      adoptRoot(path);
      const r = toRel(path);
      let c = files.get(r);
      if (c === undefined && r === "settings.json") {
        try {
          c = localStorage.getItem("alexel-demo:settings") || "{}";
        } catch {
          c = "{}";
        }
        try {
          c = JSON.stringify(JSON.parse(c), null, 2) + "\n";
        } catch {
          /* keep raw */
        }
        files.set(r, c);
      }
      if (c === undefined) throw new Error(tl("Berkas tidak ditemukan: {path}", { path }));
      return { content: c, mtime_ms: mtimes.get(r) ?? 1, eol: "lf" };
    },
    read_file_head: ({ path, max = 4096 }) => {
      const r = toRel(path);
      const c = files.get(r) ?? "";
      return { data: btoa(unescape(encodeURIComponent(c.slice(0, max)))), size: c.length };
    },
    read_file_image: () => ({
      data_url:
        "data:image/svg+xml;base64," +
        btoa(`<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" rx="16" fill="#7aa2f7"/><text x="160" y="110" font-size="28" text-anchor="middle" fill="#0e1016" font-family="sans-serif">Alexel Studio</text></svg>`),
      size_bytes: 1200,
      format: "svg",
    }),
    write_file_text: ({ path, content }) => {
      adoptRoot(path);
      const r = toRel(path);
      files.set(r, content);
      const t = now();
      mtimes.set(r, t);
      const h = history.get(r) ?? [];
      if (h[h.length - 1]?.c !== content) h.push({ t, c: content });
      history.set(r, h.slice(-80));
      return t;
    },
    write_file_base64: () => undefined,
    file_mtime: ({ path }) => mtimes.get(toRel(path)) ?? 1,
    create_file: ({ path }) => {
      adoptRoot(path);
      const r = toRel(path);
      if (files.has(r)) throw new Error("Sudah ada berkas dengan nama itu.");
      files.set(r, "");
      changed([toAbs(r)]);
    },
    create_dir: ({ path }) => {
      adoptRoot(path);
      extraDirs.add(toRel(path));
      changed();
    },
    delete_entry: ({ path }) => {
      const r = toRel(path);
      for (const k of [...files.keys()]) if (k === r || k.startsWith(r + "/")) files.delete(k);
      extraDirs.delete(r);
      changed([path]);
      return null;
    },
    restore_deleted: () => undefined,
    rename_entry: ({ oldPath, newPath }) => {
      const oldRel = toRel(oldPath);
      const newRel = toRel(newPath);
      for (const [k, c] of [...files]) {
        if (k === oldRel || k.startsWith(oldRel + "/")) {
          files.delete(k);
          files.set(newRel + k.slice(oldRel.length), c);
        }
      }
      changed([oldPath, newPath]);
    },
    duplicate_entry: ({ path }) => {
      const r = toRel(path);
      const i = r.lastIndexOf(".");
      const nr = i > r.lastIndexOf("/") ? `${r.slice(0, i)} copy${r.slice(i)}` : `${r} copy`;
      files.set(nr, files.get(r) ?? "");
      const abs = toAbs(nr);
      changed([abs]);
      return abs;
    },
    reveal_in_finder: () => undefined,
    history_list: ({ path }): Snapshot[] =>
      [...(history.get(toRel(path)) ?? [])].reverse().map((s) => ({ id: String(s.t), time_ms: s.t, size: s.c.length, lines: s.c.split("\n").length })),
    history_read: ({ path, id }) => history.get(toRel(path))?.find((s) => String(s.t) === id)?.c ?? "",
    list_project_files: ({ root }) => {
      adoptRoot(root);
      return [...files.keys()].sort();
    },
    search_project: ({ root, query, isRegex, caseSensitive, wholeWord }) => {
      adoptRoot(root);
      if (!query) return { matches: [], files_searched: 0, truncated: false };
      let src = isRegex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (wholeWord) src = `(?<!\\w)(?:${src})(?!\\w)`;
      let re: RegExp;
      try {
        re = new RegExp(src, caseSensitive ? "g" : "gi");
      } catch (e) {
        throw new Error(`Regex tidak valid: ${(e as Error).message}`, { cause: e });
      }
      const matches: SearchMatch[] = [];
      for (const [r, c] of files) {
        c.split("\n").forEach((line, i) => {
          for (const m of line.matchAll(re)) {
            if (!m[0]) continue;
            matches.push({ path: toAbs(r), rel: r, line: i + 1, col: (m.index ?? 0) + 1, len: m[0].length, text: line });
          }
        });
      }
      return { matches, files_searched: files.size, truncated: false };
    },
    replace_in_files: ({ paths, query, replacement, isRegex, caseSensitive, wholeWord }) => {
      if (!query) return 0;
      let src = isRegex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (wholeWord) src = `(?<!\\w)(?:${src})(?!\\w)`;
      let re: RegExp;
      try {
        re = new RegExp(src, caseSensitive ? "gm" : "gim");
      } catch (e) {
        throw new Error(`Regex tidak valid: ${(e as Error).message}`, { cause: e });
      }
      let n = 0;
      for (const p of paths) {
        const r = toRel(p);
        const c = files.get(r);
        if (c === undefined) continue;
        const count = [...c.matchAll(re)].length;
        if (!count) continue;
        n += count;
        files.set(r, isRegex ? c.replace(re, replacement) : c.replace(re, () => replacement));
      }
      if (n > 0) changed(paths);
      return n;
    },
    scan_todos: ({ root } = {}) => {
      adoptRoot(root);
      const out: TodoItem[] = [];
      const re = /(?:^|[^A-Za-z0-9_])(TODO|FIXME|HACK|BUG|XXX|NOTE)\b[:\s(]*(.*)/;
      for (const [r, c] of files) {
        c.split("\n").forEach((line, i) => {
          const m = line.match(re);
          if (m) out.push({ path: toAbs(r), rel: r, line: i + 1, tag: m[1], text: m[2].replace(/\*\/|-->/g, "").trim() });
        });
      }
      return out;
    },
    codebase_search: () => [],
    codebase_index_stats: () => ({
      indexed: true,
      files: files.size,
      symbols: 0,
      calls: 0,
      embeddings: 0,
      provider: "none",
      model: "",
      updatedAt: Date.now(),
      backend: "sqlite-fts5",
      workerIsolated: false,
    }),
    codebase_reindex: () => ({ files: files.size, symbols: 0, calls: 0, updatedAt: Date.now() }),
    codebase_symbols: () => [],
    codebase_call_hierarchy: ({ symbol = "" } = {}) => ({ symbol: String(symbol), definitions: [], incoming: [], outgoing: [] }),
    codebase_embed_config_get: () => ({
      ...embedConfig,
      hasKeyByProvider: { ...embedConfig.hasKeyByProvider },
    }),
    codebase_embed_config_save: ({ config } = {}) => {
      const c = (config ?? {}) as { provider?: string; model?: string; baseUrl?: string; autoEmbed?: boolean; apiKey?: string | null };
      const provider = typeof c.provider === "string" ? c.provider : embedConfig.provider;
      const hasKeyByProvider = { ...embedConfig.hasKeyByProvider };
      if (c.apiKey === null) hasKeyByProvider[provider] = false;
      else if (typeof c.apiKey === "string" && c.apiKey.trim()) hasKeyByProvider[provider] = true;
      embedConfig = {
        provider,
        model: typeof c.model === "string" ? c.model.trim() : embedConfig.model,
        baseUrl: typeof c.baseUrl === "string" ? c.baseUrl.trim().replace(/\/+$/, "") : embedConfig.baseUrl,
        autoEmbed: typeof c.autoEmbed === "boolean" ? c.autoEmbed : embedConfig.autoEmbed,
        hasKey: !!hasKeyByProvider[provider],
        hasKeyByProvider,
        persistentSecrets: false,
      };
      return { ...embedConfig, hasKeyByProvider: { ...embedConfig.hasKeyByProvider } };
    },
    codebase_embed_test: () => ({ ok: true, provider: "none", model: "", latencyMs: 1 }),
    codebase_embed_sync: () => ({ embedded: 0, skipped: 0, total: files.size, provider: "none", model: "" }),
    orchestrator_list: () => [],
    orchestrator_start: () => {
      throw new Error("Orchestrator v2 membutuhkan aplikasi desktop Alexel Studio.");
    },
    orchestrator_diff: () => ({ branch: "main", dirty: [], committed: [], stat: "", patch: "", hasChanges: false }),
    orchestrator_retest: () => {
      throw new Error("Orchestrator v2 membutuhkan aplikasi desktop Alexel Studio.");
    },
    orchestrator_merge: () => ({ ok: false, conflicts: false, output: "Mode pratinjau browser." }),
    orchestrator_cancel: () => false,
    orchestrator_cleanup: () => false,
    mcp_resources: () => ({ resources: [], errors: [] }),
    mcp_read_resource: () => [],
    mcp_prompts: () => ({ prompts: [], errors: [] }),
    mcp_get_prompt: () => ({ messages: [] }),
    mcp_builtin_status: () => ({ running: false, url: null, tools: 6, resources: 4, prompts: 3 }),
    mcp_registry_list: () => mcpRegistries,
    mcp_registry_save: ({ registries = [] } = {}) => {
      if (Array.isArray(registries)) mcpRegistries = registries;
      return mcpRegistries;
    },
    mcp_registry_search: ({ query = "", registryId } = {}) => {
      const q = String(query ?? "").trim().toLowerCase();
      const filtered = q
        ? demoMcpRegistryServers.filter((s) => `${s.name} ${s.title} ${s.description}`.toLowerCase().includes(q))
        : demoMcpRegistryServers;
      const reg = mcpRegistries.find((r) => r.id === registryId) ?? mcpRegistries[0];
      return {
        servers: filtered,
        nextCursor: null,
        count: filtered.length,
        registryId: reg?.id ?? "official-mcp",
        registryName: reg?.name ?? "Official MCP Registry",
      };
    },
    mcp_registry_server: ({ serverName }) =>
      demoMcpRegistryServers.find((s) => s.name === serverName) ?? demoMcpRegistryServers[0],
    mcp_oauth_connect: ({ server } = {}) => {
      const id = String(server?.id ?? "remote");
      const scope = String(server?.scope ?? "global");
      const expiresAt = Date.now() + 3600_000;
      mcpOAuthConnected.set(`${scope}:${id}`, { accountLabel: "demo@alexel", scope: "mcp:tools", expiresAt });
      return {
        ok: true,
        status: { connected: true, expired: false, hasRefreshToken: true, resourceMatches: true, expiresAt, accountLabel: "demo@alexel", scope: "mcp:tools" },
      };
    },
    mcp_oauth_disconnect: ({ serverId, scope = "global" } = {}) => {
      mcpOAuthConnected.delete(`${String(scope)}:${String(serverId)}`);
      return { ok: true };
    },
    mcp_oauth_status: ({ server } = {}) => {
      const id = String(server?.id ?? "");
      const scope = String(server?.scope ?? "global");
      const hit = mcpOAuthConnected.get(`${scope}:${id}`);
      return hit
        ? { connected: true, expired: false, hasRefreshToken: true, resourceMatches: true, expiresAt: hit.expiresAt, accountLabel: hit.accountLabel, scope: hit.scope }
        : { connected: false, expired: false, hasRefreshToken: false, resourceMatches: true };
    },
    agent_plugin_preview: ({ source = "" } = {}) => ({
      plugins: [
        {
          id: "demo-plugin",
          name: `Demo Plugin (${String(source || "local")})`,
          version: "1.0.0",
          description: "Pratinjau plugin dalam mode browser.",
          source: String(source),
          skills: [{ name: "code-review", description: "Review perubahan kode" }],
          commands: [{ name: "audit", description: "Audit cepat" }],
          mcpServers: [],
          hooks: [],
          warnings: [],
        },
      ],
      warnings: [],
    }),
    agent_plugin_install: ({ source = "", opts = {} } = {}) => {
      const sel = opts?.selected;
      const comp = opts?.components;
      const includeSkills = sel?.skills !== undefined ? Boolean(sel.skills) : comp?.skills !== undefined ? Boolean(comp.skills) : true;
      const includeCommands = sel?.commands !== undefined ? Boolean(sel.commands) : comp?.commands !== undefined ? Boolean(comp.commands) : true;
      const includeMcp = sel?.mcp !== undefined ? Boolean(sel.mcp) : comp?.mcpServers !== undefined ? Boolean(comp.mcpServers) : true;
      const entry = {
        id: String(opts?.pluginId || `plugin-${Date.now().toString(36)}`),
        name: String(source || "Demo Plugin"),
        version: "1.0.0",
        source: String(source),
        scope: opts?.scope === "project" ? ("project" as const) : ("global" as const),
        skills: includeSkills ? ["code-review"] : [],
        commands: includeCommands ? ["audit"] : [],
        mcpServerIds: includeMcp ? [] : [],
        mcpServers: includeMcp ? [] : [],
        hookCount: 0,
        hooks: [],
      };
      agentPlugins = [...agentPlugins.filter((p) => p.id !== entry.id), entry];
      return { installed: 1, plugin: entry };
    },
    agent_plugins_list: () => ({ items: agentPlugins, projectTrusted: true }),
    agent_plugin_remove: ({ id } = {}) => {
      agentPlugins = agentPlugins.filter((p) => p.id !== String(id));
      return true;
    },
    agent_skill_read: ({ id } = {}) => ({ id: String(id ?? ""), content: "# Demo Skill\n\nPratinjau dokumen SKILL.md.", references: [], scripts: [] }),
    exthost_lm_tools: () => [],
    exthost_mcp_defs: () => [],
    exthost_chat_invoke: (a = {}) => ({
      text: `[Preview ExtHost @${String(a.id ?? a.participantId ?? "ext")}] ${String(a.prompt ?? "")}`,
    }),
    remote_server_list: () => [],
    remote_server_connect: () => {
      throw new Error("Remote Server v4 membutuhkan aplikasi desktop Alexel Studio.");
    },
    remote_server_disconnect: () => false,
    remote_server_rpc: () => ({}),
    remote_server_spawn: () => {
      throw new Error("Remote Server v4 membutuhkan aplikasi desktop Alexel Studio.");
    },
    remote_server_write: () => ({ ok: false }),
    remote_server_kill: () => ({ ok: false }),
    remote_server_watch: () => {
      throw new Error("Remote Server v4 membutuhkan aplikasi desktop Alexel Studio.");
    },
    remote_server_unwatch: () => ({ ok: false }),
    liveshare_host_start: () => {
      throw new Error("Live Share membutuhkan aplikasi desktop Alexel Studio.");
    },
    liveshare_host_status: () => null,
    liveshare_host_stop: () => false,
    project_overview: ({ root } = {}) => {
      adoptRoot(root);
      const by = new Map<string, { files: number; bytes: number }>();
      let total = 0;
      for (const [r, c] of files) {
        const ext = r.includes(".") ? r.split(".").pop()! : "lainnya";
        const e = by.get(ext) ?? { files: 0, bytes: 0 };
        e.files++;
        e.bytes += c.length;
        by.set(ext, e);
        total += c.length;
      }
      return {
        name: activeRoot.split("/").pop() || "alexel-demo",
        file_count: files.size,
        total_bytes: total,
        languages: [...by].map(([ext, v]) => ({ ext, ...v })).sort((a, b) => b.bytes - a.bytes),
        last_modified_ms: now() - 60_000,
        last_modified_file: "src/index.tsx",
        truncated: false,
      };
    },

    // Git
    git_status: ({ projectDir } = {}) => {
      adoptRoot(projectDir);
      return { is_repo: true, root: activeRoot, branch: "main", upstream: "origin/main", ahead: 1, behind: 0, files: gitFiles() };
    },
    git_has_head: () => commits.length > 0,
    git_stage: ({ paths }) => {
      const list: string[] = paths?.length ? paths.map((p: string) => toRel(p)) : gitFiles().map((f) => f.path);
      list.forEach((r) => staged.add(r));
    },
    git_unstage: ({ paths }) => {
      if (!paths?.length) staged.clear();
      else paths.forEach((p: string) => staged.delete(toRel(p)));
    },
    git_discard: ({ paths = [], untracked = [] }) => {
      paths.forEach((p: string) => {
        const r = toRel(p);
        const h = head.get(r);
        if (h !== undefined) files.set(r, h);
      });
      untracked.forEach((p: string) => files.delete(toRel(p)));
      changed();
    },
    git_commit: ({ message, amend }) => {
      if (!amend && !staged.size) throw new Error("Commit gagal: tidak ada perubahan yang di-stage.");
      for (const r of staged) head.set(r, files.get(r) ?? "");
      staged.clear();
      const sha = Math.random().toString(16).slice(2, 9);
      if (amend && commits.length) commits[0] = { ...commits[0], sha, short: sha, subject: message || commits[0].subject, time_s: Date.now() / 1000 };
      else commits.unshift({ sha, short: sha, subject: message, author: "Kamu", time_s: Date.now() / 1000, refs: "HEAD -> main" });
      changed();
      return sha;
    },
    git_push: () => "To github.com:demo/alexel-demo.git\n   c2fb9e0..a91c3d2  main -> main",
    git_pull: () => "Already up to date.",
    git_fetch: () => "Fetched origin (mode pratinjau).",
    git_log: () => commits,
    git_stash_list: () => stashes,
    git_stash_push: ({ message }) => {
      stashes.unshift({ ref: `stash@{${stashes.length}}`, message: message || "WIP on main", time_s: Date.now() / 1000 });
    },
    git_stash_apply: ({ ref, pop }) => {
      if (pop) {
        const i = stashes.findIndex((s) => s.ref === ref);
        if (i >= 0) stashes.splice(i, 1);
      }
      return { ok: true, conflicts: false, output: "Applied stash (mode pratinjau)." };
    },
    git_stash_drop: ({ ref }) => {
      const i = stashes.findIndex((s) => s.ref === ref);
      if (i >= 0) stashes.splice(i, 1);
    },
    git_branches: () => ({ current: "main", local: ["main", "fitur/tema"] }),
    git_diff_branch: ({ baseRef = "main" }: { baseRef?: string } = {}) => ({
      baseRef,
      headRef: "HEAD",
      files: [
        {
          path: "src/index.tsx",
          additions: 2,
          deletions: 1,
          patch: [
            "diff --git a/src/index.tsx b/src/index.tsx",
            "--- a/src/index.tsx",
            "+++ b/src/index.tsx",
            "@@ -1,4 +1,5 @@",
            ' import { App } from "./App";',
            "-export const version = \"2.5.0\";",
            "+export const version = \"3.1.0\";",
            "+export const engine = \"codemirror-merge\";",
            " export default App;",
          ].join("\n"),
        },
      ],
    }),
    git_log_filtered: () => commits,
    git_rebase_plan: () => [],
    git_interactive_rebase: () => ({ ok: true, conflicts: false, output: "Rebase selesai (pratinjau)." }),
    git_remote_branches: () => ["origin/main"],
    git_branch_delete: () => undefined,
    git_branch_rename: () => undefined,
    git_tags: () => tags,
    git_tag_create: ({ name, target, message }) => {
      tags.unshift({ name, sha: target || commits[0]?.sha || "c2fb9e0a", subject: message || name });
    },
    git_tag_delete: ({ name }) => {
      const i = tags.findIndex((t) => t.name === name);
      if (i >= 0) tags.splice(i, 1);
    },
    git_op_state: () => ({ op: null, conflicts: 0 }),
    git_merge: () => ({ ok: true, conflicts: false, output: "Already up to date." }),
    git_rebase: () => ({ ok: true, conflicts: false, output: "Current branch main is up to date." }),
    git_cherry_pick: () => ({ ok: true, conflicts: false, output: "Cherry-pick selesai (mode pratinjau)." }),
    git_revert_commit: () => ({ ok: true, conflicts: false, output: "Revert selesai (mode pratinjau)." }),
    git_op_continue: () => ({ ok: true, conflicts: false, output: "Operasi dilanjutkan." }),
    git_op_abort: () => undefined,
    git_apply_patch: () => undefined,
    git_blame: ({ path }) => {
      const r = toRel(path);
      const count = (files.get(r) ?? "").split("\n").length;
      const sha = commits[0].sha;
      return {
        lines: Array.from({ length: count }, () => sha),
        commits: { [sha]: { author: commits[0].author, time_s: commits[0].time_s, summary: commits[0].subject } },
      };
    },
    git_show_commit: ({ sha }) => {
      const c = commits.find((x) => x.sha === sha) ?? commits[0];
      return { text: `commit ${c.sha}\nAuthor: ${c.author}\n\n    ${c.subject}\n\ndiff --git a/src/index.tsx b/src/index.tsx\n--- a/src/index.tsx\n+++ b/src/index.tsx\n@@ -1,3 +1,3 @@\n-const debounced = useDebounce(doc, 2000);\n+const debounced = useDebounce(doc, 1500);\n`, truncated: false };
    },
    git_checkout: () => undefined,
    git_init: () => undefined,
    git_head_content: ({ path }) => head.get(toRel(path)) ?? null,
    git_show_index: ({ path }) => files.get(toRel(path)) ?? null,
    git_diff_file: () => "",
    git_auto_commit_file: () => "Commit a91c3d2 (mode pratinjau)",
    git_commit_context: () => {
      const list = gitFiles();
      return {
        staged: list.some((f) => f.staged),
        files: list.map((f) => f.path),
        diff: list.length ? `diff --git a/src/index.tsx b/src/index.tsx\n-  const debounced = useDebounce(doc, 2000);\n+  const debounced = useDebounce(doc, 1500);\n` : "",
        truncated: false,
        recent: commits.map((c) => c.subject),
      };
    },

    // Terminal
    pty_spawn: ({ command }) => {
      const id = ptyNext++;
      ptys.set(id, { cwd: activeRoot, line: "" });
      setTimeout(() => {
        emit("pty-data", { id, data: `\x1b[2m${tl("Mode pratinjau browser: terminal tiruan. Di aplikasi Alexel Studio ini shell zsh sungguhan.")}\x1b[0m` });
        if (command) {
          emit("pty-data", { id, data: `\r\n\x1b[36m$ ${command}\x1b[0m\r\nVITE v8.0.16  ready in 312 ms\r\n➜  Local: http://localhost:1420/\r\n` });
          if (!/dev|serve|watch/.test(command)) {
            setTimeout(() => emit("pty-exit", { id, code: 0, elapsed_ms: 840 }), 600);
          }
        } else prompt(id);
      }, 50);
      return id;
    },
    pty_write: ({ id, data }) => {
      const s = ptys.get(id);
      if (!s) return;
      for (const ch of data as string) {
        if (ch === "\r") {
          const cmd = s.line.trim();
          s.line = "";
          let out = "";
          if (cmd === "ls") out = [...new Set([...files.keys()].map((k) => k.split("/")[0]))].sort().join("  ");
          else if (cmd === "pwd") out = s.cwd;
          else if (cmd.startsWith("echo ")) out = cmd.slice(5);
          else if (cmd === "clear") emit("pty-data", { id, data: "\x1b[2J\x1b[H" });
          else if (cmd) out = `zsh: perintah tiruan "${cmd}" selesai`;
          if (out) emit("pty-data", { id, data: "\r\n" + out });
          prompt(id);
        } else if (ch === "\x7f") {
          if (s.line) {
            s.line = s.line.slice(0, -1);
            emit("pty-data", { id, data: "\b \b" });
          }
        } else if (ch === "\x03") {
          s.line = "";
          emit("pty-data", { id, data: "^C" });
          prompt(id);
        } else if (ch >= " ") {
          s.line += ch;
          emit("pty-data", { id, data: ch });
        }
      }
    },
    pty_resize: () => undefined,
    pty_kill: ({ id }) => {
      ptys.delete(id);
      emit("pty-exit", { id, code: 130, elapsed_ms: 0 });
    },

    // Run
    command_for_file: ({ filePath }): RunTarget => {
      const ext = String(filePath).split(".").pop();
      const map: Record<string, string> = { py: "python3", ts: "npx tsx", tsx: "npx tsx", js: "node", rs: "cargo run", php: "php", html: "open" };
      const bin = map[ext ?? ""];
      if (!bin) throw new Error(tl("Belum ada runner untuk berkas .{ext}.", { ext: ext ?? "" }));
      return { id: "file", label: "Jalankan", command: bin === "cargo run" ? bin : `${bin} '${filePath}'`, cwd: activeRoot, kind: "file", detail: "" };
    },
    detect_run_targets: (): RunTarget[] => [
      { id: "npm:dev", label: "npm dev", command: "npm run dev", cwd: activeRoot, kind: "npm", detail: "vite" },
      { id: "npm:build", label: "npm build", command: "npm run build", cwd: activeRoot, kind: "npm", detail: "tsc && vite build" },
      { id: "npm:test", label: "npm test", command: "npm test", cwd: activeRoot, kind: "npm", detail: "vitest run" },
      { id: "cargo:run", label: "cargo run", command: "cargo run", cwd: activeRoot, kind: "cargo", detail: "Cargo.toml" },
      { id: "cargo:test", label: "cargo test", command: "cargo test", cwd: activeRoot, kind: "cargo", detail: "Cargo.toml" },
    ],
    test_detect: () => [{ framework: "vitest", label: "Vitest", configPath: "vite.config.ts" }],
    test_run: () => ({
      framework: "vitest",
      passed: 2,
      failed: 0,
      skipped: 0,
      durationMs: 42,
      cases: [
        { name: "preview sample suite > renders workspace", status: "passed", durationMs: 18 },
        { name: "preview sample suite > parses config safely", status: "passed", durationMs: 24 },
      ],
      rawOutput: "2 passed (mode pratinjau browser)",
    }),
    test_cancel: () => false,
    test_last_failures: () => null,

    // Agents & Claude
    claude_detect: () => ({ installed: true, path: "/Users/demo/.local/bin/claude", version: "2.1.0 (Claude Code) — pratinjau", error: null, loggedIn: true, plan: "pro" }),
    claude_inline: ({ prompt: p }) => `// Perubahan AI (pratinjau): ${String(p || "").slice(0, 60)}`,
    claude_cancel: () => undefined,
    agent_warm: ({ agent, key }) => {
      const send = (o: unknown) => emit("agent-event", { run_id: key, line: JSON.stringify(o) });
      const modelsByMockAgent: Record<string, ClaudeModel[]> = {
        codex: [
          {
            value: "gpt-5.6-luna",
            displayName: "GPT-5.6 Luna",
            description: "Model bawaan Codex",
            isDefault: true,
            defaultEffort: "medium",
            supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"],
          },
          {
            value: "o4-mini",
            displayName: "o4-mini",
            description: "Cepat dan ringkas untuk tugas harian",
            defaultEffort: "medium",
            supportedEffortLevels: ["low", "medium", "high"],
          },
        ],
        antigravity: [
          {
            value: "gemini-4-hydrogen",
            displayName: "Gemini 4 Hydrogen",
            description: "Model bawaan Antigravity",
            isDefault: true,
            defaultEffort: "medium",
            supportedEffortLevels: ["low", "medium", "high", "xhigh"],
          },
          {
            value: "gemini-4-neon",
            displayName: "Gemini 4 Neon",
            description: "Cepat untuk iterasi harian",
            defaultEffort: "medium",
            supportedEffortLevels: ["low", "medium", "high", "xhigh"],
          },
          {
            value: "claude-opus-5-5",
            displayName: "Claude Opus 5.5",
            description: "Untuk penalaran kode kompleks",
            defaultEffort: "medium",
            supportedEffortLevels: ["low", "medium", "high"],
          },
          {
            value: "gemini-pro-orchestrator",
            displayName: "Gemini Pro Orchestrator",
            description: "Orkestrator multi-langkah (tanpa opsi effort)",
            supportsEffort: false,
            supportedEffortLevels: [],
          },
        ],
        claude: [
          {
            value: "default",
            displayName: "Default (recommended)",
            description: "Opus 5.5",
            isDefault: true,
            defaultEffort: "medium",
            supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"],
            supportsAutoMode: true,
          },
          {
            value: "sonnet",
            displayName: "Sonnet",
            description: "Efisien untuk tugas rutin",
            defaultEffort: "medium",
            supportedEffortLevels: ["low", "medium", "high", "max"],
            supportsAutoMode: true,
          },
          {
            value: "opus",
            displayName: "Opus",
            description: "Untuk tugas sehari-hari yang rumit",
            defaultEffort: "high",
            supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"],
            supportsAutoMode: true,
          },
          {
            value: "haiku",
            displayName: "Haiku",
            description: "Paling cepat untuk jawaban singkat",
            supportsEffort: false,
          },
          {
            value: "claude-sonnet-4-6",
            displayName: "Claude Sonnet 4.6",
            description: "Model Sonnet berversi eksplisit",
            defaultEffort: "medium",
            supportedEffortLevels: ["low", "medium", "high", "max"],
            supportsAutoMode: true,
          },
        ],
        gemini: [
          {
            value: "gemini-2.5-pro",
            displayName: "Gemini 2.5 Pro",
            description: "Model bawaan Gemini CLI",
            isDefault: true,
            supportsEffort: false,
          },
          {
            value: "gemini-2.5-flash",
            displayName: "Gemini 2.5 Flash",
            description: "Respons cepat untuk tugas ringan",
            supportsEffort: false,
          },
        ],
        byok: [
          {
            value: "qwen2.5-coder:7b",
            displayName: "qwen2.5-coder:7b",
            description: "Ollama lokal",
            isDefault: true,
            supportsEffort: false,
          },
          {
            value: "llama3.2:latest",
            displayName: "llama3.2:latest",
            description: "Ollama lokal",
            supportsEffort: false,
          },
        ],
      };
      const models = modelsByMockAgent[String(agent ?? "claude")] ?? [];
      if (!models.length) return undefined;
      setTimeout(() => {
        send({
          type: "control_response",
          response: {
            subtype: "success",
            request_id: `init-${String(key)}`,
            response: {
              models,
              commands:
                agent === "claude"
                  ? [
                      { name: "compact", description: tl("Ringkas percakapan") },
                      { name: "review", description: tl("Tinjau perubahan") },
                    ]
                  : [],
            },
          },
        });
      }, 30);
      return undefined;
    },
    agent_once: ({ prompt: p }) => {
      const s = String(p ?? "");
      if (/commit message/i.test(s)) return "feat(editor): percepat jeda debounce autosave menjadi 1500ms";
      if (/merge conflict/i.test(s)) return "// Konflik diselesaikan oleh AI (pratinjau)";
      if (/shell command|perintah shell|terminal/i.test(s)) return "git status -sb";
      return `// Hasil AI (pratinjau browser)\n`;
    },
    agent_once_cancel: () => undefined,
    agent_complete: ({ prefix = "" }) => {
      const trimmed = String(prefix).trimEnd();
      if (trimmed.endsWith("return")) return { text: " null;", completion: " null;", provider: "ollama", model: "qwen2.5-coder:7b", latencyMs: 32 };
      return { text: "", completion: "", provider: "ollama", model: "qwen2.5-coder:7b", latencyMs: 18 };
    },
    agent_complete_cancel: () => true,
    set_workspace_diagnostics: () => null,
    git_pull_safe: () => ({ ok: true, output: "Already up to date." }),
    worktree_cleanup_tab: () => ({ removed: true, hadChanges: false }),
    agent_send: ({ key, content }) => {
      stopDemoRun(key);
      const sid = "demo-session";
      const text = (content as { type: string; text?: string }[]).map((c) => c.text ?? "").join("");
      const send = (o: unknown) => emit("agent-event", { run_id: key, line: JSON.stringify(o) });
      const reply = `Ini jawaban tiruan dari mode pratinjau browser. Kamu mengirim ${text.length} karakter. Di aplikasi Alexel Studio desktop, agen terhubung langsung ke model pilihanmu.`;
      setTimeout(
        () =>
          send({
            type: "control_response",
            response: {
              subtype: "success",
              request_id: `init-${key}`,
              response: {
                models: [
                  { value: "default", displayName: "Default (recommended)", description: "Opus 5.5", supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"] },
                  { value: "opus", displayName: "Opus 5.5", description: "Untuk tugas sehari-hari yang rumit", supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"] },
                  { value: "sonnet", displayName: "Sonnet 5.5", description: "Efisien untuk tugas rutin", supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"] },
                  { value: "haiku", displayName: "Haiku 5.5", description: "Paling cepat", supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"] },
                ],
                commands: [
                  { name: "compact", description: tl("Ringkas percakapan") },
                  { name: "review", description: tl("Tinjau perubahan") },
                ],
              },
            },
          }),
        50
      );
      setTimeout(() => send({ type: "system", subtype: "init", session_id: sid, model: "claude-opus-5-5" }), 100);
      setTimeout(() => send({ type: "assistant", message: { id: "a1", content: [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: toAbs("src/index.tsx") } }] } }), 350);
      setTimeout(() => send({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] } }), 520);
      setTimeout(
        () =>
          send({
            type: "assistant",
            message: { id: "a2", content: [{ type: "tool_use", id: "t2", name: "Edit", input: { file_path: toAbs("README.md"), old_string: "# Alexel Studio Demo", new_string: "# Alexel Studio Demo\n\nDicoba dari panel Agen AI." } }] },
          }),
        700
      );
      setTimeout(
        () =>
          send({
            type: "control_request",
            request_id: "perm1",
            request: {
              subtype: "can_use_tool",
              tool_name: "Edit",
              tool_use_id: "t2",
              input: { file_path: toAbs("README.md"), old_string: "# Alexel Studio Demo", new_string: "# Alexel Studio Demo\n\nDicoba dari panel Agen AI." },
              permission_suggestions: [{ type: "setMode", mode: "acceptEdits", destination: "session" }],
            },
          }),
        820
      );
      demoPending.set(key, () => {
        demoPending.delete(key);
        send({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t2", content: "ok" }] } });
        let i = 0;
        const words = reply.split(" ");
        send({ type: "stream_event", event: { type: "message_start", message: { id: "a3", usage: { input_tokens: 12000 } } } });
        const tick = setInterval(() => {
          send({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: (i ? " " : "") + words[i] } } });
          if (++i >= words.length) {
            clearInterval(tick);
            demoTimers.delete(key);
            send({ type: "assistant", message: { id: "a3", content: [{ type: "text", text: reply }] } });
            send({ type: "result", subtype: "success", session_id: sid, duration_ms: 2100, num_turns: 3, total_cost_usd: 0.012, result: reply, modelUsage: { "claude-opus-5-5": { contextWindow: 200000 } } });
          }
        }, 35);
        demoTimers.set(key, tick);
      });
    },
    agent_control: ({ key, msg }) => {
      const m = msg as { type: string; request?: { subtype?: string } };
      if (m.type === "control_response") demoPending.get(key)?.();
      if (m.type === "control_request" && m.request?.subtype === "interrupt") {
        stopDemoRun(key);
        emit("agent-event", { run_id: key, line: JSON.stringify({ type: "result", subtype: "error_during_execution", is_error: true, result: "interrupted" }) });
      }
      return true;
    },
    agent_close: ({ key } = {}) => {
      stopDemoRun(key);
    },
    agent_status: ({ agent }) => {
      if (agent === "claude") return { installed: true, path: "/Users/demo/.local/bin/claude", version: "2.1.0", loggedIn: demoLoggedIn.get("claude") !== false, plan: "pro", source: "system" };
      if (agent === "codex") return { installed: true, path: "/opt/homebrew/bin/codex", version: "0.9.0", loggedIn: demoLoggedIn.get("codex") !== false, plan: "plus", source: "system" };
      if (agent === "antigravity") return { installed: true, path: "/opt/homebrew/bin/agy", version: "2.0.0", loggedIn: demoLoggedIn.get("antigravity") !== false, plan: "pro", source: "system" };
      if (agent === "byok") {
        const active = byokState.profiles.find((p) => p.id === byokState.activeProfileId) ?? byokState.profiles[0];
        return { installed: true, path: active.baseUrl, version: active.model, loggedIn: !active.requiresKey || active.hasKey, plan: active.name, source: "byok" };
      }
      return { installed: false, error: null };
    },
    agent_installed: () => null,
    agent_login: ({ agent }) => {
      if (typeof agent === "string" && demoLoggedIn.has(agent)) demoLoggedIn.set(agent, true);
      return "Mode pratinjau browser.";
    },
    agent_logout: ({ agent, cfg }) => {
      const id = String(agent ?? "agen");
      if (id === "byok") {
        const targetId = (cfg as { profileId?: string } | undefined)?.profileId ?? byokState.activeProfileId;
        const p = byokState.profiles.find((x) => x.id === targetId);
        if (p && p.requiresKey) p.hasKey = false;
      } else if (demoLoggedIn.has(id)) {
        demoLoggedIn.set(id, false);
      }
      return { ok: true, message: tl("Berhasil keluar dari {name}.", { name: id }) };
    },
    agent_skills_list: () => ({ items: [], projectTrusted: true }),
    agent_skill_save: ({ input }) => ({
      id: `project:${String((input as { kind?: string })?.kind ?? "command")}:${String((input as { name?: string })?.name ?? "custom")}`,
      name: String((input as { name?: string })?.name ?? "custom"),
      kind: ((input as { kind?: "skill" | "command" })?.kind ?? "command"),
      scope: ((input as { scope?: "global" | "project" })?.scope ?? "project"),
      description: String((input as { description?: string })?.description ?? ""),
      body: String((input as { body?: string })?.body ?? ""),
      filePath: "",
      trusted: true,
    }),
    agent_skill_delete: () => true,
    agent_memory_list: () => ({ entries: [], trusted: true }),
    agent_memory_save: ({ input }) => ({
      id: "demo-mem",
      category: ((input as { category?: "architecture" | "convention" | "preference" | "decision" })?.category ?? "decision"),
      title: String((input as { title?: string })?.title ?? ""),
      content: String((input as { content?: string })?.content ?? ""),
      enabled: (input as { enabled?: boolean })?.enabled !== false,
      updatedAt: Date.now(),
    }),
    agent_memory_delete: () => true,
    agent_memory_context: () => "",
    arena_start: ({ agents: list }) => ({
      runId: "demo-arena",
      contenders: ((list as string[]) ?? ["claude", "codex"]).map((a) => ({ agent: a, branch: `alexel/arena-${a}`, worktreePath: `/tmp/arena-${a}` })),
    }),
    arena_cancel: () => true,
    arena_diff: ({ agent }) => ({ agent: String(agent ?? "claude"), branch: `alexel/arena-${String(agent ?? "claude")}`, dirty: [], committed: [], stat: "", patch: "", hasChanges: false }),
    arena_test_gate: () => ({ status: "passed", framework: "vitest", passed: 1, failed: 0, skipped: 0, durationMs: 42, summary: "1 passed (preview)", rawOutput: "" }),
    arena_pick_winner: () => ({ ok: true, conflicts: false, output: "Merged (preview)", cleanedLosers: [] }),
    arena_cleanup: () => true,
    arena_list: () => [],
    gh_status: () => ({ authenticated: false, method: null, ghInstalled: false, user: null, repo: null }),
    gh_login_web: () => ({ authenticated: true, method: "gh", ghInstalled: true, user: { login: "demo", name: "Demo User", avatarUrl: null, htmlUrl: "https://github.com/demo" }, repo: null }),
    gh_login_cancel: () => true,
    gh_login_token: () => ({ authenticated: true, method: "token", ghInstalled: false, user: { login: "demo", name: "Demo User", avatarUrl: null, htmlUrl: "https://github.com/demo" }, repo: null }),
    gh_logout: () => ({ authenticated: false, method: null, ghInstalled: false, user: null, repo: null }),
    gh_repos_list: () => [],
    gh_clone_repo: ({ parentDir }) => ({ path: String(parentDir ?? "/tmp") }),
    gh_pr_list: () => [],
    gh_pr_view: () => ({ number: 1, title: "Demo PR", state: "open", author: "demo", headRefName: "feat", baseRefName: "main", url: "", updatedAt: new Date().toISOString() }),
    gh_pr_diff: () => "",
    gh_pr_create: () => ({ url: "https://github.com/demo/repo/pull/1", number: 1 }),
    gh_pr_comment: () => ({ ok: true, url: "https://github.com/demo/repo/pull/1#issuecomment-1" }),
    gh_issue_list: () => [],
    gh_issue_view: () => ({ number: 1, title: "Demo Issue", state: "open", author: "demo", url: "", labels: [], updatedAt: new Date().toISOString() }),
    sync_export: () => JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), settings: {}, profiles: null, skills: [], commands: [] }),
    sync_import: () => ({ settingsApplied: true, skillsRestored: 0, commandsRestored: 0 }),
    sync_push_gist: () => ({ gistId: "0123456789abcdef", url: "https://gist.github.com/0123456789abcdef" }),
    sync_pull_gist: () => ({ settingsApplied: true, skillsRestored: 0, commandsRestored: 0 }),
    sync_push_git: () => ({ ok: true }),
    sync_pull_git: () => ({ settingsApplied: true, skillsRestored: 0, commandsRestored: 0 }),
    wsl_list_distros: () => [],
    devcontainer_detect: () => ({ found: false, configPath: null, config: null, runningContainerId: null }),
    devcontainer_start: () => ({ containerId: "demo-container", name: "Devcontainer", workspaceFolder: "/workspace" }),
    devcontainer_stop: () => true,
    agent_queue_list: () => ({ paused: false, tasks: [] }),
    agent_queue_enqueue: ({ item }) => ({ id: (item as { id?: string })?.id ?? "q-demo" }),
    agent_queue_update: () => null,
    agent_queue_remove: () => true,
    agent_queue_pause: ({ paused }) => ({ paused: !!paused }),
    agent_queue_clear: () => ({ paused: false, tasks: [] }),
    agent_queue_notify: () => false,
    skill_pack_preview: ({ source }) => ({ source: String(source ?? ""), files: [], warnings: [] }),
    skill_pack_install: () => ({ installed: 0, targetDir: "/tmp/skills", files: [] }),
    mcp_gallery_install: () => [],
    agent_install: () => ({ version: "1.0.0", target: "preview", binary: "demo" }),
    agent_uninstall: () => undefined,
    agent_sessions: () => [
      { id: "demo-1", title: "Rapikan komponen Dashboard", time_ms: Date.now() - 3600e3, messages: 14 },
      { id: "demo-2", title: "Kenapa test fuzzy gagal?", time_ms: Date.now() - 86400e3 * 2, messages: 6 },
    ],
    agent_session_load: () => [
      JSON.stringify({ type: "user", message: { role: "user", content: "Rapikan komponen Dashboard" } }),
      JSON.stringify({ type: "assistant", message: { id: "x", content: [{ type: "text", text: "Sudah kurapikan: tiga bagian dipisah jadi komponen kecil." }] } }),
    ],

    // BYOK
    byok_config: () => byokState,
    byok_save: ({ config }) => {
      if (config && typeof config === "object") {
        byokState = { ...byokState, ...(config as typeof byokState) };
      }
      return byokState;
    },
    byok_set_key: ({ profileId, apiKey }) => {
      byokState = {
        ...byokState,
        profiles: byokState.profiles.map((p) => (p.id === profileId ? { ...p, hasKey: !!apiKey } : p)),
      };
    },
    byok_models: ({ cfg } = {}) => {
      const id = (cfg as { profileId?: string } | null)?.profileId ?? byokState.activeProfileId;
      const p = byokState.profiles.find((x) => x.id === id) ?? byokState.profiles[0];
      return (p.models ?? [p.model]).map((m) => ({ value: m, displayName: m, description: p.name }));
    },
    byok_test: ({ cfg } = {}) => {
      const id = (cfg as { profileId?: string } | null)?.profileId ?? byokState.activeProfileId;
      const p = byokState.profiles.find((x) => x.id === id) ?? byokState.profiles[0];
      return { ok: true, latencyMs: 42, model: p.model };
    },
    byok_compact: () => ({
      ok: true,
      summary: "Ringkasan konteks (pratinjau): struktur proyek dan tugas aktif telah dipadatkan agar hemat token.",
    }),

    // MCP
    mcp_list: () => [...mcpGlobal, ...mcpProject],
    mcp_save_global: ({ servers }) => {
      mcpGlobal = Array.isArray(servers) ? (servers as Record<string, unknown>[]) : [];
      return mcpGlobal;
    },
    mcp_save_project: ({ servers }) => {
      mcpProject = Array.isArray(servers) ? (servers as Record<string, unknown>[]) : [];
      return mcpProject;
    },
    mcp_probe: () => ({
      ok: true,
      tools: [
        {
          name: "read_file",
          description: "Baca isi berkas proyek (mode pratinjau)",
          inputSchema: { type: "object", properties: { path: { type: "string", description: "Path relatif berkas" } }, required: ["path"] },
        },
        {
          name: "list_directory",
          description: "Daftar berkas dalam direktori (mode pratinjau)",
          inputSchema: { type: "object", properties: { path: { type: "string", description: "Path direktori" } } },
        },
      ],
    }),
    mcp_tools: () => ({
      tools: [
        {
          serverId: "filesystem",
          serverName: "Filesystem (Demo)",
          tool: {
            name: "read_file",
            description: "Baca isi berkas proyek (mode pratinjau)",
            inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
          },
        },
      ],
      errors: [],
    }),
    mcp_call_tool: ({ serverId, toolName, args }) => ({
      content: [{ type: "text", text: JSON.stringify({ serverId, toolName, args, status: "ok", mode: "preview" }, null, 2) }],
      isError: false,
    }),

    // Rules
    rules_list: ({ root } = {}) => {
      const rRoot = adoptRoot(root);
      const candidates = [
        { id: "claude-md", rel: "CLAUDE.md" },
        { id: "agents-md", rel: "AGENTS.md" },
        { id: "alexel-rules", rel: ".alexel/rules/project.md" },
      ];
      return candidates.map((c) => ({
        id: c.id,
        rel: c.rel,
        path: toAbs(c.rel, rRoot),
        exists: files.has(c.rel),
        content: files.get(c.rel) ?? "",
      }));
    },
    rules_save: ({ root, relPath, content }) => {
      const rRoot = adoptRoot(root);
      const r = clean(relPath).replace(/^\/+/, "");
      files.set(r, content);
      changed([toAbs(r, rRoot)]);
      return { id: r.replace(/[^\w]+/g, "-"), rel: r, path: toAbs(r, rRoot), exists: true, content };
    },
    rules_context: () => files.get("CLAUDE.md") ?? "",

    // Worktree
    worktree_list: ({ repoDir } = {}) => {
      const rRoot = adoptRoot(repoDir);
      return [{ path: rRoot, head: commits[0].sha, branch: "main", isMain: true }, ...worktrees];
    },
    worktree_create: ({ repoDir, label }) => {
      const rRoot = adoptRoot(repoDir);
      const slug = (label ? String(label).replace(/[^\w-]+/g, "-") : `agent-${Date.now().toString(36)}`).slice(0, 32);
      const branch = `alexel/${slug}`;
      const path = `${rRoot}/.worktrees/${slug}`;
      worktrees.push({ path, head: commits[0].sha, branch, isMain: false });
      return { path, branch, baseBranch: "main", repoRoot: rRoot };
    },
    worktree_diff: () => ({
      dirty: [],
      committed: ["src/index.tsx"],
      stat: " src/index.tsx | 2 +-\n 1 file changed, 1 insertion(+), 1 deletion(-)",
      hasChanges: true,
    }),
    worktree_merge: () => ({ ok: true, conflicts: false, output: "Berhasil digabung ke main (mode pratinjau)." }),
    worktree_remove: ({ worktreePath }) => {
      const i = worktrees.findIndex((w) => w.path === worktreePath);
      if (i >= 0) worktrees.splice(i, 1);
    },

    // Checkpoints
    checkpoint_list: () => [],
    checkpoint_pre: () => null,
    checkpoint_restore: () => ({ restored: [], removed: [], failed: [] }),

    // Docker & .env
    docker_info: () => ({ installed: true, running: true, version: "27.3.1 (preview)" }),
    docker_containers: () => dockerContainers,
    docker_images: () => dockerImages,
    docker_stats: () => ({
      "dk-pg-1": { cpu: "0.4%", mem: "48 MiB" },
      "dk-rd-2": { cpu: "0.1%", mem: "11 MiB" },
    }),
    docker_action: ({ id, action }) => {
      if (action === "remove") {
        dockerContainers = dockerContainers.filter((c) => c.id !== id);
        return;
      }
      dockerContainers = dockerContainers.map((c) => {
        if (c.id !== id) return c;
        if (action === "stop") return { ...c, state: "exited", status: "Exited (0) just now" };
        if (action === "pause") return { ...c, state: "paused", status: "Up 2 hours (Paused)" };
        return { ...c, state: "running", status: "Up just now" };
      });
    },
    docker_rmi: ({ id }) => {
      dockerImages = dockerImages.filter((im) => im.id !== id);
    },
    docker_db_connect: () => dbConns[0],
    env_git_ignored: () => true,

    // HTTP Client
    http_send: ({ req }) => ({
      status: 200,
      statusText: "OK",
      headers: [["content-type", "application/json"]],
      body: JSON.stringify({ ok: true, preview: true, method: req?.method ?? "GET", url: req?.url ?? "" }, null, 2),
      timeMs: 38,
      size: 96,
    }),
    http_cancel: () => undefined,
    http_secrets: () => [...httpSecrets],
    http_secret_set: ({ name, value }) => {
      if (value == null) httpSecrets.delete(name);
      else httpSecrets.add(name);
    },

    // Database
    db_list: () => dbConns,
    db_save: ({ conn }) => {
      const id = conn?.id || `db-${Date.now().toString(36)}`;
      const next = { ...conn, id, name: conn?.name || "Database", kind: conn?.kind || "postgres", connected: true };
      const idx = dbConns.findIndex((c) => c.id === id);
      if (idx >= 0) dbConns[idx] = next;
      else dbConns = [...dbConns, next];
      return next;
    },
    db_remove: ({ id }) => {
      dbConns = dbConns.filter((c) => c.id !== id);
    },
    db_test: () => "Koneksi berhasil (mode pratinjau).",
    db_disconnect: ({ id }) => {
      dbConns = dbConns.map((c) => (c.id === id ? { ...c, connected: false } : c));
    },
    db_schema: () => [
      {
        name: "public",
        tables: [
          {
            name: "users",
            columns: [
              { name: "id", type: "bigint", pk: true, nullable: false },
              { name: "name", type: "text", pk: false, nullable: false },
              { name: "email", type: "text", pk: false, nullable: false },
            ],
          },
          {
            name: "projects",
            columns: [
              { name: "id", type: "bigint", pk: true, nullable: false },
              { name: "title", type: "text", pk: false, nullable: false },
              { name: "owner_id", type: "bigint", pk: false, nullable: true, fk: "users.id" },
            ],
          },
        ],
      },
    ],
    db_schema_text: () => "users(id, name, email)\nprojects(id, title, owner_id)",
    db_query: () => ({
      columns: ["id", "name", "email"],
      rows: [
        [1, "Alexel", "alexel@example.com"],
        [2, "Nozi", "nozi@example.com"],
      ],
      ms: 12,
      affected: 2,
      truncated: false,
    }),
    db_cancel: () => undefined,
    db_browse: () => ({
      columns: ["id", "name", "email"],
      rows: [
        [1, "Alexel", "alexel@example.com"],
        [2, "Nozi", "nozi@example.com"],
      ],
      ms: 8,
      affected: 2,
      total: 2,
      truncated: false,
    }),
    db_edit: () => ({ affected: 1 }),
    db_export: () => ({ rows: 2 }),
    db_history: () => [{ text: "SELECT * FROM users LIMIT 20;", at: now() - 120_000, ms: 12, rows: 2, ok: true }],
    db_detect: () => [{ key: "env:DATABASE_URL", name: "alexel_demo (.env)", kind: "postgres", url: "postgres://demo@localhost:5432/alexel_demo", source: ".env", hasPassword: true }],
    db_add_detected: () => dbConns[0],

    // Remote SSH (+ Port Forwarding)
    remote_hosts: () => sshHosts,
    remote_save_host: ({ target, remove }) => {
      if (remove) sshHosts = sshHosts.filter((h) => h.target !== target);
      else if (!sshHosts.some((h) => h.target === target)) sshHosts = [...sshHosts, { target, source: "saved" }];
    },
    remote_connect: () => ({ home: "/home/deploy", system: "Linux x86_64 (preview)" }),
    remote_list: () => [
      { name: "app", dir: true },
      { name: "nginx.conf", dir: false },
      { name: ".env", dir: false },
    ],
    remote_open: ({ path }) => {
      const r = `remote/${clean(path).split("/").pop() || "remote.txt"}`;
      if (!files.has(r)) files.set(r, `# Remote preview: ${path}\n`);
      return toAbs(r);
    },
    remote_push: () => null,
    remote_from_mirror: () => null,
    remote_op: () => undefined,
    remote_terminal_cmd: ({ target, dir }) => `ssh ${target}${dir ? ` -t 'cd ${dir}; exec $SHELL'` : ""}`,
    remote_disconnect: ({ target }) => {
      sshForwards = sshForwards.filter((f) => f.hostId !== target && f.target !== target);
    },
    remote_forward_list: ({ hostId, target } = {}) => {
      const key = hostId ?? target;
      return key ? sshForwards.filter((f) => f.hostId === key || f.target === key) : sshForwards;
    },
    remote_forward_add: ({ hostId, target, localPort, remoteHost = "127.0.0.1", remotePort }) => {
      const key = String(hostId ?? target ?? "staging-web");
      const entry = { id: `fwd-${Date.now().toString(36)}`, hostId: key, target: key, localPort: Number(localPort), remoteHost, remotePort: Number(remotePort), status: "active" as const };
      sshForwards = [...sshForwards, entry];
      return entry;
    },
    remote_forward_remove: ({ id }) => {
      const before = sshForwards.length;
      sshForwards = sshForwards.filter((f) => f.id !== id);
      const removed = sshForwards.length < before;
      return { ok: removed, removed };
    },
    remote_search: () => ({ matches: [], files_searched: 0, truncated: false }),
    remote_git_status: () => ({ is_repo: false, root: "", branch: "", upstream: null, ahead: 0, behind: 0, files: [] }),
    remote_git_diff: () => "",
    remote_git_branches: () => ({ current: "", local: [] }),

    // Browser (@browser)
    browser_create: ({ url }) => {
      const id = browserSeq++;
      browsers.set(id, { url: url || "http://localhost:1420", title: "Alexel Preview", inspectMode: false });
      return id;
    },
    browser_bounds: () => undefined,
    browser_navigate: ({ id, url }) => {
      const b = browsers.get(id);
      if (b) b.url = url;
      return url;
    },
    browser_control: () => undefined,
    browser_emulate: () => undefined,
    browser_screenshot: () => DEMO_PNG,
    browser_destroy: ({ id }) => {
      browsers.delete(id);
    },
    browser_clear_data: () => undefined,
    browser_telemetry: ({ id }) => {
      const b = browsers.get(Number(id)) ?? [...browsers.values()][0];
      return {
        url: b?.url ?? "http://localhost:1420",
        title: b?.title ?? "Alexel Studio Preview",
        console: [],
        network: [],
        inspected: null,
      };
    },
    browser_capture: () => ({ dataUrl: DEMO_PNG, width: 640, height: 360 }),
    browser_inspect_mode: ({ id, enabled }) => {
      const b = browsers.get(Number(id));
      if (b) b.inspectMode = !!enabled;
      return { ok: true };
    },
    browser_clear_telemetry: () => undefined,

    // Sistem & misc
    discover_projects: () => [
      { path: ROOT, name: "alexel-demo", kind: "React / Vite", mtimeMs: Date.now() - 1800e3, git: true },
      { path: "/Users/demo/Projects/toko-online", name: "toko-online", kind: "Laravel", mtimeMs: Date.now() - 3600e3, git: true },
      { path: "/Users/demo/Projects/portofolio", name: "portofolio", kind: "Node", mtimeMs: Date.now() - 86400e3, git: true },
    ],
    system_footprint: () => ({ core_mb: 41.2 + Math.random() * 2, cpu_percent: Math.round(Math.random() * 30) / 10, uptime_s: 120 }),
    power_status: () => ({ on_battery: false, percent: 86, charging: true, low_power_mode: false }),
    list_ports: () => [
      { pid: 4123, process: "node", port: 1420, address: "127.0.0.1", command: "node node_modules/.bin/vite" },
      { pid: 5170, process: "php", port: 8000, address: "127.0.0.1", command: "php artisan serve" },
    ],
    kill_process: () => undefined,
    app_info: () => ({ version: "5.1.0", electron: "preview", chrome: "browser", node: "preview", platform: "darwin", arch: "arm64", home: "/Users/demo" }),
    app_repo: () => "Nozella-Alexiee/alexel-studio",
    security_status: ({ root }) => {
      let settings: { trustedFolders?: string[]; trustedExts?: string[] } = {};
      try {
        settings = JSON.parse(localStorage.getItem("alexel-demo:settings") || "{}");
      } catch {
        /* abaikan */
      }
      const trustedFolders = Array.isArray(settings.trustedFolders) ? settings.trustedFolders : [ROOT];
      const trustedExts = Array.isArray(settings.trustedExts) ? settings.trustedExts : [];
      const cur = typeof root === "string" ? root : activeRoot;
      return {
        trustedFolders,
        trustedExts,
        currentRoot: cur,
        currentRootTrusted: !!cur && trustedFolders.some((f) => cur === f || cur.startsWith(f + "/")),
        installedCodeExts: [],
        mcp: {
          global: mcpGlobal,
          project: mcpProject,
          projectTrusted: !!cur && trustedFolders.some((f) => cur === f || cur.startsWith(f + "/")),
          projectHasFile: mcpProject.length > 0,
        },
        updater: { sha512: true, ed25519Configured: false, pubKeyFingerprint: null },
        keychain: { persistent: true, count: httpSecrets.size + 1 },
        auditLog: securityAudit.map((e) => (e.id === "demo-audit-1" ? { ...e, detail: tl("Mode pratinjau") } : e)),
      };
    },
    exthost_update_capabilities: () => ({ ok: true }),
    security_audit_record: ({ category = "trust", action = "event", target = "-", decision = "info", detail }) => {
      const entry = {
        id: `demo-${Date.now().toString(36)}`,
        ts: Date.now(),
        category: String(category),
        action: String(action),
        target: String(target),
        decision: String(decision),
        ...(detail ? { detail: String(detail) } : {}),
      };
      securityAudit = [entry, ...securityAudit].slice(0, 200);
      return entry;
    },
    security_audit_clear: () => {
      securityAudit = [];
    },
    app_check_update: () => ({ repo: "Nozella-Alexiee/alexel-studio", current: "5.1.0", latest: "5.1.0", url: null, newer: false }),
    update_check: () => ({ version: null, kind: null, manualReason: null, url: null }),
    settings_path: () => toAbs("settings.json"),
    path_is_dir: ({ path }) => {
      adoptRoot(path);
      const r = toRel(path);
      return r === "" || allDirs().has(r);
    },
    path_kinds: ({ paths = [] }) =>
      (paths as string[]).map((p) => {
        const r = toRel(p);
        if (files.has(r)) return "file";
        if (r === "" || allDirs().has(r)) return "dir";
        return null;
      }),
    window_new: () => undefined,
    window_action: () => undefined,
    lsp_status: () => [],
    dap_status: ({ kind }) => ({ kind, available: false, installable: false, detail: "Mode pratinjau browser" }),
    jupyter_specs: () => ({ default: "python3", specs: [{ name: "python3", display: "Python 3 (preview)", language: "python" }] }),
    path_exists: ({ path }) => {
      adoptRoot(path);
      const r = toRel(path);
      return r === "" || files.has(r) || allDirs().has(r);
    },
    edit_action: () => undefined,
    clipboard_write_image: () => undefined,
    ext_list: () => [],
    ext_registries_list: () => extRegistries,
    ext_registries_save: ({ registries = [] } = {}) => {
      if (Array.isArray(registries)) extRegistries = registries;
      return extRegistries;
    },
    ext_inspect_vsix: ({ source } = {}) => ({
      id: "demo.vsix-preview",
      namespace: "demo",
      name: "vsix-preview",
      displayName: "Demo VSIX Preview",
      version: "1.0.0",
      publisher: "demo",
      description: "Pratinjau paket .vsix pada mode browser.",
      sha256Computed: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      checksumStatus: "unavailable",
      compat: { level: "full", data: ["tema"], code: false, needs: [], alt: null, server: null },
      extensionDependencies: [],
      extensionPack: [],
      hasCode: false,
      sourceKind: source?.kind === "url" ? "vsix-url" : "vsix-file",
      sourceUrl: source?.url,
      sizeBytes: 12800,
    }),
    ext_install_vsix: () => {
      throw new Error("Pemasangan .vsix membutuhkan aplikasi desktop Alexel Studio.");
    },
    ext_resolve_graph: () => ({ missing: [], installed: [], skippedBuiltins: [], cycles: [] }),
    ext_updates: () => [],
    ext_search: ({ query = "", category = null, offset = 0, size = 20 } = {}) => {
      const q = String(query ?? "").trim().toLowerCase();
      const cat = category ? String(category).toLowerCase() : null;
      const filtered = DEMO_EXTENSIONS.filter((e) => {
        if (cat && !e.categories.some((c) => c.toLowerCase() === cat)) return false;
        if (!q) return true;
        return `${e.displayName} ${e.description} ${e.namespace} ${e.name}`.toLowerCase().includes(q);
      });
      const start = Math.max(0, Number(offset) || 0);
      const count = Math.max(1, Number(size) || 20);
      const items = filtered
        .slice(start, start + count)
        .map(({ categories: _c, ...rest }) => ({ ...rest, registryId: "openvsx-public", registryName: "Open VSX" }));
      return { items, total: filtered.length, offset: start };
    },
    ext_lookup: ({ ids = [] } = {}) => {
      const wanted = new Set((ids as string[]).map((x) => x.toLowerCase()));
      return DEMO_EXTENSIONS.filter((e) => wanted.has(e.id.toLowerCase())).map(({ categories: _c, ...rest }) => rest);
    },
    ide_status: () => ({ running: false }),
    store_load: ({ key }) => {
      try {
        return localStorage.getItem(`alexel-demo:${key}`);
      } catch {
        return null;
      }
    },
    store_save: ({ key, json }) => {
      try {
        localStorage.setItem(`alexel-demo:${key}`, json);
      } catch {
        /* abaikan saat storage penuh / diblokir */
      }
      if (key === "settings") {
        try {
          files.set("settings.json", JSON.stringify(JSON.parse(json), null, 2) + "\n");
        } catch {
          files.set("settings.json", String(json));
        }
      }
    },
    watch_project: () => undefined,
    unwatch_project: () => undefined,
    preview_set_root: () => undefined,
    preview_set_override: () => undefined,
  };
  return handlers;
}
