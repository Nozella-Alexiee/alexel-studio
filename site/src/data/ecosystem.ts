export type EcoCategory = "agent" | "mcp" | "ext" | "design";

export interface EcosystemItem {
  readonly id: string;
  readonly category: EcoCategory;
  readonly name: string;
  readonly badge: string;
  readonly descEn: string;
  readonly descId: string;
  readonly detailsEn: string;
  readonly detailsId: string;
  readonly uri: string;
  readonly cliHint?: string;
}

export const ECOSYSTEM_ITEMS: readonly EcosystemItem[] = [
  {
    id: "antigravity",
    category: "agent",
    name: "Antigravity (agy)",
    badge: "Native CLI Driver",
    descEn: "Grouped effort-aware model catalogs with automatic CLI conflict guards and live MCP context.",
    descId: "Katalog model terkelompok berdasarkan effort dengan pelindung konflik flag CLI dan konteks MCP langsung.",
    detailsEn:
      "First-class Antigravity integration built for native multi-agent workflows. Groups effort-suffixed models under their base family, hides unsupported effort controls automatically, and normalizes arguments to prevent CLI flag collisions.",
    detailsId:
      "Integrasi native Antigravity yang dibangun untuk alur kerja multi-agen. Mengelompokkan model berakhiran effort di bawah keluarga utamanya, menyembunyikan kontrol effort yang tidak didukung, dan menormalkan argumen CLI.",
    uri: "alexel://agent/agy",
    cliHint: "agy models",
  },
  {
    id: "claude-code",
    category: "agent",
    name: "Claude Code",
    badge: "Native CLI Driver",
    descEn: "Auto-warmed model catalog, tool permissions, Worktree Test-Gate, and live MCP context.",
    descId: "Katalog model otomatis, izin tool terukur, Worktree Test-Gate, dan jembatan konteks MCP.",
    detailsEn:
      "Detects local Claude Code installation automatically, caches discovered models per conversation, exposes live LSP diagnostics & @browser logs via built-in MCP, and runs edits inside isolated git worktrees.",
    detailsId:
      "Mendeteksi instalasi Claude Code lokal secara otomatis, menyimpan cache model per percakapan, membagikan diagnostik LSP & log @browser melalui MCP bawaan, serta mengisolasi edit di git worktree.",
    uri: "alexel://agent/claude-code",
    cliHint: "claude auth login",
  },
  {
    id: "codex",
    category: "agent",
    name: "OpenAI Codex",
    badge: "Native CLI Driver",
    descEn: "Paginated live model discovery without ghost threads and model-aware effort validation.",
    descId: "Penemuan model paginasi langsung tanpa ghost thread dan validasi effort sesuai model.",
    detailsEn:
      "Queries Codex model lists cleanly without spawning empty remote threads, reconciles model-specific reasoning effort flags automatically, and presents unified side-by-side diffs.",
    detailsId:
      "Mengambil daftar model Codex secara bersih tanpa membuat thread kosong, menyelaraskan flag effort sesuai kapabilitas model, dan menampilkan diff berdampingan.",
    uri: "alexel://agent/codex",
    cliHint: "codex login",
  },
  {
    id: "acp",
    category: "agent",
    name: "Agent Client Protocol (ACP)",
    badge: "Open Protocol",
    descEn: "Bring any ACP-compatible terminal or local coding agent into Alexel Studio.",
    descId: "Hubungkan agen coding terminal atau lokal apa pun yang mendukung standar ACP.",
    detailsEn:
      "Forwards configured project and global MCP servers to any ACP-compliant agent with clean workspace trust boundaries and unified diff approval.",
    detailsId:
      "Meneruskan server MCP proyek dan global ke agen ACP mana pun dengan batas Workspace Trust dan persetujuan diff terpadu.",
    uri: "alexel://agent/acp",
  },
  {
    id: "byok-ollama",
    category: "agent",
    name: "BYOK & Local Ollama",
    badge: "100% Offline Capable",
    descEn: "Connect Ollama, LM Studio, OpenRouter, Anthropic, OpenAI, or Google APIs with Keychain keys.",
    descId: "Hubungkan Ollama, LM Studio, OpenRouter, Anthropic, OpenAI, atau API Google dengan enkripsi Keychain.",
    detailsEn:
      "Includes FIM ghost-text Tab autocomplete via local Ollama, Anthropic prompt caching, /compact context pruning, built-in GetDiagnostics & TodoWrite tools, and OS safeStorage encryption.",
    detailsId:
      "Mencakup autocomplete ghost-text FIM via Ollama lokal, prompt caching Anthropic, perintah /compact, tool GetDiagnostics & TodoWrite, serta enkripsi OS safeStorage.",
    uri: "alexel://agent/byok",
    cliHint: "ollama pull qwen2.5-coder:7b",
  },
  {
    id: "builtin-mcp",
    category: "mcp",
    name: "Built-in Alexel IDE MCP",
    badge: "JSON-RPC 2.0 · Loopback",
    descEn: "Exposes live LSP diagnostics, AST call graphs, Browser logs, and test output to agents.",
    descId: "Membagikan diagnostik LSP langsung, graf panggilan AST, log Browser, dan hasil tes ke agen.",
    detailsEn:
      "Runs both in-process and over authenticated loopback HTTP JSON-RPC 2.0 so external CLI agents gain live editor awareness without leaving your machine.",
    detailsId:
      "Berjalan in-process maupun via loopback HTTP JSON-RPC 2.0 terautentikasi agar agen CLI eksternal memahami konteks editor secara lokal.",
    uri: "alexel://mcp/builtin",
  },
  {
    id: "live-mcp",
    category: "mcp",
    name: "Live MCP Registry & Playground",
    badge: "Streamable HTTP · OAuth 2.1",
    descEn: "Discover, authenticate, probe, and invoke stdio or Streamable HTTP MCP tools visually.",
    descId: "Temukan, autentikasi, uji, dan jalankan tool MCP stdio maupun Streamable HTTP secara visual.",
    detailsEn:
      "Manage global and project .alexel/mcp.json servers, browse MCP Resources & Prompts, authenticate via OAuth 2.1, and test tool schemas in the interactive Playground.",
    detailsId:
      "Kelola server .alexel/mcp.json global maupun proyek, jelajahi Resources & Prompts MCP, autentikasi OAuth 2.1, dan uji skema tool di Playground interaktif.",
    uri: "alexel://mcp/registry",
  },
  {
    id: "openvsx",
    category: "ext",
    name: "Open VSX Multi-Registry",
    badge: "Capability-Sandboxed",
    descEn: "Install themes, icon packs, grammars, and VS Code-compatible extensions safely.",
    descId: "Pasang tema, paket ikon, tata bahasa, dan ekstensi kompatibel VS Code secara aman.",
    detailsEn:
      "Extensions run inside a hardened Node capability sandbox guarding fs, child_process, and network modules with per-extension OS Keychain secret isolation.",
    detailsId:
      "Ekstensi dijalankan di dalam sandbox kapabilitas Node yang membatasi modul fs, child_process, dan jaringan dengan isolasi rahasia OS Keychain per ekstensi.",
    uri: "alexel://ext/openvsx",
  },
  {
    id: "vsix-offline",
    category: "ext",
    name: "Direct .vsix Offline Installer",
    badge: "Air-Gapped Ready",
    descEn: "Install signed or self-built .vsix packages with atomic swaps and zero cloud registry calls.",
    descId: "Pasang paket .vsix lokal dengan penggantian atomik tanpa ketergantungan registry cloud.",
    detailsEn:
      "Supports drag-and-drop or command palette .vsix installation with per-extension trust policies and instant rollback safety.",
    detailsId:
      "Mendukung instalasi .vsix secara langsung dengan kebijakan kepercayaan per ekstensi dan keamanan rollback instan.",
    uri: "alexel://ext/install-vsix",
  },
  {
    id: "designs-dark",
    category: "design",
    name: "Dark Adaptive Shells",
    badge: "Studio · Antartika · Aurora · Control · Tuxedo",
    descEn: "Five distinct WCAG AA dark layouts ranging from ultra-minimal monochrome to telemetry control.",
    descId: "Lima tata letak gelap WCAG AA mulai dari monokrom minimalis hingga ruang kontrol padat.",
    detailsEn:
      "Every design adapts shell chrome, syntax tokens, and focus rings for WCAG AA contrast across EN & ID locales without external theme bloat.",
    detailsId:
      "Setiap desain menyesuaikan elemen jendela, token sintaks, dan cincin fokus agar memenuhi kontras WCAG AA di bahasa EN & ID.",
    uri: "alexel://settings/designs",
  },
  {
    id: "designs-light",
    category: "design",
    name: "Daylight Editorial Shells",
    badge: "Zen Paper · Studio Light · Kawanan",
    descEn: "High-legibility paper and studio light surfaces crafted for bright work environments.",
    descId: "Permukaan kertas dan studio terang berlegibilitas tinggi untuk lingkungan kerja terang.",
    detailsEn:
      "Calibrated luminance curves prevent harsh glare while preserving full CodeMirror 6 semantic token contrast and crisp hairline dividers.",
    detailsId:
      "Kurva luminansi terkalibrasi mencegah silau sekaligus mempertahankan kontras token semantik CodeMirror 6 dan garis tipis presisi.",
    uri: "alexel://settings/designs",
  },
];

export interface DesignEntry {
  readonly id: string;
  readonly label: string;
  readonly swatch: string;
  readonly src: string;
  readonly captionEn: string;
  readonly captionId: string;
}

export const DESIGN_THEMES: readonly DesignEntry[] = [
  {
    id: "studio",
    label: "Studio Dark",
    swatch: "studio",
    src: "/img/v5/v5-editor.webp",
    captionEn: "Studio Dark — Fresh v5.5.1 default shell with CodeMirror 6 and real terminal",
    captionId: "Studio Dark — Shell default terbaru v5.5.1 dengan CodeMirror 6 dan terminal nyata",
  },
  {
    id: "antartika",
    label: "Antartika",
    swatch: "antartika",
    src: "/img/v5/v5-antartika.webp",
    captionEn: "Antartika — Fresh v5.5.1 cool arctic contrast palette",
    captionId: "Antartika — Palet kontras arktik terbaru v5.5.1",
  },
  {
    id: "aurora",
    label: "Aurora Glass",
    swatch: "aurora",
    src: "/img/v5/v5-aurora.webp",
    captionEn: "Aurora Glass — Fresh v5.5.1 atmospheric macOS-style glass shell",
    captionId: "Aurora Glass — Shell kaca atmosferik terbaru v5.5.1",
  },
  {
    id: "zen",
    label: "Zen Paper",
    swatch: "zen",
    src: "/img/v5/v5-zen.webp",
    captionEn: "Zen Paper — Fresh v5.5.1 warm daylight reading & coding shell",
    captionId: "Zen Paper — Shell kertas hangat siang hari terbaru v5.5.1",
  },
  {
    id: "control",
    label: "Control Room",
    swatch: "control",
    src: "/img/designs/control.webp",
    captionEn: "Control Room — High-density cockpit layout for multi-panel workflows",
    captionId: "Control Room — Tata letak kokpit padat untuk alur kerja multi-panel",
  },
  {
    id: "tuxedo",
    label: "Tuxedo",
    swatch: "tuxedo",
    src: "/img/designs/tuxedo.webp",
    captionEn: "Tuxedo — High-contrast monochrome coding shell",
    captionId: "Tuxedo — Tata letak koding monokrom berkontras tinggi",
  },
  {
    id: "studio-light",
    label: "Studio Light",
    swatch: "studio-light",
    src: "/img/designs/studio-light.webp",
    captionEn: "Studio Light — Clean high-contrast daylight counterpart to Studio Dark",
    captionId: "Studio Light — Pasangan mode terang berketajaman tinggi dari Studio Dark",
  },
  {
    id: "kawanan",
    label: "Kawanan",
    swatch: "kawanan",
    src: "/img/designs/kawanan.webp",
    captionEn: "Kawanan — Balanced warm-neutral studio layout",
    captionId: "Kawanan — Tata letak studio netral-hangat yang seimbang",
  },
];

export interface KeycapSlide {
  readonly id: string;
  readonly keycap: string;
  readonly shortcutMatch: string;
  readonly labelEn: string;
  readonly labelId: string;
  readonly descEn: string;
  readonly descId: string;
  readonly src: string;
  readonly alt: string;
}

export const KEYCAP_SLIDES: readonly KeycapSlide[] = [
  {
    id: "editor",
    keycap: "⌥F12",
    shortcutMatch: "F12",
    labelEn: "Beyond-Monaco CM6",
    labelId: "Beyond-Monaco CM6",
    descEn: "AST sticky scroll, virtual-scroll minimap, multi-location Peek Definition, and atomic linked tags.",
    descId: "AST sticky scroll, minimap virtual-scroll, Peek Definition multi-lokasi, dan linked tags atomik.",
    src: "/img/v5/v5-editor.webp",
    alt: "Alexel Studio v5.5.1 code editor workspace",
  },
  {
    id: "ai",
    keycap: "⌘K",
    shortcutMatch: "k",
    labelEn: "Antigravity & AI",
    labelId: "Antigravity & AI",
    descEn: "Unified panel for Antigravity, Claude Code, Codex, ACP, and local Ollama with inline diff review.",
    descId: "Panel terpadu untuk Antigravity, Claude Code, Codex, ACP, dan Ollama lokal dengan diff review.",
    src: "/img/v5/v5-ai.webp",
    alt: "Alexel Studio v5.5.1 unified AI agent panel",
  },
  {
    id: "db",
    keycap: "⌘↵",
    shortcutMatch: "Enter",
    labelEn: "HTTP & Database",
    labelId: "HTTP & Database",
    descEn: "Native .http client with Keychain secrets plus PostgreSQL, MySQL, SQLite, Redis, and MongoDB.",
    descId: "Klien .http native dengan rahasia Keychain plus PostgreSQL, MySQL, SQLite, Redis, dan MongoDB.",
    src: "/img/v5/v5-http.webp",
    alt: "Alexel Studio v5.5.1 built-in HTTP client",
  },
  {
    id: "debug",
    keycap: "⌘T",
    shortcutMatch: "t",
    labelEn: "DAP Debugger",
    labelId: "Debugger DAP",
    descEn: "Multi-language breakpoints, Smart Run presets, watch expressions, and AST workspace symbols.",
    descId: "Breakpoint multi-bahasa, preset Smart Run, watch, dan pencarian simbol AST.",
    src: "/img/v5/v5-debug.webp",
    alt: "Alexel Studio v5.5.1 run and debug panel",
  },
  {
    id: "ext",
    keycap: "⌘,",
    shortcutMatch: ",",
    labelEn: "Open VSX & MCP",
    labelId: "Open VSX & MCP",
    descEn: "Sandboxed Open VSX / offline .vsix extensions alongside live MCP Registry and Tool Playground.",
    descId: "Ekstensi Open VSX / .vsix ter-sandbox bersama live MCP Registry dan Tool Playground.",
    src: "/img/v5/v5-mcp.webp",
    alt: "Alexel Studio v5.5.1 MCP servers and ecosystem hub",
  },
];
