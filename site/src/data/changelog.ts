export type ReleaseTag = "editor" | "security" | "mcp" | "remote";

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
    version: "v5.7.2",
    dateEn: "Dec 30, 2026",
    dateId: "30 Des 2026",
    latest: true,
    tags: ["editor", "security"],
    titleEn: "IPv4-First GitHub API Resilience & Extension Host Auth Sync",
    titleId: "Resiliensi API GitHub IPv4-First & Sinkronisasi Auth Extension Host",
    itemsEn: [
      "Enabled dns.setDefaultResultOrder('ipv4first') in both Electron main process and Extension Host so GitHub API, Device Flow, Open VSX, and extensions such as GitHub Actions avoid flaky NAT64/DNS64 IPv6 connection resets.",
      "Added automatic retries (up to 2 transient attempts) for idempotent GET/HEAD requests in the GitHub API client.",
      "Added gh auth token fallback in handleMainAuthGetSession (strictly after capability and consent checks) when github:token is absent, and broadcast auth/sessionsChanged to running Extension Hosts on sign-in and sign-out.",
    ],
    itemsId: [
      "Mengaktifkan dns.setDefaultResultOrder('ipv4first') di main process Electron dan Extension Host agar API GitHub, Device Flow, Open VSX, serta ekstensi seperti GitHub Actions terhindar dari reset koneksi NAT64/DNS64 IPv6.",
      "Menambahkan retry otomatis (maks 2 percobaan transient) untuk request GET/HEAD idempoten pada klien API GitHub.",
      "Menambahkan fallback gh auth token di handleMainAuthGetSession (tetap di belakang cek kapabilitas dan izin) saat github:token kosong, serta menyiarkan auth/sessionsChanged ke Extension Host aktif saat login/logout.",
    ],
  },
  {
    version: "v5.7.1",
    dateEn: "Dec 30, 2026",
    dateId: "30 Des 2026",
    tags: ["editor", "security", "mcp"],
    titleEn: "Post-Monaco 0.58.0 Stabilization, GitHub Auth Fixes & Sandbox Hardening",
    titleId: "Stabilisasi Pasca-Monaco 0.58.0, Perbaikan Login GitHub & Penguatan Sandbox",
    itemsEn: [
      "Scoped global .main/.right CSS away from Monaco suggest-widget rows, restored JSON/JSONC highlighting and .http Monarch grammar, enabled fixedOverflowWidgets on MiniEditor SQL consoles, and added Unified/Side-by-Side toggle in CompareModal.",
      "Fixed the DiffEditorWidget refcount leak ('no diff result available') with explicit IDiffEditorViewModel ownership and synchronous disposal.",
      "Strengthened GitHub login across mock preview, Keychain round-trip fallback for ad-hoc macOS builds, gh CLI re-auth prompts, clipboard device-code copy, and shared UI state.",
      "Migrated remaining .cm-* selectors to Monaco, hardened Extension Host sandbox/workspace-trust/applyEdit checks, and expanded SQL write risk detection.",
    ],
    itemsId: [
      "Men-scope CSS global .main/.right dari baris suggest-widget Monaco, memulihkan highlighting JSON/JSONC dan grammar Monarch .http, mengaktifkan fixedOverflowWidgets di konsol SQL MiniEditor, serta menambah toggle Unified/Side-by-Side di CompareModal.",
      "Memperbaiki kebocoran refcount DiffEditorWidget ('no diff result available') dengan kepemilikan eksplisit IDiffEditorViewModel dan dispose sinkron.",
      "Memperkuat login GitHub di mock preview, fallback memori Keychain untuk build ad-hoc macOS, prompt re-auth gh CLI, salin kode clipboard, dan state UI bersama.",
      "Memigrasikan sisa selektor .cm-* ke Monaco, memperkeras cek sandbox/workspace-trust/applyEdit di Extension Host, dan memperluas deteksi risiko tulis SQL.",
    ],
  },
  {
    version: "v5.7.0",
    dateEn: "Dec 30, 2026",
    dateId: "30 Des 2026",
    tags: ["editor", "security", "mcp"],
    titleEn: "Full Monaco Editor 0.58.0, Electron 45.8.2, Dark Modern UI & Seti Icons",
    titleId: "Monaco Editor 0.58.0 Penuh, Electron 45.8.2, UI Dark Modern & Ikon Seti",
    itemsEn: [
      "Migrated the entire editor core from CodeMirror 6 to full Monaco Editor 0.58.0 with bundled MIT TextMate grammars (JS/TS/JSX/TSX/Python/HTML/CSS), lazy loading, and Electron 45.8.2 runtime security.",
      "Overhauled the Dark Modern workbench with true visual hierarchy (#151a1b recessed editor canvas, #202425 elevated sidebar/bars, #292d2f inactive tab strip, rounded active tab, 2px Git gutter bars) and zero !important overrides.",
      "Added official MIT VS Code Seti file icons, Back/Forward editor navigation history (Ctrl+- / Ctrl+Shift+-), simplified 5-icon Activity Bar with Tools menu, Explorer Timeline accordion, Status Bar Remote SSH, and opaque Notification Center.",
      "Passed zero-vulnerability production audit (DOMPurify 3.5.2), Electron Fuses integrity checks, 634/634 tests, 0 static regression issues, and live 10-extension Extension Host probe (9/10 activations, 6/6 webviews).",
    ],
    itemsId: [
      "Memigrasikan seluruh inti editor dari CodeMirror 6 ke Monaco Editor 0.58.0 penuh lengkap dengan bundel grammar TextMate MIT (JS/TS/JSX/TSX/Python/HTML/CSS), lazy loading, dan runtime Electron 45.8.2.",
      "Merombak tampilan Dark Modern dengan hierarki kontras autentik (kanvas editor #151a1b, sidebar/bar #202425, strip tab nonaktif #292d2f, tab aktif membulat, indikator gutter Git 2px) serta nol override !important.",
      "Menambahkan ikon file resmi VS Code Seti (MIT), riwayat navigasi editor Mundur/Maju (Ctrl+- / Ctrl+Shift+-), Activity Bar ringkas 5 ikon + menu Tools, akordion Timeline Explorer, tombol Remote SSH di Status Bar, dan Notification Center opaque.",
      "Lulus audit produksi nol kerentanan (DOMPurify 3.5.2), verifikasi Electron Fuses, 634/634 tes, 0 temuan regresi statis, dan probe live 10 ekstensi Extension Host (9/10 aktivasi, 6/6 webview).",
    ],
  },
  {
    version: "v5.6.2",
    dateEn: "Dec 28, 2026",
    dateId: "28 Des 2026",
    tags: ["editor", "security", "mcp"],
    titleEn: "Deep Total Audit Hardening, Fail-Closed CSP3 & 10-Extension Live QA",
    titleId: "Penguatan Audit Total Mendalam, CSP3 Fail-Closed & QA Live 10 Ekstensi",
    itemsEn: [
      "Hardened Extension Host wrapper attribution with collision-proof __alexel_sb_* names, callback-safe ELECTRON_RUN_AS_NODE rewrites, owned child PID tracking, Uri.parse query preservation, prototype-key blocking, and vscode.tests.testResults support.",
      "Replaced regex meta-CSP scanning with a strict fail-closed HTML5 <head>-only tokenizer enforcing CSP3 script-src/default-src intersection, exact case-sensitive entities, and ASCII-only whitespace/casing.",
      "Preserved local trust lists during Sync, enforced SHA-256 verification on installs, scoped global/project MCP Keychain secrets, refined SQL write detection, and fixed Git/DAP/Jupyter/DB edge cases.",
      "Polished IDE themes, split drag scaling, Reset confirmation, remote search opens, retained webview tabs, and website mobile lightbox/docs UX — verified across 9/10 live extensions, 6/6 webviews, and 644 passing tests.",
    ],
    itemsId: [
      "Memperkeras atribusi wrapper Extension Host dengan nama __alexel_sb_* anti-tabrakan, rewrite ELECTRON_RUN_AS_NODE aman callback, pelacakan PID anak, preservasi query Uri.parse, blokir kunci prototype, dan dukungan vscode.tests.testResults.",
      "Mengganti pemindaian regex meta-CSP dengan tokenizer HTML5 <head>-only fail-closed ketat sesuai CSP3 (interseksi script-src/default-src, entitas case-sensitive eksak, dan whitespace/huruf kecil ASCII murni).",
      "Mempertahankan daftar trust lokal saat Sync, mewajibkan verifikasi SHA-256 instalasi, memisahkan secret Keychain MCP global vs proyek, memperketat deteksi tulis SQL, serta memperbaiki edge case Git/DAP/Jupyter/DB.",
      "Menyempurnakan tema IDE, skala seret split editor, konfirmasi Reset, buka hasil pencarian remote, tab webview persisten, serta UX lightbox/dokumen mobile situs — terverifikasi pada 9/10 ekstensi live, 6/6 webview, dan 644 tes lulus.",
    ],
  },
  {
    version: "v5.6.1",
    dateEn: "Dec 27, 2026",
    dateId: "27 Des 2026",
    tags: ["editor", "security", "mcp"],
    titleEn: "Extension Host Sandbox Fix, Opaque Surfaces & Total Audit Hardening",
    titleId: "Perbaikan Sandbox Extension Host, Menu Opaque & Audit Total",
    itemsEn: [
      "Fixed Claude Code and Cline activation crashes caused by Proxy invariants on locked Module.createRequire, restricted vm loading for full-cap trusted extensions, missing registerFileSystemProvider wiring, and ignored webview.options updates.",
      "Eliminated transparent popovers/menus and unstyled MCP/diff panels by restoring .overflow-tabs-pop, .chat-diff*, select option surfaces, and .ag-* styles, plus portaling sidebar modals out of Aurora Glass backdrop-filter containers.",
      "Injected immediate inline --vscode-* themes, patched style-src nonces, and set opaque webview body backgrounds to prevent transparent extension frames and white flashes.",
      "Hardened PTY cleanup, MCP SSE URL re-validation, Workspace Trust gates, and polished the website (fixed literal nearr HTML5 entities, navbar opacity, dropdown/drawer visibility, Lightbox close control, and accurate shortcuts).",
    ],
    itemsId: [
      "Memperbaiki crash aktivasi Claude Code dan Cline akibat invarian Proxy pada Module.createRequire, pemblokiran vm untuk ekstensi tepercaya berkemampuan penuh, kurangnya registerFileSystemProvider, dan pembaruan webview.options yang diabaikan.",
      "Menghilangkan popover/menu transparan serta panel MCP/diff tanpa gaya dengan memulihkan .overflow-tabs-pop, .chat-diff*, gaya option <select>, dan kelas .ag-*, serta mem-portal modal sidebar keluar dari backdrop-filter Aurora Glass.",
      "Menyuntikkan tema inline --vscode-* langsung, menambal nonce style-src, dan mengatur latar body webview opaque agar panel ekstensi tidak transparan.",
      "Memperkeras pembersihan PTY, validasi ulang URL SSE MCP, gerbang Workspace Trust, serta menyempurnakan situs (entity HTML5 nearr, opasitas navbar, visibilitas dropdown/drawer, tombol tutup Lightbox, dan pintasan akurat).",
    ],
  },
  {
    version: "v5.6.0",
    dateEn: "Dec 27, 2026",
    dateId: "27 Des 2026",
    tags: ["editor", "security", "mcp"],
    titleEn: "Pure Local-First Core, Open VSX / .vsix Host & Decoupled MCP Hub",
    titleId: "Core Lokal-Pertama Murni, Host Open VSX / .vsix & MCP Hub Terpisah",
    itemsEn: [
      "Removed custom built-in AI agents, BYOK panels, FIM ghost-text, Arena, and Orchestrator to return to a lean, predictable local-first IDE core.",
      "Upgraded the sandboxed Open VSX / offline .vsix Extension Host with vscode.diff, window.terminals, un-hidden ExtContainerTabs, and strict Node capability boundaries.",
      "Decoupled the Built-in IDE MCP Server, Live MCP Registry & Tool Playground, and loopback ~/.claude/ide WebSocket bridge for optional external tooling.",
      "Launched the Geist Obsidian Precision website with self-hosted variable fonts, strict CSP 'self', zero-seam backlit AX WebGL shader, and interactive 3-way Git merge demo.",
    ],
    itemsId: [
      "Menghapus agen AI bawaan kustom, panel BYOK, ghost-text FIM, Arena, dan Orchestrator demi kembali ke inti IDE lokal-pertama yang ramping dan terukur.",
      "Meningkatkan host ekstensi Open VSX / .vsix offline dengan vscode.diff, window.terminals, ExtContainerTabs terbuka, serta isolasi kapabilitas Node yang ketat.",
      "Memisahkan Built-in IDE MCP Server, Live MCP Registry & Tool Playground, dan jembatan WebSocket loopback ~/.claude/ide untuk perkakas eksternal opsional.",
      "Meluncurkan situs Geist Obsidian Precision dengan font variabel self-hosted, CSP 'self' ketat, shader WebGL AX tanpa sambungan, dan demo merge Git 3-arah interaktif.",
    ],
  },
  {
    version: "v5.5.2",
    dateEn: "Dec 26, 2026",
    dateId: "26 Des 2026",
    tags: ["editor", "security"],
    titleEn: "AX Shared-Spine Identity & Cross-Platform Icon Rollout",
    titleId: "Identitas Monogram AX & Rilis Ikon Lintas Platform",
    itemsEn: [
      "Shipped the official AX shared-spine monogram across macOS (.dmg / .zip), Windows (.exe), and Linux (.deb / .AppImage / .rpm) installers.",
      "Replaced legacy mascot SVGs across workspace shells, title bars, and status bars with the geometric AX mark.",
      "Defaulted Welcome views to the new AX app icon.",
    ],
    itemsId: [
      "Menyematkan monogram AX resmi pada seluruh installer macOS (.dmg / .zip), Windows (.exe), dan Linux (.deb / .AppImage / .rpm).",
      "Mengganti SVG maskot lama di seluruh shell workspace, title bar, dan status bar dengan monogram geometris AX.",
      "Menjadikan ikon AX baru sebagai tampilan default halaman Welcome.",
    ],
  },
  {
    version: "v5.5.1",
    dateEn: "Dec 21, 2026",
    dateId: "21 Des 2026",
    tags: ["editor", "security"],
    titleEn: "Beyond-Monaco CM6 & Security Hardening",
    titleId: "Beyond-Monaco CM6 & Pengerasan Keamanan",
    itemsEn: [
      "Packaged full Alexel Studio rebrand across custom URI schemes (app://alexel, alexelext://, alexelweb://, alexel://), Live Share origin checks, Extension Host sandboxing, and PTY cleanup.",
      "Shipped CodeMirror 6 Beyond-Monaco upgrades: AST-aware sticky scroll, virtual-scroll minimap, multi-location Peek Definition, atomic Linked Editing, non-jitter lightbulb gutter, Type Hierarchy, User Snippet Manager, Screen Reader Mode, AST Smart Selection, and column rulers.",
    ],
    itemsId: [
      "Mengemas rebrand penuh Alexel Studio pada skema kustom (app://alexel, alexelext://, alexelweb://, alexel://), validasi origin Live Share, sandbox Extension Host, dan pembersihan PTY.",
      "Menghadirkan upgrade CodeMirror 6 Beyond-Monaco: AST sticky scroll, minimap virtual-scroll, Peek Definition multi-lokasi, atomic Linked Editing, gutter lampu tanpa jitter, Type Hierarchy, User Snippet Manager, Screen Reader Mode, AST Smart Selection, dan column rulers.",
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
      "Elevated Tab autocomplete precedence ahead of Emmet and snippets across main and mini editors.",
      "Deepened boundary checks across Live Share relay authorization, MCP transports, HTTP, PTY, and Remote daemons.",
    ],
    itemsId: [
      "Login GitHub OAuth Device Flow langsung tersimpan terenkripsi di OS Keychain dengan fallback gh CLI.",
      "Menaikkan prioritas Tab autocomplete di atas Emmet dan snippet pada editor utama maupun mini.",
      "Memperketat validasi batas keamanan pada Live Share, transport MCP, HTTP, PTY, dan Remote daemon.",
    ],
  },
  {
    version: "v3.1.0",
    dateEn: "Oct 2026",
    dateId: "Okt 2026",
    tags: ["security", "remote", "mcp"],
    titleEn: "207-Finding Security Audit Hardening & End-to-End Pillar Wiring",
    titleId: "Pengerasan 207 Temuan Audit Keamanan & Integrasi Penuh",
    itemsEn: [
      "Closed 8 Node capability sandbox vectors in Extension Host and enforced disk-backed trusted extension authority.",
      "Wired all 9 multiplexed Remote Server v4 IPC channels and WebRTC CRDT Live Share sync.",
      "Added SQLite busy_timeout protection, transactional multi-row database edits, WCAG AA fixes across all 8 designs, and full EN/ID i18n parity.",
    ],
    itemsId: [
      "Menutup 8 vektor eskapasi sandbox kapabilitas Node di Extension Host dan menegakkan otoritas kepercayaan ekstensi berbasis disk.",
      "Menghubungkan 9 kanal IPC Remote Server v4 serta sinkronisasi CRDT Live Share.",
      "Menambahkan proteksi SQLite busy_timeout, edit baris transaksional, perbaikan kontras WCAG AA di 8 desain, dan paritas EN/ID penuh.",
    ],
  },
  {
    version: "v3.0.0",
    dateEn: "Oct 2026",
    dateId: "Okt 2026",
    tags: ["remote", "mcp", "editor"],
    titleEn: "Local-First Hybrid Architecture & Built-In IDE MCP Server",
    titleId: "Arsitektur Hybrid Lokal-Pertama & Server MCP IDE Bawaan",
    itemsEn: [
      "Worker-isolated AST + SQLite FTS5 hybrid codebase search and Call Hierarchy.",
      "True Remote Server Architecture v4 over SSH, WSL, and Docker plus P2P WebRTC CRDT Live Share.",
      "Built-in JSON-RPC 2.0 IDE MCP Server and unified @codemirror/merge Diff Review.",
    ],
    itemsId: [
      "Pencarian codebase hybrid AST + SQLite FTS5 terisolasi worker dan Call Hierarchy.",
      "Arsitektur Remote Server v4 nyata via SSH, WSL, dan Docker serta CRDT Live Share P2P WebRTC.",
      "Server MCP IDE JSON-RPC 2.0 bawaan dan Diff Review terpadu @codemirror/merge.",
    ],
  },
  {
    version: "v1.2.0 – v1.5.0",
    dateEn: "Aug 2026",
    dateId: "Agu 2026",
    tags: ["editor", "remote"],
    titleEn: "Multi-Window, Localhost Browser Tab & 3-Way Git Merge",
    titleId: "Multi-Window, Tab Browser Localhost & Merge Git 3-Arah",
    itemsEn: [
      "Introduced Multi-Window isolation and integrated localhost Browser Tab preview.",
      "Added inline 3-way Git merge conflict resolver and bundled ripgrep workspace search.",
    ],
    itemsId: [
      "Menghadirkan isolasi Multi-Window dan pratinjau tab Browser localhost terintegrasi.",
      "Menambahkan resolver konflik merge Git 3-arah inline dan pencarian workspace ripgrep bawaan.",
    ],
  },
];
