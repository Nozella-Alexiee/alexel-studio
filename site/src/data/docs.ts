export type DocGroup = "start" | "workspace" | "connect" | "security";

export interface DocSection {
  readonly id: string;
  readonly titleEn: string;
  readonly titleId: string;
  readonly bodyEn: string;
  readonly bodyId: string;
  readonly code?: string;
  readonly noteEn?: string;
  readonly noteId?: string;
}

export interface DocArticle {
  readonly id: string;
  readonly group: DocGroup;
  readonly titleEn: string;
  readonly titleId: string;
  readonly summaryEn: string;
  readonly summaryId: string;
  readonly sections: readonly DocSection[];
}

export const DOC_GROUPS: ReadonlyArray<{ id: DocGroup; labelEn: string; labelId: string }> = [
  { id: "start", labelEn: "Start", labelId: "Mulai" },
  { id: "workspace", labelEn: "Workspace", labelId: "Ruang kerja" },
  { id: "connect", labelEn: "Remote & AI", labelId: "Remote & AI" },
  { id: "security", labelEn: "Security", labelId: "Keamanan" },
];

export const DOCS_ARTICLES: readonly DocArticle[] = [
  {
    id: "quickstart",
    group: "start",
    titleEn: "Quickstart",
    titleId: "Mulai cepat",
    summaryEn: "Install Alexel Studio v5.5.1, verify checksums, and open your first project locally.",
    summaryId: "Pasang Alexel Studio v5.5.1, verifikasi checksum, dan buka proyek pertama Anda secara lokal.",
    sections: [
      {
        id: "install",
        titleEn: "Install on macOS, Windows, or Linux",
        titleId: "Instalasi di macOS, Windows, atau Linux",
        bodyEn:
          "Download the matching architecture binary from the Download page. Release filenames are stable across versions, and in-app updates verify SHA-512 feeds automatically.",
        bodyId:
          "Unduh berkas installer sesuai arsitektur perangkat dari halaman Unduh. Nama berkas rilis bersifat tetap antar-versi dan pembaruan dalam aplikasi memverifikasi SHA-512 secara otomatis.",
        code: "shasum -a 256 ~/Downloads/Alexel-Studio-mac-arm64.dmg",
        noteEn:
          "Community builds are currently unsigned. On macOS, run xattr -cr \"/Applications/Alexel Studio.app\" once after copying to Applications.",
        noteId:
          "Build komunitas saat ini belum ditandatangani sertifikat berbayar. Di macOS, jalankan xattr -cr \"/Applications/Alexel Studio.app\" sekali setelah menyalin ke Applications.",
      },
      {
        id: "linux",
        titleEn: "Debian / Ubuntu installation",
        titleId: "Instalasi Debian / Ubuntu",
        bodyEn:
          "Install the .deb package with apt so system dependencies resolve cleanly, or run the portable AppImage on any modern distribution.",
        bodyId:
          "Pasang paket .deb memakai apt agar dependensi sistem terpenuhi otomatis, atau jalankan AppImage portabel di distribusi Linux modern.",
        code: "sudo apt install ./Alexel-Studio-linux-amd64.deb",
      },
      {
        id: "first-folder",
        titleEn: "Opening a project & Workspace Trust",
        titleId: "Membuka proyek & Workspace Trust",
        bodyEn:
          "Alexel Studio opens in zero-account local mode. When opening a folder for the first time, confirm Workspace Trust before language servers, Git hooks, MCP configs, or .http scripts execute.",
        bodyId:
          "Alexel Studio langsung berjalan tanpa akun. Saat membuka folder pertama kali, konfirmasi Workspace Trust sebelum language server, Git hook, konfigurasi MCP, atau skrip .http dieksekusi.",
      },
    ],
  },
  {
    id: "shortcuts",
    group: "start",
    titleEn: "Keyboard shortcuts",
    titleId: "Pintasan papan ketik",
    summaryEn: "Core editor, multi-cursor, terminal, and AI command bindings shared across desktop platforms.",
    summaryId: "Pintasan utama editor, multi-cursor, terminal, dan agen AI di seluruh sistem operasi desktop.",
    sections: [
      {
        id: "navigation",
        titleEn: "Navigation & symbol intelligence",
        titleId: "Navigasi & simbol proyek",
        bodyEn:
          "Use Cmd on macOS or Ctrl on Windows and Linux. Workspace symbols run off the main thread in the SQLite FTS5 + AST worker.",
        bodyId:
          "Gunakan Cmd di macOS atau Ctrl di Windows dan Linux. Pencarian simbol proyek berjalan di luar UI thread melalui worker SQLite FTS5 + AST.",
        code: "Cmd+K        Inline AI edit / Command Palette\nCmd+T        Workspace symbols (AST + FTS5)\nShift+Alt+H  Call hierarchy tree\nAlt+F12      Multi-location Peek Definition",
      },
      {
        id: "multicursor",
        titleEn: "Multi-cursor & completion",
        titleId: "Multi-cursor & autocomplete",
        bodyEn:
          "Tab always prioritizes active completion suggestions ahead of ghost-text, Emmet, and snippets. Paired HTML, JSX, XML, and Vue tags rename atomically via Linked Editing.",
        bodyId:
          "Tombol Tab memprioritaskan saran autocomplete aktif di atas ghost-text AI, Emmet, dan snippet. Tag HTML, JSX, XML, serta Vue berubah serentak lewat Linked Editing.",
        code: "Cmd+D            Add next occurrence\nCmd+Shift+L      Select all occurrences\nCmd+Alt+Up/Down  Add cursor above / below\nTab              Accept completion suggestion",
      },
    ],
  },
  {
    id: "tools",
    group: "workspace",
    titleEn: "Built-in developer tools",
    titleId: "Alat developer bawaan",
    summaryEn: "Query databases, chain HTTP requests, run Jupyter notebooks, control Docker, and inspect localhost.",
    summaryId: "Query database, rangkai request HTTP, jalankan notebook Jupyter, kontrol Docker, dan inspeksi localhost.",
    sections: [
      {
        id: "database",
        titleEn: "Database client & ER diagrams",
        titleId: "Klien database & diagram ER",
        bodyEn:
          "Connect directly to PostgreSQL, MySQL, SQLite, Redis, and MongoDB. Passwords are stored encrypted via your OS Keychain (Electron safeStorage) and never written in plaintext inside your repo.",
        bodyId:
          "Terhubung langsung ke PostgreSQL, MySQL, SQLite, Redis, dan MongoDB. Password disimpan terenkripsi lewat OS Keychain (Electron safeStorage) dan tidak pernah ditulis dalam berkas proyek.",
      },
      {
        id: "http",
        titleEn: "HTTP client (.http)",
        titleId: "Klien HTTP (.http)",
        bodyEn:
          "Define requests inside .http files with environment profiles and response variable chaining. Sensitive cross-origin Authorization headers are stripped automatically.",
        bodyId:
          "Tulis request dalam berkas .http lengkap dengan profil environment dan rantai variabel respons. Header Authorization lintas origin dibersihkan secara otomatis demi keamanan.",
        code: "POST https://api.local/v1/auth/login\n\n###\nGET https://api.local/v1/orders\nAuthorization: Bearer {{login.response.body.token}}",
      },
      {
        id: "browser-docker",
        titleEn: "Browser Tab, Docker & Notebooks",
        titleId: "Tab Browser, Docker & Notebook",
        bodyEn:
          "Inspect live localhost builds with console/network hooks for @browser AI context, manage local Compose containers, and run .ipynb cells with inline output and kernel recovery.",
        bodyId:
          "Uji pratinjau localhost dengan hook console/network untuk konteks @browser, kelola kontainer Compose lokal, dan jalankan sel .ipynb dengan output inline.",
      },
    ],
  },
  {
    id: "remote",
    group: "connect",
    titleEn: "Remote Server v4 & Live Share",
    titleId: "Remote Server v4 & Live Share",
    summaryEn: "Multiplexed Node daemon over SSH, WSL, and Docker plus WebRTC CRDT multiplayer sessions.",
    summaryId: "Daemon Node multiplexed via SSH, WSL, dan Docker serta kolaborasi multi-cursor WebRTC CRDT.",
    sections: [
      {
        id: "ssh-daemon",
        titleEn: "SSH, WSL & Devcontainer daemon",
        titleId: "Daemon SSH, WSL & Devcontainer",
        bodyEn:
          "Alexel Studio deploys a lightweight remote Node daemon over SSH ControlMaster, wsl.exe, or docker exec. File watching, LSP, DAP debugging, and port forwarding share one multiplexed channel.",
        bodyId:
          "Alexel Studio memasang daemon Node ringan via SSH ControlMaster, wsl.exe, atau docker exec. File watcher, LSP, debugger DAP, dan port forwarding berbagi satu kanal multiplexed.",
        code: "ssh deploy@server --alexel-daemon=v4\n# Forwarded ports open in 1 click inside the Browser Tab",
      },
      {
        id: "live-share",
        titleEn: "CRDT Live Share collaboration",
        titleId: "Kolaborasi CRDT Live Share",
        bodyEn:
          "Host shared coding sessions with multi-cursor presence, follow-mode, and shared terminals over WebRTC P2P DataChannels with an optional self-hostable WebSocket signaling relay.",
        bodyId:
          "Bagikan sesi koding real-time dengan multi-cursor, follow-mode, dan terminal bersama melalui WebRTC P2P DataChannel dengan opsi relay WebSocket mandiri.",
      },
    ],
  },
  {
    id: "mcp-agents",
    group: "connect",
    titleEn: "MCP & native AI agents",
    titleId: "MCP & agen AI native",
    summaryEn: "Configure .alexel/mcp.json, loopback IDE MCP, CLI agents, and offline local Ollama.",
    summaryId: "Konfigurasi .alexel/mcp.json, MCP IDE loopback, agen CLI, dan Ollama lokal offline.",
    sections: [
      {
        id: "mcp-json",
        titleEn: "Project MCP configuration",
        titleId: "Konfigurasi MCP proyek",
        bodyEn:
          "Define stdio or Streamable HTTP MCP servers (including OAuth 2.1) in .alexel/mcp.json. Test tool schemas interactively inside the built-in MCP Playground.",
        bodyId:
          "Tambahkan server MCP stdio atau Streamable HTTP (termasuk OAuth 2.1) di .alexel/mcp.json. Uji skema tool secara interaktif di MCP Playground bawaan.",
        code: "{\n  \"mcpServers\": {\n    \"local-docs\": {\n      \"type\": \"http\",\n      \"url\": \"http://127.0.0.1:4310/mcp\"\n    }\n  }\n}",
      },
      {
        id: "agents",
        titleEn: "Optional CLI & BYOK agents",
        titleId: "Agen CLI & BYOK opsional",
        bodyEn:
          "Antigravity (agy), Claude Code, OpenAI Codex, ACP, and local Ollama share one unified AI panel with isolated git worktree test-gates before merging proposed changes.",
        bodyId:
          "Antigravity (agy), Claude Code, OpenAI Codex, ACP, dan Ollama lokal berbagi satu panel AI terpadu dengan uji git worktree terisolasi sebelum merge.",
        noteEn:
          "AI remains completely inactive unless you explicitly connect an agent or local LLM endpoint.",
        noteId:
          "Fitur AI tetap nonaktif sepenuhnya kecuali Anda menyambungkan agen atau endpoint LLM lokal.",
      },
    ],
  },
  {
    id: "security",
    group: "security",
    titleEn: "Security & extension sandbox",
    titleId: "Keamanan & sandbox ekstensi",
    summaryEn: "Node capability sandboxing, Electron Fuses, OS Keychain isolation, and zero telemetry.",
    summaryId: "Sandbox kapabilitas Node, Electron Fuses, isolasi OS Keychain, dan nol telemetri.",
    sections: [
      {
        id: "exthost",
        titleEn: "Extension Host capability sandbox",
        titleId: "Sandbox kapabilitas Extension Host",
        bodyEn:
          "Open VSX and offline .vsix extensions run inside a capability-guarded Node host restricting fs, child_process, net/http/dns, and vm escapes. Secrets in context.secrets are isolated per extension ID.",
        bodyId:
          "Ekstensi Open VSX maupun .vsix offline berjalan di dalam host Node ber-sandbox yang membatasi akses fs, child_process, jaringan, dan vm. Rahasia context.secrets diisolasi per ID ekstensi.",
      },
      {
        id: "deep-links",
        titleEn: "Hardened desktop schemes & zero tracking",
        titleId: "Skema desktop aman & nol pelacakan",
        bodyEn:
          "All internal protocols (app://alexel, alexelext://, alexelweb://, alexelpreview://) enforce strict origin checks and frame-ancestors isolation. No telemetry beacons or crash uploads exist in the application.",
        bodyId:
          "Seluruh protokol internal (app://alexel, alexelext://, alexelweb://, alexelpreview://) menerapkan pemeriksaan origin ketat dan isolasi frame-ancestors tanpa pelacakan latar belakang.",
      },
    ],
  },
];
