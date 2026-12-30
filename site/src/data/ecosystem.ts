export type EcoCategory = "ext" | "mcp" | "bridge" | "design";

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
    id: "openvsx",
    category: "ext",
    name: "Open VSX Multi-Registry",
    badge: "Capability-Sandboxed",
    descEn: "Install official themes, icon packs, grammars, and VS Code-compatible extensions with zero telemetry.",
    descId: "Pasang tema, paket ikon, grammar, dan ekstensi kompatibel VS Code resmi tanpa telemetri.",
    detailsEn:
      "Runs inside a hardened Node capability sandbox guarding fs, child_process, and network modules with per-extension OS Keychain secret isolation.",
    detailsId:
      "Berjalan di dalam sandbox kapabilitas Node yang membatasi modul fs, child_process, dan jaringan dengan isolasi rahasia OS Keychain per ekstensi.",
    uri: "Ecosystem Hub → Extensions",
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
    uri: "Command Palette → Install .vsix",
  },
  {
    id: "vscode-api-host",
    category: "ext",
    name: "VS Code Compat API Surface",
    badge: "v5.7.0 Hardened",
    descEn: "Native vscode.diff, window.terminals, and un-hidden ExtContainerTabs inside the Extension Host.",
    descId: "Dukungan native vscode.diff, window.terminals, dan ExtContainerTabs terbuka di Extension Host.",
    detailsEn:
      "v5.7.0 runs on Electron 45.8.2 with hardened Extension Host sandboxing and webview theming so official Open VSX / .vsix extensions (such as Claude Code, Codex, and Cline) activate and render cleanly inside sidebar container tabs, diffs, and terminals.",
    detailsId:
      "v5.7.0 berjalan di atas Electron 45.8.2 dengan sandbox Extension Host dan tema webview yang diperkeras agar ekstensi Open VSX / .vsix resmi (seperti Claude Code, Codex, dan Cline) aktif dan tampil rapi di sidebar, diff, dan terminal.",
    uri: "Ecosystem Hub → Extensions (ExtHost)",
  },
  {
    id: "builtin-mcp",
    category: "mcp",
    name: "Built-in Alexel IDE MCP",
    badge: "JSON-RPC 2.0 · Loopback",
    descEn: "Decoupled loopback server exposing live LSP diagnostics, AST call graphs, and Browser logs.",
    descId: "Server loopback terpisah yang membagikan diagnostik LSP, graf panggilan AST, dan log Browser.",
    detailsEn:
      "Runs strictly on 127.0.0.1 over authenticated JSON-RPC 2.0 so external editors, scripts, or CLI tools can query workspace state without bundling an LLM runtime.",
    detailsId:
      "Berjalan khusus di 127.0.0.1 melalui JSON-RPC 2.0 terautentikasi sehingga perkakas CLI atau skrip eksternal dapat membaca konteks proyek tanpa bundling runtime LLM.",
    uri: "Ecosystem Hub → MCP Servers",
  },
  {
    id: "live-mcp",
    category: "mcp",
    name: "Live MCP Registry & Playground",
    badge: "Streamable HTTP · OAuth 2.1",
    descEn: "Manage .alexel/mcp.json servers, browse Resources & Prompts, and test JSON-RPC schemas visually.",
    descId: "Kelola server .alexel/mcp.json, jelajahi Resources & Prompts, dan uji skema JSON-RPC secara visual.",
    detailsEn:
      "Supports stdio and Streamable HTTP transports, OAuth 2.1 token storage in OS Keychain, and interactive argument forms inside the built-in Playground.",
    detailsId:
      "Mendukung transport stdio dan Streamable HTTP, penyimpanan token OAuth 2.1 di OS Keychain, serta formulir argumen interaktif di Playground bawaan.",
    uri: "Ecosystem Hub → MCP Servers (Registry)",
  },
  {
    id: "claude-ide-bridge",
    category: "bridge",
    name: "~/.claude/ide WebSocket Bridge",
    badge: "Optional Loopback Bridge",
    descEn: "Exposes active editor selection, open tabs, and diagnostics to external CLI sessions via standard lockfiles.",
    descId: "Menghubungkan seleksi aktif, tab terbuka, dan diagnostik ke sesi CLI eksternal via lockfile standar.",
    detailsEn:
      "Writes an authenticated loopback lockfile under ~/.claude/ide with zero bundled models or background cloud traffic. Active only when enabled in Workspace Trust.",
    detailsId:
      "Membuat lockfile loopback terautentikasi di ~/.claude/ide tanpa model bawaan atau trafik cloud. Hanya aktif jika diizinkan di Workspace Trust.",
    uri: "Settings → Security (~/.claude/ide)",
    cliHint: "ls ~/.claude/ide",
  },
  {
    id: "remote-v4",
    category: "bridge",
    name: "Remote Server v4 & Live Share",
    badge: "SSH · WSL 2 · Docker",
    descEn: "Multiplexed daemon over SSH, WSL 2, or Docker containers plus encrypted WebRTC CRDT pair programming.",
    descId: "Daemon multiplexed via SSH, WSL 2, atau Docker ditambah pair programming WebRTC CRDT terenkripsi.",
    detailsEn:
      "Filesystem, PTY, LSP, Git, and port forwarding share one authenticated tunnel, while Live Share streams cursors and terminals peer-to-peer.",
    detailsId:
      "Sistem berkas, PTY, LSP, Git, dan port forwarding berbagi satu tunnel terautentikasi, sementara Live Share mengalirkan kursor dan terminal secara P2P.",
    uri: "Command Palette → Remote SSH",
    cliHint: "Command Palette → Remote SSH: Connect / Devcontainer",
  },
  {
    id: "designs-dark",
    category: "design",
    name: "Dark Adaptive Shells",
    badge: "Studio · Antartika · Aurora · Control · Tuxedo",
    descEn: "Five distinct WCAG AA dark layouts ranging from ultra-minimal monochrome to high-density cockpit.",
    descId: "Lima tata letak gelap WCAG AA mulai dari monokrom minimalis hingga ruang kontrol padat.",
    detailsEn:
      "Every design adapts shell chrome, syntax tokens, and focus rings for WCAG AA contrast across EN & ID locales without external theme bloat.",
    detailsId:
      "Setiap desain menyesuaikan elemen jendela, token sintaks, dan cincin fokus agar memenuhi kontras WCAG AA di bahasa EN & ID.",
    uri: "Settings → Designs",
  },
  {
    id: "designs-light",
    category: "design",
    name: "Daylight Editorial Shells",
    badge: "Zen Paper · Studio Light · Kawanan",
    descEn: "High-legibility paper and studio light surfaces crafted for bright work environments.",
    descId: "Permukaan kertas dan studio terang berlegibilitas tinggi untuk lingkungan kerja terang.",
    detailsEn:
      "Calibrated luminance curves prevent harsh glare while preserving full Monaco Editor TextMate token contrast and crisp hairline dividers.",
    detailsId:
      "Kurva luminansi terkalibrasi mencegah silau sekaligus mempertahankan kontras token TextMate Monaco Editor dan garis tipis presisi.",
    uri: "Settings → Designs",
  },
];

export interface DesignEntry {
  readonly id: string;
  readonly label: string;
  readonly src: string;
  readonly captionEn: string;
  readonly captionId: string;
}

export const DESIGN_THEMES: readonly DesignEntry[] = [
  {
    id: "studio",
    label: "Studio Dark",
    src: "/img/v5/v5-editor.webp",
    captionEn: "Studio Dark — Default v5.7.0 Dark Modern shell with Monaco Editor 0.58.0 and real terminal",
    captionId: "Studio Dark — Shell default Dark Modern v5.7.0 dengan Monaco Editor 0.58.0 dan terminal nyata",
  },
  {
    id: "antartika",
    label: "Antartika",
    src: "/img/v5/v5-antartika.webp",
    captionEn: "Antartika — Cool arctic high-contrast dark shell",
    captionId: "Antartika — Shell gelap arktik berkontras tinggi",
  },
  {
    id: "aurora",
    label: "Aurora Glass",
    src: "/img/v5/v5-aurora.webp",
    captionEn: "Aurora Glass — Atmospheric macOS-style dark shell",
    captionId: "Aurora Glass — Shell gelap atmosferik bergaya macOS",
  },
  {
    id: "zen",
    label: "Zen Paper",
    src: "/img/v5/v5-zen.webp",
    captionEn: "Zen Paper — Warm daylight reading and coding shell",
    captionId: "Zen Paper — Shell kertas hangat untuk siang hari",
  },
  {
    id: "control",
    label: "Control Room",
    src: "/img/designs/control.webp",
    captionEn: "Control Room — High-density cockpit layout",
    captionId: "Control Room — Tata letak kokpit berkepadatan tinggi",
  },
  {
    id: "tuxedo",
    label: "Tuxedo",
    src: "/img/designs/tuxedo.webp",
    captionEn: "Tuxedo — Stark monochrome high-contrast shell",
    captionId: "Tuxedo — Shell monokrom berkontras tinggi",
  },
  {
    id: "studio-light",
    label: "Studio Light",
    src: "/img/designs/studio-light.webp",
    captionEn: "Studio Light — Crisp daylight counterpart to Studio Dark",
    captionId: "Studio Light — Pasangan terang berketajaman tinggi dari Studio Dark",
  },
  {
    id: "kawanan",
    label: "Kawanan",
    src: "/img/designs/kawanan.webp",
    captionEn: "Kawanan — Balanced warm-neutral studio shell",
    captionId: "Kawanan — Tata letak studio netral-hangat yang seimbang",
  },
];

export interface KeycapSlide {
  readonly id: string;
  readonly keycap: string;
  readonly labelEn: string;
  readonly labelId: string;
  readonly titleEn: string;
  readonly titleId: string;
  readonly descEn: string;
  readonly descId: string;
  readonly src: string;
  readonly alt: string;
}

export const KEYCAP_SLIDES: readonly KeycapSlide[] = [
  {
    id: "editor",
    keycap: "⌥F12",
    labelEn: "Editor",
    labelId: "Editor",
    titleEn: "⌥F12 · Monaco Editor 0.58.0",
    titleId: "⌥F12 · Monaco Editor 0.58.0",
    descEn: "Bundled MIT TextMate grammars, sticky scroll, minimap, multi-location Peek Definition, and Seti file icons.",
    descId: "Bundel grammar TextMate MIT, sticky scroll, minimap, Peek Definition multi-lokasi, dan ikon file Seti.",
    src: "/img/v5/v5-editor.webp",
    alt: "Alexel Studio v5.7.0 Monaco Editor 0.58.0 workspace",
  },
  {
    id: "merge",
    keycap: "⌃⇧G",
    labelEn: "3-Way Merge",
    labelId: "Merge 3-Arah",
    titleEn: "⌃⇧G · Git & 3-Way Merge",
    titleId: "⌃⇧G · Git & Merge 3-Arah",
    descEn: "Resolve conflicts side-by-side in the Antartika shell with pre-push secret scanning built in.",
    descId: "Selesaikan konflik berdampingan di shell Antartika lengkap dengan pemindai rahasia pra-push.",
    src: "/img/v5/v5-antartika.webp",
    alt: "Alexel Studio v5.7.0 Git workflow in the Antartika shell",
  },
  {
    id: "db",
    keycap: "⌘⇧P",
    labelEn: "HTTP & DB",
    labelId: "HTTP & DB",
    titleEn: "⌘⇧P · HTTP & Database",
    titleId: "⌘⇧P · HTTP & Database",
    descEn: "Native .http client with Keychain secrets plus PostgreSQL, MySQL, SQLite, Redis, and MongoDB.",
    descId: "Klien .http native dengan rahasia Keychain plus PostgreSQL, MySQL, SQLite, Redis, dan MongoDB.",
    src: "/img/v5/v5-http.webp",
    alt: "Alexel Studio v5.7.0 built-in HTTP and database client",
  },
  {
    id: "debug",
    keycap: "F5",
    labelEn: "Debugger",
    labelId: "Debugger",
    titleEn: "F5 · DAP Debugger",
    titleId: "F5 · Debugger DAP",
    descEn: "Multi-language breakpoints, Smart Run presets, watch expressions, and AST workspace symbols.",
    descId: "Breakpoint multi-bahasa, preset Smart Run, watch, dan pencarian simbol AST.",
    src: "/img/v5/v5-debug.webp",
    alt: "Alexel Studio v5.7.0 run and debug workspace",
  },
  {
    id: "ext",
    keycap: "⌘⇧X",
    labelEn: "Open VSX & MCP",
    labelId: "Open VSX & MCP",
    titleEn: "⌘⇧X · Open VSX & MCP Hub",
    titleId: "⌘⇧X · Open VSX & MCP Hub",
    descEn: "Sandboxed Open VSX / offline .vsix extensions alongside live MCP Registry and Tool Playground.",
    descId: "Ekstensi Open VSX / .vsix ter-sandbox bersama live MCP Registry dan Tool Playground.",
    src: "/img/v5/v5-mcp.webp",
    alt: "Alexel Studio v5.7.0 Open VSX and MCP Ecosystem Hub",
  },
];
