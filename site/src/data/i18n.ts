export type Lang = "en" | "id";

const EN = {
  // Navigation
  "nav.overview": "Overview",
  "nav.product": "Product",
  "nav.ecosystem": "Ecosystem",
  "nav.resources": "Resources",
  "nav.changelog": "Changelog",
  "nav.docs": "Docs",
  "nav.help": "Help",
  "nav.download": "Download",
  "nav.search": "Search",
  "nav.getApp": "Download",
  "nav.openPalette": "Open command palette",
  "nav.menu.workspace": "Workspace",
  "nav.menu.capabilities": "Capabilities",
  "nav.menu.release": "Release",
  "nav.menu.trust": "Trust",

  // Hero (Revealed smoothly on scroll past the cinematic AX splash)
  "hero.scrollCue": "Scroll",
  "hero.h1": "A local-first coding workspace for desktop",
  "hero.sub":
    "Edit, run, debug, query databases, and orchestrate Antigravity, Claude Code, Codex, or local Ollama directly on your machine with zero telemetry.",
  "hero.downloadFor": "Download for",
  "hero.tryLink": "Watch live tour",
  "hero.foot": "MIT open source · macOS, Windows, and Linux",
  "hero.spec1": "Zero Telemetry",
  "hero.spec2": "Native Keychain",
  "hero.spec3": "5 AI Drivers",
  "hero.spec4": "8 Adaptive Shells",
  "hero.spec5": "100% MIT",

  // Living Guided Tour
  "tour.label": "Interactive walkthrough",
  "tour.title": "See Alexel Studio in motion",
  "tour.sub": "Auto-playing tour demonstrating editing, diagnostics, execution, dev tools, Antigravity MCP, and Remote v4.",
  "tour.pause": "Pause tour",
  "tour.play": "Resume tour",

  // Act 2: Interactive Keycap Stage
  "stage.label": "Captured live from v5.5.1",
  "stage.title": "Driven by the keyboard. Built for depth.",
  "stage.sub": "Press a keycap below to switch live desktop captures, or click the frame to inspect full resolution.",
  "stage.zoom": "Inspect full screen",
  "stage.keysHint": "Keys 1–5",

  // Act 3: Asymmetric Spotlight Bento
  "bento.label": "Inside the workspace",
  "bento.title": "Everything essential, zero bloat",
  "bento.ai.title": "Unified multi-agent panel",
  "bento.ai.sub": "Run Antigravity, Claude Code, Codex, ACP, or offline Ollama with local MCP and git worktree test-gates.",
  "bento.ai.history": "History",
  "bento.ai.replay": "Replay",
  "bento.sandbox.title": "Try live code execution",
  "bento.sandbox.sub": "Edit prices, qty, or TAX_RATE — runs safely in-browser with zero eval.",
  "bento.sandbox.run": "Run",
  "bento.sandbox.clean": "0 errors",
  "bento.remote.title": "Remote v4 & Live Share",
  "bento.remote.sub": "Multiplexed daemon over SSH, WSL, or Docker plus WebRTC CRDT multiplayer.",
  "bento.git.title": "Pre-push secret guard",
  "bento.git.sub": "Files matching .env, private keys, or API tokens are caught and skipped automatically.",
  "bento.git.open": "Open commit message",
  "bento.git.push": "Push changes",
  "bento.git.scanning": "Scanning staged files for secrets…",
  "bento.git.reset": "Reset demo",

  // Act 3.5: 9-Card Kinetic Icon Grid ("More in the editor")
  "more.label": "More in the editor",
  "more.title": "Every detail responds",
  "more.sub": "Hover to animate. Click any card to launch a live interactive preview.",

  // Act 4: 8 Adaptive Designs Filmstrip
  "designs.label": "Eight adaptive designs",
  "designs.title": "Match your lighting and focus",
  "designs.sub": "Switch across eight WCAG AA shells tuned for daylight, twilight, and late-night coding.",

  // Privacy & Honest Status
  "priv.label": "Privacy",
  "priv.title": "Code stays on your machine",
  "priv.link": "Security policy",
  "priv.c1.t": "No account required",
  "priv.c1.d": "Open the installer and start working immediately. Zero login walls.",
  "priv.c2.t": "No tracking",
  "priv.c2.d": "No analytics beacons, usage telemetry, or background crash uploads.",
  "priv.c3.t": "Offline capable",
  "priv.c3.d": "Editor, terminal, Git, databases, Docker, notebooks, and Ollama work offline.",
  "priv.c4.t": "MIT licensed",
  "priv.c4.d": "Every line of Electron main code, sandbox policy, and CI workflow is public.",
  "status.now": "Available in v5.5.2",
  "status.wip": "Known limitations",

  // Founder
  "founder.label": "About the author",
  "founder.role": "Software Engineering Student (XII RPL) · Gresik, Indonesia · @Nozella-Alexiee",
  "founder.bio":
    "Alexel Studio is built independently in Indonesia to replace the clutter of running six separate developer tools at once. Released 100% open source under MIT.",
  "founder.site": "nozel.my.id",
  "founder.gh": "GitHub repository",

  // FAQ & Closing CTA
  "faq.title": "Frequently asked questions",
  "cta.label": "Ready in 30 seconds",
  "cta.title": "Build locally. Ship without noise.",
  "cta.sub":
    "Free forever under MIT. Download the native installer for your machine or explore the guides.",
  "cta.helpBtn": "Help & feature guides",

  // Download Page
  "dl.label": "Download",
  "dl.title": "Get Alexel Studio",
  "dl.sub": "Direct desktop installers hosted on GitHub Releases with published SHA-256 checksums.",
  "dl.detected": "Recommended for your device",
  "dl.btn": "Download",
  "dl.copySha": "Copy SHA-256",
  "dl.verifySha": "Verify SHA-256",
  "dl.yourOs": "Current OS",
  "dl.guideTitle": "First launch and SHA-256 verification",
  "dl.allReleases": "All releases on GitHub",

  // Ecosystem Page
  "eco.label": "Ecosystem",
  "eco.title": "Extensions, MCP, and AI agents",
  "eco.sub":
    "Install packages from Open VSX or offline .vsix files, connect Streamable HTTP MCP servers, and bring Antigravity, Claude Code, Codex, ACP, or local Ollama.",
  "eco.searchPlaceholder": "Search agents, MCP servers, or extensions",
  "eco.empty": "No matching entries.",
  "eco.copyUri": "Copy URI",

  // Changelog Page
  "cl.label": "Updates",
  "cl.title": "Changelog",
  "cl.sub": "Release notes synced directly from CHANGELOG.md.",

  // Docs Page
  "docs.label": "Documentation",
  "docs.filter": "Filter docs",
  "docs.onPage": "On this page",
  "docs.prev": "Previous",
  "docs.next": "Next",

  // Help Center & Bug Report
  "help.label": "Help Center",
  "help.title": "Guides, feature walkthroughs & bug reports",
  "help.sub":
    "Learn how to get the most out of Alexel Studio v5.5.2 or report a bug directly to the developer.",
  "help.jumpReport": "Report a bug",
  "help.openDocs": "Technical docs",
  "help.searchPlaceholder": "Search guides, shortcuts, Antigravity, MCP, or fixes…",
  "help.guidesTitle": "Step-by-step feature guides",
  "help.empty": "No matching guides. Try another keyword or submit a question below.",
  "help.readDoc": "Open in Docs",
  "help.copyCmd": "Copy",
  "help.report.label": "Support & Bug Report",
  "help.report.title": "Found a bug or stuck on something?",
  "help.report.sub":
    "Fill out the form below — your report goes directly to nongzel52@gmail.com with your device context included.",
  "help.report.directLabel": "Direct developer email",
  "help.report.tipsTitle": "What helps us fix issues faster",
  "help.report.cat": "Issue category",
  "help.report.name": "Your name",
  "help.report.email": "Reply email",
  "help.report.env": "OS & app version",
  "help.report.summary": "Short title",
  "help.report.details": "Describe the issue & steps to reproduce",
  "help.report.submit": "Send report to developer",
  "help.report.sending": "Sending report…",
  "help.report.sentTitle": "Report sent to nongzel52@gmail.com",
  "help.report.sentBody":
    "Thank you! We received your report and will follow up to your reply email if needed.",
  "help.report.sendAnother": "Send another report",
  "help.report.fallbackMail": "Open in Email App",
  "help.report.copyReport": "Copy report text",
  "help.report.ghIssue": "Open GitHub Issue",

  // Footer
  "footer.desc": "Local-first desktop IDE for macOS, Windows, and Linux. MIT licensed.",
  "footer.platform": "Product",
  "footer.engineering": "Resources",
  "footer.connect": "Connect",
  "footer.bottomLeft": "© 2026 Alexel Studio · Made in Gresik, Indonesia",
  "footer.bottomRight": "Zero telemetry · MIT License",

  // Command Palette
  "cmd.placeholder": "Jump to a page, keycap view, installer, or language…",
  "cmd.empty": "No matching commands.",
} as const;

export type TranslationKey = keyof typeof EN;

const ID: Record<TranslationKey, string> = {
  // Navigation
  "nav.overview": "Ikhtisar",
  "nav.product": "Produk",
  "nav.ecosystem": "Ekosistem",
  "nav.resources": "Sumber daya",
  "nav.changelog": "Changelog",
  "nav.docs": "Dokumen",
  "nav.help": "Bantuan",
  "nav.download": "Unduh",
  "nav.search": "Cari",
  "nav.getApp": "Unduh",
  "nav.openPalette": "Buka command palette",
  "nav.menu.workspace": "Ruang kerja",
  "nav.menu.capabilities": "Fitur utama",
  "nav.menu.release": "Rilis",
  "nav.menu.trust": "Keamanan",

  // Hero
  "hero.scrollCue": "Gulir",
  "hero.h1": "Ruang kerja koding lokal untuk desktop",
  "hero.sub":
    "Tulis, jalankan, debug, cek database, dan orkestrasi Antigravity, Claude Code, Codex, atau Ollama lokal langsung di perangkat Anda tanpa telemetri.",
  "hero.downloadFor": "Unduh untuk",
  "hero.tryLink": "Lihat tur hidup",
  "hero.foot": "Open source MIT · macOS, Windows, dan Linux",
  "hero.spec1": "Nol Telemetri",
  "hero.spec2": "Keychain OS",
  "hero.spec3": "5 Driver AI",
  "hero.spec4": "8 Shell Adaptif",
  "hero.spec5": "100% MIT",

  // Living Guided Tour
  "tour.label": "Tur interaktif",
  "tour.title": "Lihat Alexel Studio bekerja",
  "tour.sub": "Tur otomatis yang memperagakan editor, diagnostik, eksekusi, alat dev, MCP Antigravity, dan Remote v4.",
  "tour.pause": "Jeda tur",
  "tour.play": "Lanjutkan tur",

  // Act 2: Interactive Keycap Stage
  "stage.label": "Tangkapan langsung v5.5.1",
  "stage.title": "Digerakkan keyboard. Dirancang mendalam.",
  "stage.sub": "Klik keycap di bawah untuk mengganti tangkapan desktop nyata, atau klik layar untuk resolusi penuh.",
  "stage.zoom": "Lihat layar penuh",
  "stage.keysHint": "Tombol 1–5",

  // Act 3: Asymmetric Spotlight Bento
  "bento.label": "Di dalam ruang kerja",
  "bento.title": "Semua inti yang penting, tanpa beban",
  "bento.ai.title": "Panel multi-agen terpadu",
  "bento.ai.sub": "Jalankan Antigravity, Claude Code, Codex, ACP, atau Ollama offline dengan MCP lokal dan git worktree test-gate.",
  "bento.ai.history": "Riwayat",
  "bento.ai.replay": "Putar ulang",
  "bento.sandbox.title": "Coba eksekusi kode langsung",
  "bento.sandbox.sub": "Ubah harga, jumlah, atau TAX_RATE — berjalan aman di browser tanpa eval.",
  "bento.sandbox.run": "Jalankan",
  "bento.sandbox.clean": "0 galat",
  "bento.remote.title": "Remote v4 & Live Share",
  "bento.remote.sub": "Daemon multiplexed via SSH, WSL, atau Docker plus kolaborasi WebRTC CRDT.",
  "bento.git.title": "Penjaga rahasia sebelum push",
  "bento.git.sub": "Berkas mirip .env, private key, atau API token otomatis ditangkap dan dilewati.",
  "bento.git.open": "Tulis pesan commit",
  "bento.git.push": "Push perubahan",
  "bento.git.scanning": "Memindai rahasia di berkas staged…",
  "bento.git.reset": "Ulangi demo",

  // Act 3.5: 9-Card Kinetic Icon Grid ("More in the editor")
  "more.label": "Lebih banyak di editor",
  "more.title": "Setiap detail ikut bergerak",
  "more.sub": "Arahkan kursor untuk melihat animasi. Klik kartu mana saja untuk membuka demo interaktif.",

  // Act 4: 8 Adaptive Designs Filmstrip
  "designs.label": "Delapan desain adaptif",
  "designs.title": "Selaraskan pencahayaan & fokus",
  "designs.sub": "Berpindah antar delapan shell WCAG AA dalam Bahasa Indonesia dan Inggris.",

  // Privacy & Honest Status
  "priv.label": "Privasi",
  "priv.title": "Kode tetap berada di perangkat Anda",
  "priv.link": "Kebijakan keamanan",
  "priv.c1.t": "Tanpa akun",
  "priv.c1.d": "Buka installer dan langsung mulai bekerja. Tanpa tembok login.",
  "priv.c2.t": "Tanpa pelacakan",
  "priv.c2.d": "Tidak ada analitik, telemetri penggunaan, atau unggahan crash otomatis.",
  "priv.c3.t": "Siap offline",
  "priv.c3.d": "Editor, terminal, Git, database, Docker, notebook, dan Ollama berjalan offline.",
  "priv.c4.t": "Lisensi MIT",
  "priv.c4.d": "Seluruh kode Electron, aturan sandbox, dan workflow rilis terbuka di GitHub.",
  "status.now": "Tersedia di v5.5.2",
  "status.wip": "Keterbatasan saat ini",

  // Founder
  "founder.label": "Tentang pembuat",
  "founder.role": "Pelajar RPL (XII RPL) · Gresik, Indonesia · @Nozella-Alexiee",
  "founder.bio":
    "Alexel Studio dibuat secara independen di Indonesia untuk menyederhanakan kebiasaan membuka enam aplikasi developer sekaligus. Dirilis 100% open source berlisensi MIT.",
  "founder.site": "nozel.my.id",
  "founder.gh": "Repositori GitHub",

  // FAQ & Closing CTA
  "faq.title": "Pertanyaan yang sering diajukan",
  "cta.label": "Siap dalam 30 detik",
  "cta.title": "Ngoding lokal. Rilis tanpa gangguan.",
  "cta.sub":
    "Gratis selamanya berlisensi MIT. Unduh installer native untuk perangkat Anda atau pelajari panduannya.",
  "cta.helpBtn": "Panduan & bantuan",

  // Download Page
  "dl.label": "Unduh",
  "dl.title": "Unduh Alexel Studio",
  "dl.sub": "Installer desktop langsung dari GitHub Releases lengkap dengan checksum SHA-256 resmi.",
  "dl.detected": "Direkomendasikan untuk perangkat Anda",
  "dl.btn": "Unduh",
  "dl.copySha": "Salin SHA-256",
  "dl.verifySha": "Verifikasi SHA-256",
  "dl.yourOs": "OS saat ini",
  "dl.guideTitle": "Buka pertama kali dan verifikasi SHA-256",
  "dl.allReleases": "Semua rilis di GitHub",

  // Ecosystem Page
  "eco.label": "Ekosistem",
  "eco.title": "Ekstensi, MCP, dan agen AI",
  "eco.sub":
    "Pasang paket dari Open VSX atau berkas .vsix offline, sambungkan server MCP Streamable HTTP, dan gunakan Antigravity, Claude Code, Codex, ACP, atau Ollama lokal.",
  "eco.searchPlaceholder": "Cari agen, server MCP, atau ekstensi",
  "eco.empty": "Tidak ada item yang cocok.",
  "eco.copyUri": "Salin URI",

  // Changelog Page
  "cl.label": "Pembaruan",
  "cl.title": "Changelog",
  "cl.sub": "Catatan rilis disinkronkan langsung dari CHANGELOG.md.",

  // Docs Page
  "docs.label": "Dokumentasi",
  "docs.filter": "Cari dokumen",
  "docs.onPage": "Di halaman ini",
  "docs.prev": "Sebelumnya",
  "docs.next": "Berikutnya",

  // Help Center & Bug Report
  "help.label": "Pusat Bantuan",
  "help.title": "Panduan lengkap, cara pakai fitur & lapor kendala",
  "help.sub":
    "Pelajari cara memakai seluruh fitur Alexel Studio v5.5.2 atau laporkan bug dan kendala langsung ke pengembang.",
  "help.jumpReport": "Lapor bug / kendala",
  "help.openDocs": "Dokumentasi teknis",
  "help.searchPlaceholder": "Cari panduan, pintasan, Antigravity, MCP, atau solusi…",
  "help.guidesTitle": "Panduan lengkap & cara pakai fitur",
  "help.empty": "Panduan tidak ditemukan. Coba kata kunci lain atau kirim pertanyaan di bawah.",
  "help.readDoc": "Buka di Dokumen",
  "help.copyCmd": "Salin",
  "help.report.label": "Dukungan & Lapor Kendala",
  "help.report.title": "Menemukan bug atau mengalami kendala?",
  "help.report.sub":
    "Isi formulir di bawah — laporan langsung terkirim ke nongzel52@gmail.com lengkap dengan info perangkat Anda.",
  "help.report.directLabel": "Email langsung pengembang",
  "help.report.tipsTitle": "Info yang membantu perbaikan lebih cepat",
  "help.report.cat": "Kategori kendala",
  "help.report.name": "Nama Anda",
  "help.report.email": "Email balasan",
  "help.report.env": "OS & versi aplikasi",
  "help.report.summary": "Judul ringkas",
  "help.report.details": "Jelaskan kendala & langkah reproduksi",
  "help.report.submit": "Kirim laporan ke email",
  "help.report.sending": "Mengirim laporan…",
  "help.report.sentTitle": "Laporan terkirim ke nongzel52@gmail.com",
  "help.report.sentBody":
    "Terima kasih! Laporan Anda telah diteruskan ke pengembang dan akan dibalas ke email Anda bila diperlukan.",
  "help.report.sendAnother": "Kirim laporan lain",
  "help.report.fallbackMail": "Buka di Aplikasi Email",
  "help.report.copyReport": "Salin teks laporan",
  "help.report.ghIssue": "Buka GitHub Issue",

  // Footer
  "footer.desc": "IDE desktop lokal-pertama untuk macOS, Windows, dan Linux. Berlisensi MIT.",
  "footer.platform": "Produk",
  "footer.engineering": "Sumber daya",
  "footer.connect": "Terhubung",
  "footer.bottomLeft": "© 2026 Alexel Studio · Dibuat di Gresik, Indonesia",
  "footer.bottomRight": "Nol telemetri · Lisensi MIT",

  // Command Palette
  "cmd.placeholder": "Lompat ke halaman, tampilan keycap, installer, atau bahasa…",
  "cmd.empty": "Tidak ada perintah yang cocok.",
};

export const DICTIONARIES: Record<Lang, Record<TranslationKey, string>> = {
  en: EN,
  id: ID,
};

export function detectInitialLang(): Lang {
  try {
    const saved = localStorage.getItem("alexel.lang");
    if (saved === "en" || saved === "id") return saved;
  } catch {
    // Ignore storage restrictions
  }
  if (typeof navigator !== "undefined" && /^id\b/i.test(navigator.language)) {
    return "id";
  }
  return "en";
}
