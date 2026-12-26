export const SUPPORT_EMAIL = "nongzel52@gmail.com";
export const FORMSUBMIT_ENDPOINT = "https://formsubmit.co/ajax/nongzel52@gmail.com";

export type HelpCategory =
  | "all"
  | "start"
  | "editor"
  | "tools"
  | "mcp"
  | "remote"
  | "troubleshoot";

export interface HelpCategoryMeta {
  readonly id: HelpCategory;
  readonly labelEn: string;
  readonly labelId: string;
}

export const HELP_CATEGORIES: readonly HelpCategoryMeta[] = [
  { id: "all", labelEn: "All guides", labelId: "Semua panduan" },
  { id: "start", labelEn: "Getting started", labelId: "Mulai cepat" },
  { id: "editor", labelEn: "Editor & designs", labelId: "Editor & desain" },
  { id: "tools", labelEn: "Built-in tools", labelId: "Alat bawaan" },
  { id: "mcp", labelEn: "Open VSX & MCP", labelId: "Open VSX & MCP" },
  { id: "remote", labelEn: "Remote & Share", labelId: "Remote & Share" },
  { id: "troubleshoot", labelEn: "Troubleshooting", labelId: "Solusi kendala" },
];

export interface HelpGuide {
  readonly id: string;
  readonly category: Exclude<HelpCategory, "all">;
  readonly titleEn: string;
  readonly titleId: string;
  readonly summaryEn: string;
  readonly summaryId: string;
  readonly stepsEn: readonly string[];
  readonly stepsId: readonly string[];
  readonly command?: string;
  readonly shortcut?: string;
  readonly docHash?: string;
}

export const HELP_GUIDES: readonly HelpGuide[] = [
  {
    id: "install-launch",
    category: "start",
    titleEn: "Install, verify SHA-256 & first launch",
    titleId: "Instalasi, verifikasi SHA-256 & buka pertama kali",
    summaryEn:
      "Download the matching binary for macOS, Windows, or Linux, verify integrity, and confirm Workspace Trust.",
    summaryId:
      "Unduh installer sesuai arsitektur macOS, Windows, atau Linux, verifikasi integritas, lalu aktifkan Workspace Trust.",
    stepsEn: [
      "Open the Download page and choose the installer matching your OS and CPU architecture (arm64 / x64).",
      "Expand Verify SHA-256 to compare the published 64-character checksum against your downloaded file.",
      "On macOS community builds, clear the quarantine attribute once after dragging Alexel Studio to Applications.",
      "Open any project folder and accept Workspace Trust before LSP servers, Git hooks, extensions, or MCP tools run.",
    ],
    stepsId: [
      "Buka halaman Unduh lalu pilih installer sesuai sistem operasi dan arsitektur CPU Anda (arm64 / x64).",
      "Buka panel Verifikasi SHA-256 untuk mencocokkan checksum 64 karakter resmi dengan berkas yang diunduh.",
      "Pada build komunitas macOS, jalankan perintah penghapus karantina sekali setelah memindahkan aplikasi ke Applications.",
      "Buka folder proyek lalu konfirmasi Workspace Trust sebelum server LSP, Git hook, ekstensi, atau tool MCP dijalankan.",
    ],
    command: 'xattr -cr "/Applications/Alexel Studio.app"',
    docHash: "#quickstart",
  },
  {
    id: "editor-navigation",
    category: "editor",
    titleEn: "Master the Beyond-Monaco CM6 editor & 3-way merge",
    titleId: "Kuasai editor Beyond-Monaco CM6 & merge 3-arah",
    summaryEn:
      "Move faster with AST sticky scroll, virtual minimap, Peek Definition, multi-cursor, and side-by-side Git merge.",
    summaryId:
      "Bekerja lebih cepat memakai AST sticky scroll, minimap virtual, Peek Definition, multi-cursor, dan merge Git 3-arah.",
    stepsEn: [
      "Press Alt+F12 (Option+F12 on macOS) on any symbol to inspect or edit definitions inline across multiple files.",
      "Use Cmd+T / Ctrl+T to search AST + SQLite FTS5 workspace symbols off the main UI thread.",
      "Select a token and press Cmd+D (or Cmd+Shift+L) for multi-cursor edits; paired HTML/JSX tags rename automatically.",
      "Open conflicted Git files to resolve hunks side-by-side inside the built-in 3-way merge view (Accept Current, Incoming, or Both).",
    ],
    stepsId: [
      "Tekan Alt+F12 (Option+F12 di macOS) pada simbol mana pun untuk melihat atau mengedit definisi lintas berkas secara inline.",
      "Gunakan Cmd+T / Ctrl+T untuk mencari simbol proyek berbasis AST + SQLite FTS5 tanpa memblokir UI.",
      "Blok sebuah kata lalu tekan Cmd+D (atau Cmd+Shift+L) untuk multi-cursor; tag HTML/JSX berpasangan berubah otomatis.",
      "Buka berkas konflik Git untuk menyelesaikan perbedaan berdampingan di tampilan merge 3-arah bawaan.",
    ],
    shortcut: "⌥F12 · ⌘T · ⌘G",
    docHash: "#shortcuts",
  },
  {
    id: "builtin-devtools",
    category: "tools",
    titleEn: "Database, HTTP Client, Docker & Notebooks",
    titleId: "Database, Klien HTTP, Docker & Notebook",
    summaryEn:
      "Replace extra desktop apps using native database queries, .http files, containers, and the localhost browser tab.",
    summaryId:
      "Gantikan aplikasi tambahan dengan klien database native, berkas .http, kontainer Docker, dan tab browser localhost.",
    stepsEn: [
      "Database Client: connect to PostgreSQL, MySQL, SQLite, Redis, or MongoDB — passwords stay encrypted in your OS Keychain.",
      "HTTP Client: create or open any .http file, pick an environment, reference {{$secret NAME}}, and click Send or copy cURL.",
      "Docker & Ports: inspect running containers, stream logs, and preview active dev servers in the built-in Browser Tab.",
      "Jupyter Notebooks: run .ipynb cells locally with inline outputs and zero cloud account requirements.",
    ],
    stepsId: [
      "Klien Database: sambungkan PostgreSQL, MySQL, SQLite, Redis, atau MongoDB — password terenkripsi di OS Keychain.",
      "Klien HTTP: buat atau buka berkas .http, pilih environment, pakai {{$secret NAME}}, lalu klik Send atau salin cURL.",
      "Docker & Port: pantau kontainer aktif, streaming log, dan pratinjau server lokal langsung di tab Browser bawaan.",
      "Jupyter Notebook: jalankan cell .ipynb secara lokal lengkap dengan output inline tanpa wajib akun cloud.",
    ],
    shortcut: "⌘↵",
    docHash: "#tools",
  },
  {
    id: "openvsx-extensions",
    category: "mcp",
    titleEn: "Install sandboxed Open VSX & offline .vsix extensions",
    titleId: "Pasang ekstensi Open VSX & .vsix offline ter-sandbox",
    summaryEn:
      "Use official marketplace extensions with native vscode.diff, window.terminals, and ExtContainerTabs.",
    summaryId:
      "Gunakan ekstensi marketplace resmi lengkap dengan vscode.diff, window.terminals, dan ExtContainerTabs.",
    stepsEn: [
      "Open Ecosystem Hub → Extensions to browse Open VSX or drop a local .vsix package for offline installation.",
      "Grant Workspace Trust only to packages you trust; filesystem, process, and network APIs remain capability-guarded.",
      "Extensions with sidebar views appear directly in ExtContainerTabs, and diffs open inside vscode.diff.",
      "Per-extension secrets in context.secrets stay isolated inside your OS Keychain.",
    ],
    stepsId: [
      "Buka Ecosystem Hub → Extensions untuk menelusuri Open VSX atau memasang paket .vsix lokal secara offline.",
      "Aktifkan Workspace Trust hanya untuk paket tepercaya; akses berkas, proses, dan jaringan tetap dijaga sandbox.",
      "Ekstensi dengan panel sidebar tampil langsung di ExtContainerTabs, sedangkan diff terbuka lewat vscode.diff.",
      "Rahasia per ekstensi di context.secrets tetap terisolasi di OS Keychain Anda.",
    ],
    shortcut: "⌘,",
    docHash: "#mcp-extensions",
  },
  {
    id: "mcp-bridge",
    category: "mcp",
    titleEn: "Configure the decoupled MCP Hub & ~/.claude/ide bridge",
    titleId: "Konfigurasi MCP Hub terpisah & jembatan ~/.claude/ide",
    summaryEn:
      "Expose live LSP diagnostics and AST context over loopback JSON-RPC 2.0 or test .alexel/mcp.json schemas visually.",
    summaryId:
      "Bagikan diagnostik LSP dan konteks AST via JSON-RPC 2.0 loopback atau uji skema .alexel/mcp.json secara visual.",
    stepsEn: [
      "Open Ecosystem Hub → MCP Servers to inspect the Built-in IDE MCP Server or register project tools in .alexel/mcp.json.",
      "Click Test & View Tools to probe JSON schemas, authenticate OAuth 2.1 endpoints, and inspect Resources & Prompts.",
      "Toggle the optional ~/.claude/ide WebSocket bridge so external CLI tools can read active selections and diagnostics.",
      "Everything binds strictly to 127.0.0.1 with zero bundled LLM runtime or background cloud telemetry.",
    ],
    stepsId: [
      "Buka Ecosystem Hub → MCP Servers untuk memeriksa Built-in IDE MCP Server atau mendaftarkan tool di .alexel/mcp.json.",
      "Klik Test & View Tools untuk menguji skema JSON, autentikasi OAuth 2.1, serta melihat Resources & Prompts.",
      "Aktifkan jembatan WebSocket ~/.claude/ide opsional agar CLI eksternal bisa membaca seleksi aktif dan diagnostik.",
      "Seluruh koneksi terikat ketat ke 127.0.0.1 tanpa runtime LLM bawaan atau telemetri cloud.",
    ],
    command: "ls ~/.claude/ide",
    docHash: "#mcp-extensions",
  },
  {
    id: "remote-liveshare",
    category: "remote",
    titleEn: "Remote Server v4 (SSH / WSL / Docker) & Live Share",
    titleId: "Remote Server v4 (SSH / WSL / Docker) & Live Share",
    summaryEn:
      "Edit remote machines seamlessly over multiplexed RPC and collaborate peer-to-peer with WebRTC CRDT cursors.",
    summaryId:
      "Edit server jarak jauh lewat multiplexed RPC dan berkolaborasi peer-to-peer memakai kursor CRDT WebRTC.",
    stepsEn: [
      "Launch Remote v4 from the Command Palette and choose SSH, WSL 2, or a running Docker devcontainer.",
      "Wait for alexel-daemon to sync remote file watching (@parcel/watcher), LSP servers, and forwarded localhost ports.",
      "For pair programming, start Live Share to create a direct WebRTC P2P CRDT session with shared terminals and follow-mode.",
      "Revoke or stop sessions anytime from the status bar — zero source code is stored on relay servers.",
    ],
    stepsId: [
      "Buka Remote v4 dari Command Palette lalu pilih SSH, WSL 2, atau devcontainer Docker yang sedang berjalan.",
      "Tunggu alexel-daemon menyambungkan watcher berkas (@parcel/watcher), server LSP, dan forwarding port localhost.",
      "Untuk pair programming, jalankan Live Share agar terhubung langsung lewat sesi WebRTC P2P CRDT lengkap dengan terminal bersama.",
      "Hentikan sesi kapan saja dari status bar — kode sumber tidak disimpan pada server relay.",
    ],
    command: "ssh deploy@server --alexel-daemon=v4",
    docHash: "#remote",
  },
  {
    id: "designs-custom",
    category: "editor",
    titleEn: "Switch adaptive designs & bilingual UI (EN / ID)",
    titleId: "Ganti desain adaptif & bahasa UI (EN / ID)",
    summaryEn:
      "Personalize shell chrome, contrast, and typography across eight WCAG AA designs tailored for dark and bright rooms.",
    summaryId:
      "Sesuaikan tampilan jendela, kontras, dan tipografi pada delapan desain WCAG AA untuk ruang gelap maupun terang.",
    stepsEn: [
      "Open Settings → Appearance / Designs (or run Cmd+K and search 'Design').",
      "Pick among 5 dark shells (Studio Dark, Antartika, Aurora Glass, Control Room, Tuxedo) or 3 daylight shells (Zen Paper, Studio Light, Kawanan).",
      "Toggle interface language between English and Bahasa Indonesia anytime with full menu, tooltip, and status coverage.",
      "All shell choices persist locally without cloud account sync.",
    ],
    stepsId: [
      "Buka Settings → Appearance / Designs (atau tekan Cmd+K lalu cari 'Design').",
      "Pilih 5 shell gelap (Studio Dark, Antartika, Aurora Glass, Control Room, Tuxedo) atau 3 shell terang (Zen Paper, Studio Light, Kawanan).",
      "Ganti bahasa antarmuka antara English dan Bahasa Indonesia kapan saja dengan terjemahan menu serta status penuh.",
      "Seluruh preferensi tersimpan lokal tanpa perlu sinkronisasi akun cloud.",
    ],
    docHash: "#quickstart",
  },
  {
    id: "troubleshooting",
    category: "troubleshoot",
    titleEn: "Common issues & quick fixes",
    titleId: "Masalah umum & solusi cepat",
    summaryEn:
      "Resolve unsigned installer prompts, blocked loopback bridges, refused database connections, or frozen extensions.",
    summaryId:
      "Atasi peringatan installer belum bertanda tangan, jembatan loopback terblokir, koneksi DB ditolak, atau ekstensi macet.",
    stepsEn: [
      "macOS Gatekeeper / Windows SmartScreen warning: verify the SHA-256 digest on /download, then use xattr -cr (macOS) or 'More info → Run anyway' (Windows).",
      "Loopback MCP bridge unreachable: confirm Workspace Trust is accepted and inspect active lockfiles under ~/.claude/ide.",
      "Database refused connection: confirm the server port is reachable locally or forward it first through Remote v4.",
      "Extension misbehaving: open Ecosystem Hub to disable or uninstall it cleanly without touching your project files. Still stuck? Send a report below.",
    ],
    stepsId: [
      "Peringatan Gatekeeper macOS / SmartScreen Windows: cocokkan SHA-256 di /download, lalu jalankan xattr -cr (macOS) atau 'More info → Run anyway' (Windows).",
      "Jembatan MCP loopback tidak terjangkau: pastikan Workspace Trust sudah disetujui dan cek lockfile aktif di ~/.claude/ide.",
      "Koneksi database ditolak: pastikan port server aktif secara lokal atau gunakan port-forwarding melalui Remote v4.",
      "Ekstensi bermasalah: matikan atau hapus dari Ecosystem Hub tanpa memengaruhi berkas proyek. Masih terkendala? Kirim laporan di bawah.",
    ],
    command: "ls -la ~/.claude/ide",
    docHash: "#security",
  },
];
