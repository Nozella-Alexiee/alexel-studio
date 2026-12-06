<p align="center">
  <img src="build/icon.svg" alt="Alexel Studio" width="92" height="92" />
</p>

<h1 align="center">Alexel Studio</h1>

<p align="center">
  Code editor gratis dan open-source dengan Claude Code, Codex, Gemini, dan Antigravity bawaan.<br/>
  Jalankan coding agent resmi berdampingan dengan terminal native, LSP, debugger DAP, dan review diff per baris.
</p>

<p align="center">
  <a href="https://github.com/Nozella-Alexiee/alexel-studio/releases/latest"><img src="https://img.shields.io/badge/release-v2.5.0-38BDF8?style=flat" alt="Rilis Terbaru" /></a>
  <a href="#unduh"><img src="https://img.shields.io/badge/platforms-macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-0284C7?style=flat" alt="Platform" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-10B981?style=flat" alt="Lisensi MIT" /></a>
</p>

<p align="center">
  <a href="README.md">English</a> ·
  <a href="README.id.md">Bahasa Indonesia</a> ·
  <a href="https://alexel-studio.netlify.app/">Website</a> ·
  <a href="#unduh">Unduh</a> ·
  <a href="#arsitektur">Arsitektur</a> ·
  <a href="docs/AGENTS.md">Protokol Agent</a>
</p>

---

<p align="center">
  <img src="docs/screenshots/agent.jpg" alt="Tampilan Alexel Studio dengan review diff agent" width="100%" />
</p>

Alexel Studio adalah editor berbasis Electron + CodeMirror 6 untuk bekerja bersama coding agent otonom tanpa kehilangan kontrol atas working tree.

- **Pakai akun sendiri**: Login langsung dengan akun Claude, OpenAI, atau Google milik Anda. Tanpa markup API, tanpa proxy perantara.
- **Review diff & perintah per blok**: Setiap perubahan file dan perintah shell ditampilkan sebagai kartu diff sebelum menyentuh disk. Terima atau tolak per bagian, atau izinkan perintah hanya untuk sesi aktif.
- **Checkpoint per pesan**: Setiap prompt membuat snapshot working tree. Rollback ke kondisi sebelum pesan tertentu dengan satu klik; file baru yang dibuat agent di giliran itu dipindahkan ke Trash OS.
- **Tool bawaan lengkap**: Terminal PTY native (`node-pty` / ConPTY), LSP, debugger DAP, ekstensi Open VSX, database & HTTP client, panel Docker, notebook Jupyter, dan Remote SSH.
- **Tanpa telemetri**: Nol analitik, nol crash reporting, nol pelacakan. Koneksi jaringan langsung dari perangkat Anda ke penyedia AI pilihan.

---

## AI Agent yang Didukung

Driver native untuk coding agent utama serta bridge stdio untuk agent **Agent Client Protocol (ACP)** mana pun:

| Agent | Penyedia | Akun / Auth | Protokol | Mode Izin |
|---|---|---|---|---|
| **Claude Code** | Anthropic | Claude Pro / Team / Max | Stream-JSON CLI | Tanya dulu, Edit otomatis, Plan |
| **Codex** | OpenAI | ChatGPT Plus atau OpenAI Key | `codex app-server` (JSON-RPC) | Tanya dulu, Auto di folder, Read-only |
| **Gemini** | Google | Akun Google atau Gemini Key | ACP (stdio) | Mengikuti mode agent |
| **Antigravity** | Google | Akun Google | `agy` CLI Stream-JSON | Edit otomatis, Plan, Strict |
| **Agent ACP Lain** | Komunitas | Sesuai penyedia | ACP (stdio) | Dapat diatur di Settings |

Ketik `@problems`, `@terminal`, `@git-diff`, `@open-editors`, atau `@db` di prompt untuk melampirkan konteks IDE secara langsung. Slash command (`/compact`, dll.) diteruskan ke agent apa adanya.

Opsi khusus model (seperti level effort dan Ultracode) menyesuaikan model yang dipilih, dan mode berisiko seperti *Skip all permissions* tetap tersembunyi sampai diaktifkan secara eksplisit di Settings.

---

## Fitur

### Debugger (DAP)

<p align="center">
  <img src="docs/screenshots/debug.jpg" alt="Debugger DAP multi-bahasa" width="90%" />
</p>

Dibangun di atas **Debug Adapter Protocol** dengan conditional breakpoint, call stack, variable watch, dan Debug Console interaktif:

- **Python** (`debugpy`), **Node.js / TypeScript** (`js-debug`), **C / C++ / Rust** (`codelldb`), dan **Go** (`delve`).
- Agent dapat terhubung ke sesi debug aktif untuk memeriksa runtime exception.

### Ekstensi & Language Server

<p align="center">
  <img src="docs/screenshots/ext.jpg" alt="Marketplace ekstensi Open VSX" width="90%" />
</p>

- **Open VSX Registry**: Telusuri 20.000+ ekstensi dengan fitur sortir, paginasi, tampilan README/changelog/versi, dan rekomendasi proyek.
- **Label kapabilitas di awal**: Ekstensi ditandai **Full** (tema, ikon, snippet, grammar) atau **Runs code (experimental)** sebelum diunduh. Ekstensi yang menjalankan kode berjalan di extension host terpisah setelah Anda memberi trust. Sudah teruji dengan Prettier, ESLint, Red Hat YAML, Prisma, Error Lens, Todo Tree, REST Client, dan Code Spell Checker.
- **Formatter & LSP bawaan**: Prettier (`Shift+Alt+F`) sudah terpasang untuk JS/TS, JSON, CSS/SCSS/Less, HTML, Markdown, dan YAML (mengikuti `.prettierrc`, opsional format-on-save). Language server terverifikasi SHA-256 sekali klik untuk YAML, Prisma, dan Dockerfile.

### Tema & Editor

<p align="center">
  <img src="docs/screenshots/light.jpg" alt="Tema terang" width="90%" />
</p>

- **8 tema WCAG AA**: Studio (Dark & Light), Aurora, Zen, Control Room, Antartika, Tuxedo, dan Kawanan, lengkap dengan maskot reaktif (Nozi).
- **Editor & Git**: Indent guides, bracket pair colors, Emmet, color picker, sticky scroll, pinned tabs, split terminal (`powershell.exe` ConPTY di Windows; POSIX PTY di macOS/Linux), preview PDF, hex viewer, multi-root `.code-workspace`, profil pengaturan, dan Workspace Trust.
- **Git**: Stash, fetch, merge/rebase/cherry-pick/revert dengan banner konflik, manajemen branch/tag, stage/revert per baris dari gutter, inline blame, commit graph, dan pesan commit AI (dengan filter otomatis untuk `.env`, secret, dan lockfile).

### Tool Developer Bawaan

- **Database**: PostgreSQL, MySQL/MariaDB, SQLite, MongoDB, dan Redis dengan edit tabel, eksekusi `.sql` (`Mod+Enter`), autocomplete skema, diagram ER, enkripsi password via OS keychain, dan peringatan query berisiko.
- **HTTP client**: File `.http`/`.rest`, environment, secret terenkripsi, impor/ekspor cURL, dan request builder.
- **Docker & `.env`**: Panel container/compose dan editor tabel `.env` dengan peringatan `.gitignore`.
- **Notebook, Browser & Remote SSH**: Jupyter `.ipynb` dengan kernel lokal, tab browser terisolasi untuk dev server lengkap dengan DevTools/preset perangkat, serta Remote SSH ringan untuk akses file dan terminal lewat konfigurasi `ssh` lokal.
- **Pembaruan**: Updater bawaan (**Settings → Check now**) mengunduh installer terverifikasi SHA-512 dari GitHub Releases (macOS, Windows, Linux AppImage; pengguna deb/rpm memperbarui via `apt`/`dnf`).

### Keterbatasan Saat Ini

- Belum mendukung remote daemon LSP penuh (akses berkas, pencarian, & Git via SSH sudah didukung; remote LSP daemon direncanakan di v3.0.0)
- Belum ada kolaborasi multiplayer real-time (direncanakan di v3.0.0; sinkronisasi pengaturan & skill terenkripsi via GitHub Gist / Private Git sudah tersedia)
- Binary macOS dan Windows belum di-sign (unsigned)
- Bahasa antarmuka baru tersedia dalam Bahasa Inggris dan Bahasa Indonesia
- API ekstensi masih parsial, sehingga sebagian ekstensi VS Code hanya berjalan sebagian

---

## Arsitektur

```mermaid
flowchart TD
    subgraph UI["Renderer Process (Electron + CodeMirror 6 + Zustand)"]
        Editor["CodeMirror 6 Editor & Tabs"]
        AgentUI["Agent Composer & Diff Cards"]
        TerminalUI["xterm.js Terminal"]
        ThemeEngine["Theme Engine"]
    end

    subgraph IPC["Whitelisted IPC Bridge (Context Isolation)"]
        Events["Agent Event Stream (JSON-RPC)"]
        FSBridge["File System & Diff Service"]
        PtyBridge["PTY Stream Bridge"]
    end

    subgraph Main["Node.js Main Process"]
        AgentRouter["Agent Router"]
        LSPManager["LSP Hub"]
        DAPManager["DAP Host"]
        CheckpointEngine["Checkpoint Engine"]
        ProcessTree["Process Tree Killer"]
    end

    subgraph Drivers["External Agents & Shell"]
        Claude["Claude Code (Stream-JSON)"]
        Codex["OpenAI Codex (JSON-RPC)"]
        Gemini["Google Gemini (ACP)"]
        Antigravity["Google Antigravity (agy CLI)"]
        NativePTY["ConPTY / node-pty"]
    end

    UI <--> IPC
    IPC <--> Main
    AgentRouter --> Claude
    AgentRouter --> Codex
    AgentRouter --> Gemini
    AgentRouter --> Antigravity
    Main --> NativePTY
    Main --> LSPManager
    Main --> DAPManager
```

---

## Unduh

Installer tersedia di halaman [Releases](https://github.com/Nozella-Alexiee/alexel-studio/releases/latest):

**macOS**
- Apple Silicon (`arm64`): [`Alexel-Studio-mac-arm64.dmg`](https://github.com/Nozella-Alexiee/alexel-studio/releases/latest/download/Alexel-Studio-mac-arm64.dmg)
- Intel (`x64`): [`Alexel-Studio-mac-x64.dmg`](https://github.com/Nozella-Alexiee/alexel-studio/releases/latest/download/Alexel-Studio-mac-x64.dmg)

```bash
# Hapus flag quarantine pada build macOS yang belum di-sign jika diblokir Gatekeeper
xattr -cr /Applications/Alexel\ Studio.app
```

**Windows**
- 64-bit (`x64`): [`Alexel-Studio-win-x64.exe`](https://github.com/Nozella-Alexiee/alexel-studio/releases/latest/download/Alexel-Studio-win-x64.exe)
- ARM64: [`Alexel-Studio-win-arm64.exe`](https://github.com/Nozella-Alexiee/alexel-studio/releases/latest/download/Alexel-Studio-win-arm64.exe)

**Linux**
- AppImage: [`Alexel-Studio-linux-x86_64.AppImage`](https://github.com/Nozella-Alexiee/alexel-studio/releases/latest/download/Alexel-Studio-linux-x86_64.AppImage)
- Debian / Ubuntu: [`Alexel-Studio-linux-amd64.deb`](https://github.com/Nozella-Alexiee/alexel-studio/releases/latest/download/Alexel-Studio-linux-amd64.deb)
- Fedora / RHEL: [`Alexel-Studio-linux-x86_64.rpm`](https://github.com/Nozella-Alexiee/alexel-studio/releases/latest/download/Alexel-Studio-linux-x86_64.rpm)

---

## Pintasan Keyboard

| Perintah | macOS | Windows / Linux |
|---|---|---|
| Command Palette | `⌘ ⇧ P` | `Ctrl + Shift + P` |
| Quick Open File | `⌘ P` | `Ctrl + P` |
| Buka / Tutup Panel AI Agent | `⌘ ⎋` | `Ctrl + Esc` |
| Edit AI Inline | `⌘ K` | `Ctrl + K` |
| Buka / Tutup Terminal | `Ctrl + \`` | `Ctrl + \`` |
| Mulai / Lanjutkan Debug | `F5` | `F5` |

---

## Build dari Source

Membutuhkan **Node.js** 20/22 LTS, **npm** 10+, **Python 3**, dan C++ build tools (untuk kompilasi `node-pty`).

```bash
git clone https://github.com/Nozella-Alexiee/alexel-studio.git
cd alexel-studio
npm install
npm run app
```

Build installer produksi:

```bash
npm run dist        # macOS (.dmg)
npm run dist:win    # Windows (.exe)
npm run dist:linux  # Linux (.AppImage / .deb / .rpm)
```

---

## Struktur Proyek

```text
alexel-studio/
├── build/          # Ikon aplikasi dan aset packaging
├── docs/           # Dokumentasi, spesifikasi protokol agent, dan screenshot
├── electron/       # Main process Electron (agents, DAP, LSP, PTY, git, runner)
├── public/         # Aset statis publik
├── scripts/        # Skrip bantu build dan rilis
├── site/           # Website produk (alexel-studio.netlify.app)
├── src/            # Renderer process (React 19, CodeMirror 6, Zustand)
├── package.json
└── vite.config.ts
```

---

## Lisensi

Dirilis di bawah [Lisensi MIT](LICENSE).

*Claude Code adalah merek dagang Anthropic PBC. ChatGPT dan Codex adalah merek dagang OpenAI. Gemini dan Antigravity adalah merek dagang Google LLC. Alexel Studio adalah proyek open-source independen dan tidak berafiliasi dengan Anthropic, OpenAI, maupun Google.*
