export type ReleaseTag = "editor" | "security" | "ai" | "remote";

export interface ChangelogRelease {
  readonly version: string;
  readonly dateEn: string;
  readonly dateId: string;
  readonly tags: readonly ReleaseTag[];
  readonly titleEn: string;
  readonly titleId: string;
  readonly itemsEn: readonly string[];
  readonly itemsId: readonly string[];
  readonly latest?: boolean;
}

export const CHANGELOG_RELEASES: readonly ChangelogRelease[] = [
  {
    version: "v5.5.2",
    dateEn: "Dec 26, 2026",
    dateId: "26 Des 2026",
    latest: true,
    tags: ["editor", "security"],
    titleEn: "AX Shared-Spine Identity & Cross-Platform Icon Rollout",
    titleId: "Identitas Monogram AX & Rilis Ikon Lintas Platform",
    itemsEn: [
      "Shipped the official Electric Sapphire AX shared-spine monogram across macOS (.dmg / .zip), Windows (.exe), and Linux (.deb / .AppImage / .rpm) installers.",
      "Replaced the legacy Nozi penguin mascot SVG across workspace shells, title bars, and status bars with the crisp geometric AX mark.",
      "Removed the legacy mascot banner from the Dashboard and defaulted Welcome views to the new AX app icon.",
    ],
    itemsId: [
      "Menyematkan monogram AX Electric Sapphire resmi pada seluruh installer macOS (.dmg / .zip), Windows (.exe), dan Linux (.deb / .AppImage / .rpm).",
      "Mengganti SVG maskot pinguin Nozi di seluruh shell workspace, title bar, dan status bar dengan monogram geometris AX.",
      "Menghapus banner maskot lama di Dashboard dan menjadikan ikon AX baru sebagai tampilan default halaman Welcome.",
    ],
  },
  {
    version: "v5.5.1",
    dateEn: "Dec 21, 2026",
    dateId: "21 Des 2026",
    tags: ["editor", "security", "ai"],
    titleEn: "Beyond-Monaco CM6, AI Logout Fix & Security Hardening",
    titleId: "Beyond-Monaco CM6, Perbaikan Logout AI & Pengerasan Keamanan",
    itemsEn: [
      "Packaged full Alexel Studio rebrand across custom URI schemes (app://alexel, alexelext://, alexelweb://, alexel://), Live Share origin checks, Extension Host sandboxing, and PTY cleanup.",
      "Shipped CodeMirror 6 Beyond-Monaco upgrades: AST-aware sticky scroll, virtual-scroll minimap, multi-location Peek Definition, atomic Linked Editing, non-jitter lightbulb gutter, Type Hierarchy, User Snippet Manager, Screen Reader Mode, AST Smart Selection, and column rulers.",
      "Fixed agent_logout across desktop CLI & renderer state; single AI lightbulb quick fixes now present Quick Pick safely before launching consent dialogs.",
    ],
    itemsId: [
      "Mengemas rebrand penuh Alexel Studio pada skema kustom (app://alexel, alexelext://, alexelweb://, alexel://), validasi origin Live Share, sandbox Extension Host, dan pembersihan PTY.",
      "Menghadirkan upgrade CodeMirror 6 Beyond-Monaco: AST sticky scroll, minimap virtual-scroll, Peek Definition multi-lokasi, atomic Linked Editing, gutter lampu tanpa jitter, Type Hierarchy, User Snippet Manager, Screen Reader Mode, AST Smart Selection, dan column rulers.",
      "Memperbaiki agent_logout di CLI desktop & state renderer; lampu quick-fix AI tunggal kini membuka Quick Pick secara aman.",
    ],
  },
  {
    version: "v5.1.0",
    dateEn: "Dec 2026",
    dateId: "Des 2026",
    tags: ["editor", "security"],
    titleEn: "Full Internal Rebrand, PTY Leak Elimination & CM6 Parity",
    titleId: "Rebrand Internal Penuh, Eliminasi PTY Leak & Paritas CM6",
    itemsEn: [
      "Eliminated PTY zombie/orphan process leaks on window close, quit, and reload via ptyKillWindow, killAllPtys, and SIGKILL fallback.",
      "Hardened Extension Host sandbox against ChildProcess and prototype network escapes, enforcing authoritative parentOrigin and frame-ancestors on extension webviews.",
      "Fixed >80 KB occurrences re-entrancy crash and shipped full multi-cursor parity (Mod+D, Mod+Shift+L, Mod+Alt+Up/Down).",
    ],
    itemsId: [
      "Menghilangkan kebocoran proses PTY zombie/yatim saat menutup atau memuat ulang jendela lewat ptyKillWindow, killAllPtys, dan fallback SIGKILL.",
      "Memperkeras sandbox Extension Host dari eskapasi ChildProcess serta jaringan, sekaligus menerapkan parentOrigin dan frame-ancestors pada webview ekstensi.",
      "Memperbaiki crash re-entrancy >80 KB dan melengkapi paritas multi-cursor (Mod+D, Mod+Shift+L, Mod+Alt+Up/Down).",
    ],
  },
  {
    version: "v5.0.1",
    dateEn: "Nov 2026",
    dateId: "Nov 2026",
    tags: ["security", "editor"],
    titleEn: "GitHub OAuth Device Flow & Instant Tab Autocomplete",
    titleId: "Login Browser GitHub OAuth Device Flow & Tab Autocomplete Instan",
    itemsEn: [
      "Direct GitHub OAuth Device Flow login stored encrypted in OS Keychain with hardened gh CLI fallback.",
      "Elevated Tab autocomplete precedence ahead of AI ghost-text, Emmet, and snippets across main and mini editors.",
      "Deepened boundary checks across Live Share relay authorization, MCP transports, BYOK, HTTP, PTY, and Remote daemons.",
    ],
    itemsId: [
      "Login GitHub OAuth Device Flow langsung tersimpan terenkripsi di OS Keychain dengan fallback gh CLI.",
      "Menaikkan prioritas Tab autocomplete di atas ghost-text AI, Emmet, dan snippet pada editor utama maupun mini.",
      "Memperketat validasi batas keamanan pada Live Share, transport MCP, BYOK, HTTP, PTY, dan Remote daemon.",
    ],
  },
  {
    version: "v3.1.0",
    dateEn: "Oct 2026",
    dateId: "Okt 2026",
    tags: ["security", "remote", "ai"],
    titleEn: "207-Finding Security Audit Hardening & End-to-End Pillar Wiring",
    titleId: "Pengerasan 207 Temuan Audit Keamanan & Integrasi Penuh 6 Pilar",
    itemsEn: [
      "Closed 8 Node capability sandbox vectors in Extension Host and enforced disk-backed trusted extension authority.",
      "Wired Orchestrator v2 Worktree Test-Gate, all 9 multiplexed Remote Server v4 IPC channels, and CRDT Live Share sync.",
      "Added SQLite busy_timeout protection, transactional multi-row database edits, WCAG AA fixes across all 8 designs, and full EN/ID i18n parity.",
    ],
    itemsId: [
      "Menutup 8 vektor eskapasi sandbox kapabilitas Node di Extension Host dan menegakkan otoritas kepercayaan ekstensi berbasis disk.",
      "Menghubungkan Orchestrator v2 Worktree Test-Gate, 9 kanal IPC Remote Server v4, serta sinkronisasi CRDT Live Share.",
      "Menambahkan proteksi SQLite busy_timeout, edit baris transaksional, perbaikan kontras WCAG AA di 8 desain, dan paritas EN/ID penuh.",
    ],
  },
  {
    version: "v3.0.0",
    dateEn: "Oct 2026",
    dateId: "Okt 2026",
    tags: ["remote", "ai", "editor"],
    titleEn: "Six Core Architecture Pillars — Local-First Hybrid Platform",
    titleId: "Enam Pilar Arsitektur Inti — Platform Hybrid Lokal-Pertama",
    itemsEn: [
      "Worker-isolated AST + SQLite FTS5 hybrid codebase search with local Ollama/ONNX embeddings and Call Hierarchy.",
      "True Remote Server Architecture v4 over SSH, WSL, and Docker plus P2P WebRTC CRDT Live Share.",
      "Autonomous Multi-Agent Orchestrator v2 with built-in JSON-RPC 2.0 IDE MCP Server and unified @codemirror/merge Diff Review.",
    ],
    itemsId: [
      "Pencarian codebase hybrid AST + SQLite FTS5 terisolasi worker dengan embedding Ollama/ONNX lokal dan Call Hierarchy.",
      "Arsitektur Remote Server v4 nyata via SSH, WSL, dan Docker serta CRDT Live Share P2P WebRTC.",
      "Orchestrator Multi-Agen v2 dengan Server MCP IDE JSON-RPC 2.0 bawaan dan Diff Review terpadu @codemirror/merge.",
    ],
  },
  {
    version: "v2.0.0 – v2.1.0",
    dateEn: "Sep 2026",
    dateId: "Sep 2026",
    tags: ["ai"],
    titleEn: "Unified Single AI Panel & Live Auto-Warm Across Active Agents",
    titleId: "Panel AI Tunggal Terpadu & Auto-Warm untuk Agen Aktif",
    itemsEn: [
      "Consolidated right-hand agent panels into one unified AI panel with per-agent vector icons and live readiness status.",
      "Enabled automatic model discovery for Antigravity (agy), Claude Code, Codex, ACP, and BYOK/Ollama.",
    ],
    itemsId: [
      "Menyatukan panel agen menjadi satu panel AI bersih dengan ikon vektor per agen dan status kesiapan langsung.",
      "Mengaktifkan penemuan model otomatis untuk Antigravity (agy), Claude Code, Codex, ACP, dan BYOK/Ollama.",
    ],
  },
  {
    version: "v1.2.0 – v1.5.0",
    dateEn: "Aug 2026",
    dateId: "Agu 2026",
    tags: ["editor", "ai", "remote"],
    titleEn: "Multi-Window, BYOK Local LLM, @browser Loop & 3-Way Merge",
    titleId: "Multi-Window, BYOK LLM Lokal, Loop @browser & Merge 3-Arah",
    itemsEn: [
      "Introduced Multi-Window isolation, local Ollama FIM Tab autocomplete, and @browser visual screenshot/log loop for AI.",
      "Added inline 3-way Git merge conflict resolver, Terminal AI (Cmd+K), and bundled ripgrep workspace search.",
    ],
    itemsId: [
      "Menghadirkan isolasi Multi-Window, autocomplete Tab FIM Ollama lokal, serta loop visual @browser untuk AI.",
      "Menambahkan resolver konflik merge Git 3-arah inline, Terminal AI (Cmd+K), dan pencarian workspace ripgrep bawaan.",
    ],
  },
];
