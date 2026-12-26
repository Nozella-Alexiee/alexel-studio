export type Lang = "en" | "id";

const EN = {
  // Navigation
  "nav.overview": "Overview",
  "nav.features": "Features",
  "nav.ecosystem": "Ecosystem",
  "nav.changelog": "Changelog",
  "nav.docs": "Docs",
  "nav.help": "Help",
  "nav.download": "Download",
  "nav.openPalette": "Command palette",

  // Hero
  "hero.scrollCue": "Scroll",
  "hero.h1": "The local-first IDE that replaces six apps.",
  "hero.sub":
    "Edit, run, debug, query databases, test APIs, and extend with sandboxed Open VSX / .vsix packages and decoupled MCP servers — with zero telemetry.",
  "hero.downloadFor": "Download for",
  "hero.tryLink": "Try interactive workbench",
  "hero.meta": "MIT open source · SHA-256 verified · macOS, Windows & Linux",

  // Consolidation
  "consol.eyebrow": "Consolidation",
  "consol.h2": "One fast shell instead of six open windows.",
  "consol.lead":
    "Select any standalone tool below to see the exact local subsystem that replaces it inside Alexel Studio.",

  // Workbench
  "wb.eyebrow": "Interactive workbench",
  "wb.h2": "Test-drive the IDE right in your browser.",
  "wb.lead":
    "Toggle Peek Definition, rename linked JSX tags atomically, resolve a 3-way Git merge conflict, run terminal commands, mask Keychain secrets, or inspect Open VSX, MCP, and all eight shells.",

  // Capabilities Bento
  "bento.eyebrow": "Capabilities",
  "bento.h2": "Engineered for depth, not gimmicks.",
  "bento.lead":
    "Every component works offline, avoids cloud sign-in walls, and shares one keyboard-first command model.",

  // Privacy, Honest Ledger & Author
  "priv.eyebrow": "Privacy & transparency",
  "priv.h2": "Code stays on your machine.",
  "priv.c1.t": "No account required",
  "priv.c1.d": "Open the installer and start working immediately. Zero login walls.",
  "priv.c2.t": "Zero tracking",
  "priv.c2.d": "No analytics beacons, usage telemetry, or background crash uploads.",
  "priv.c3.t": "Offline capable",
  "priv.c3.d": "Editor, terminal, Git, SQL, Docker, notebooks, and .vsix extensions run offline.",
  "priv.c4.t": "MIT licensed",
  "priv.c4.d": "Every Electron main file, sandbox rule, and release workflow is public.",
  "status.now": "Shipped in v5.6.1",
  "status.wip": "Honest limitations",

  // Author
  "author.eyebrow": "Independent open source",
  "author.credit": "Built by Alexander",
  "author.location": "Gresik, Indonesia",
  "author.site": "nozel.my.id",
  "author.gh": "GitHub",

  // FAQ & Closing
  "faq.eyebrow": "FAQ",
  "faq.h2": "Frequently asked questions",
  "cta.eyebrow": "Ready in 30 seconds",
  "cta.h2": "Build locally. Ship without noise.",
  "cta.sub": "Free forever under MIT. Download the verified installer for your machine or inspect the docs.",
  "cta.docs": "Read documentation",

  // Download Page
  "dl.eyebrow": "Download",
  "dl.title": "Get Alexel Studio",
  "dl.sub": "Direct desktop installers hosted on GitHub Releases with published SHA-256 checksums.",
  "dl.rec": "Recommended",
  "dl.btn": "Download",
  "dl.verifySha": "Verify SHA-256",
  "dl.copySha": "Copy checksum",
  "dl.allReleases": "All releases on GitHub",

  // Ecosystem Page
  "eco.eyebrow": "Ecosystem",
  "eco.title": "Extensions, MCP & open bridges",
  "eco.sub":
    "Extend Alexel Studio with sandboxed Open VSX / offline .vsix packages, Streamable HTTP MCP servers, and the optional ~/.claude/ide WebSocket bridge.",
  "eco.searchPlaceholder": "Filter extensions, MCP servers, or bridges...",
  "eco.empty": "No matching entries.",
  "eco.copyUri": "Copy path",

  // Docs Page
  "docs.eyebrow": "Documentation",
  "docs.title": "Guides & reference",
  "docs.sub": "Installing, keyboard shortcuts, built-in developer tools, Open VSX host, and security boundaries.",
  "docs.prev": "Previous",
  "docs.next": "Next",

  // Changelog Page
  "cl.eyebrow": "Changelog",
  "cl.title": "Release history",
  "cl.sub": "Every desktop release shipped for Alexel Studio.",

  // Help Center
  "help.eyebrow": "Help Center",
  "help.title": "Troubleshooting & guides",
  "help.sub": "Fast answers for SHA-256 verification, macOS unsigned warnings, Open VSX / .vsix, and decoupled MCP setup.",
  "help.searchPlaceholder": "Filter guides (e.g. SHA-256, vsix, xattr, mcp)...",
  "help.empty": "No matching guides. Try another keyword or submit a report below.",
  "help.readDoc": "Open in Docs",
  "help.copyCmd": "Copy",
  "help.report.eyebrow": "Support & Bug Report",
  "help.report.title": "Found a bug or stuck?",
  "help.report.sub": "Send a report straight to nongzel52@gmail.com with your OS and version context included.",
  "help.report.directLabel": "Direct developer email",
  "help.report.cat": "Category",
  "help.report.name": "Your name",
  "help.report.email": "Reply email",
  "help.report.env": "OS & app version",
  "help.report.summary": "Short title",
  "help.report.details": "Describe the issue & steps to reproduce",
  "help.report.submit": "Send report to developer",
  "help.report.sending": "Sending report…",
  "help.report.sentTitle": "Report sent to nongzel52@gmail.com",
  "help.report.sentBody": "Thank you! Your report has been forwarded and we will reply if follow-up is needed.",
  "help.report.sendAnother": "Send another report",
  "help.report.fallbackMail": "Open in Email App",
  "help.report.copyReport": "Copy report text",
  "help.report.ghIssue": "Open GitHub Issue",

  // Footer
  "footer.desc": "Local-first desktop IDE for macOS, Windows, and Linux. MIT licensed.",
  "footer.product": "Product",
  "footer.resources": "Resources",
  "footer.openSource": "Open source",
  "footer.bottomLeft": "© 2026 Alexel Studio · Built by Alexander",
  "footer.bottomRight": "v5.6.1 · MIT · Zero telemetry",

  // Command Palette
  "cmd.placeholder": "Jump to page, workbench mode, or theme...",
  "cmd.empty": "No matching commands.",
} as const;

export type TranslationKey = keyof typeof EN;

const ID: Record<TranslationKey, string> = {
  // Navigation
  "nav.overview": "Ikhtisar",
  "nav.features": "Fitur",
  "nav.ecosystem": "Ekosistem",
  "nav.changelog": "Changelog",
  "nav.docs": "Dokumen",
  "nav.help": "Bantuan",
  "nav.download": "Unduh",
  "nav.openPalette": "Command palette",

  // Hero
  "hero.scrollCue": "Gulir",
  "hero.h1": "IDE lokal-pertama pengganti enam aplikasi.",
  "hero.sub":
    "Edit, jalankan, debug, query database, uji API, dan perluas dengan paket Open VSX / .vsix ter-sandbox serta server MCP terpisah — tanpa telemetri.",
  "hero.downloadFor": "Unduh untuk",
  "hero.tryLink": "Coba workbench interaktif",
  "hero.meta": "Open source MIT · Terverifikasi SHA-256 · macOS, Windows & Linux",

  // Consolidation
  "consol.eyebrow": "Konsolidasi",
  "consol.h2": "Satu shell cepat alih-alih enam jendela terbuka.",
  "consol.lead":
    "Pilih aplikasi mandiri di bawah ini untuk melihat subsistem lokal yang menggantikannya di dalam Alexel Studio.",

  // Workbench
  "wb.eyebrow": "Workbench interaktif",
  "wb.h2": "Coba langsung IDE di dalam browser Anda.",
  "wb.lead":
    "Uji Peek Definition, ganti nama tag JSX secara atomik, selesaikan konflik merge Git 3-arah, jalankan perintah terminal, buka rahasia Keychain, atau jelajahi Open VSX, MCP, dan delapan shell.",

  // Capabilities Bento
  "bento.eyebrow": "Kapabilitas",
  "bento.h2": "Dirancang mendalam, bukan sekadar gimik.",
  "bento.lead":
    "Setiap komponen bekerja offline, bebas tembok login cloud, dan berbagi satu model perintah berbasis keyboard.",

  // Privacy, Honest Ledger & Author
  "priv.eyebrow": "Privasi & transparansi",
  "priv.h2": "Kode tetap berada di perangkat Anda.",
  "priv.c1.t": "Tanpa akun",
  "priv.c1.d": "Buka installer dan langsung mulai bekerja. Nol tembok login.",
  "priv.c2.t": "Nol pelacakan",
  "priv.c2.d": "Tidak ada beacon analitik, telemetri penggunaan, atau unggahan crash otomatis.",
  "priv.c3.t": "Siap offline",
  "priv.c3.d": "Editor, terminal, Git, SQL, Docker, notebook, dan ekstensi .vsix berjalan offline.",
  "priv.c4.t": "Lisensi MIT",
  "priv.c4.d": "Seluruh kode Electron, aturan sandbox, dan workflow rilis terbuka di publik.",
  "status.now": "Tersedia di v5.6.1",
  "status.wip": "Keterbatasan jujur",

  // Author
  "author.eyebrow": "Open source independen",
  "author.credit": "Built by Alexander",
  "author.location": "Gresik, Indonesia",
  "author.site": "nozel.my.id",
  "author.gh": "GitHub",

  // FAQ & Closing
  "faq.eyebrow": "FAQ",
  "faq.h2": "Pertanyaan yang sering diajukan",
  "cta.eyebrow": "Siap dalam 30 detik",
  "cta.h2": "Bangun lokal. Rilis tanpa gangguan.",
  "cta.sub": "Gratis selamanya berlisensi MIT. Unduh installer terverifikasi untuk perangkat Anda atau baca dokumentasi.",
  "cta.docs": "Baca dokumentasi",

  // Download Page
  "dl.eyebrow": "Unduh",
  "dl.title": "Unduh Alexel Studio",
  "dl.sub": "Installer desktop langsung dari GitHub Releases lengkap dengan checksum SHA-256 resmi.",
  "dl.rec": "Direkomendasikan",
  "dl.btn": "Unduh",
  "dl.verifySha": "Verifikasi SHA-256",
  "dl.copySha": "Salin checksum",
  "dl.allReleases": "Semua rilis di GitHub",

  // Ecosystem Page
  "eco.eyebrow": "Ekosistem",
  "eco.title": "Ekstensi, MCP & jembatan terbuka",
  "eco.sub":
    "Perluas Alexel Studio dengan paket Open VSX / .vsix offline ter-sandbox, server MCP Streamable HTTP, dan jembatan WebSocket ~/.claude/ide opsional.",
  "eco.searchPlaceholder": "Cari ekstensi, server MCP, atau jembatan...",
  "eco.empty": "Tidak ada item yang cocok.",
  "eco.copyUri": "Salin jalur",

  // Docs Page
  "docs.eyebrow": "Dokumentasi",
  "docs.title": "Panduan & referensi",
  "docs.sub": "Instalasi, pintasan keyboard, alat developer bawaan, host Open VSX, dan batas keamanan.",
  "docs.prev": "Sebelumnya",
  "docs.next": "Berikutnya",

  // Changelog Page
  "cl.eyebrow": "Changelog",
  "cl.title": "Riwayat rilis",
  "cl.sub": "Seluruh rilis desktop yang telah diterbitkan untuk Alexel Studio.",

  // Help Center
  "help.eyebrow": "Pusat Bantuan",
  "help.title": "Solusi kendala & panduan",
  "help.sub": "Jawaban cepat untuk verifikasi SHA-256, peringatan unsigned macOS, Open VSX / .vsix, dan MCP terpisah.",
  "help.searchPlaceholder": "Cari panduan (mis. SHA-256, vsix, xattr, mcp)...",
  "help.empty": "Panduan tidak ditemukan. Coba kata kunci lain atau kirim laporan di bawah.",
  "help.readDoc": "Buka di Dokumen",
  "help.copyCmd": "Salin",
  "help.report.eyebrow": "Dukungan & Lapor Bug",
  "help.report.title": "Menemukan bug atau terkendala?",
  "help.report.sub": "Kirim laporan langsung ke nongzel52@gmail.com lengkap dengan info OS dan versi aplikasi.",
  "help.report.directLabel": "Email langsung pengembang",
  "help.report.cat": "Kategori",
  "help.report.name": "Nama Anda",
  "help.report.email": "Email balasan",
  "help.report.env": "OS & versi aplikasi",
  "help.report.summary": "Judul ringkas",
  "help.report.details": "Jelaskan kendala & langkah reproduksi",
  "help.report.submit": "Kirim laporan ke pengembang",
  "help.report.sending": "Mengirim laporan…",
  "help.report.sentTitle": "Laporan terkirim ke nongzel52@gmail.com",
  "help.report.sentBody": "Terima kasih! Laporan Anda telah diteruskan dan akan dibalas bila diperlukan.",
  "help.report.sendAnother": "Kirim laporan lain",
  "help.report.fallbackMail": "Buka di Aplikasi Email",
  "help.report.copyReport": "Salin teks laporan",
  "help.report.ghIssue": "Buka GitHub Issue",

  // Footer
  "footer.desc": "IDE desktop lokal-pertama untuk macOS, Windows, dan Linux. Berlisensi MIT.",
  "footer.product": "Produk",
  "footer.resources": "Sumber daya",
  "footer.openSource": "Open source",
  "footer.bottomLeft": "© 2026 Alexel Studio · Built by Alexander",
  "footer.bottomRight": "v5.6.1 · MIT · Nol telemetri",

  // Command Palette
  "cmd.placeholder": "Lompat ke halaman, mode workbench, atau tema...",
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
