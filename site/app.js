(() => {
  document.documentElement.classList.add("js");
  const REPO = "https://github.com/Nozella-Alexiee/alexel-studio";
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  let lang = "en";
  try { lang = localStorage.getItem("alexel.lang") || ""; } catch {}
  if (lang !== "en" && lang !== "id") lang = (navigator.language || "").toLowerCase().startsWith("id") ? "id" : "en";
  const T = (en, id) => (lang === "id" ? id : en);
  const esc = (s) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
  const wait = (ms) => new Promise((r) => setTimeout(r, reduce ? 0 : ms));

  /* bahasa: data-en / data-id, plus bagian dinamis yang dirender ulang */
  const rerender = [];
  const SQUIG = '<svg viewBox="0 0 100 12" preserveAspectRatio="none" aria-hidden="true"><path d="M2 8c10-6 18 4 28-1s18-5 28 0 18 4 28-1 10-3 12-2"/></svg>';
  function applyLang() {
    document.documentElement.lang = lang;
    for (const el of $$("[data-en]")) el.textContent = el.dataset[lang] ?? el.dataset.en;
    $("#h1").innerHTML = T(`The code editor that works <span class="squig">with${SQUIG}</span> you.`, `Editor kode yang bekerja <span class="squig">bersama${SQUIG}</span> Anda.`);
    for (const b of $$(".lang button")) b.setAttribute("aria-pressed", String(b.dataset.lang === lang));
    rerender.forEach((f) => f());
  }
  $$(".lang button").forEach((b) => b.addEventListener("click", () => { lang = b.dataset.lang; try { localStorage.setItem("alexel.lang", lang); } catch {} applyLang(); }));

  /* nav scroll + mobile drawer */
  const nav = $("#nav"), menuBtn = $("#menuBtn"), mobDrawer = $("#mobDrawer");
  addEventListener("scroll", () => nav.classList.toggle("scrolled", scrollY > 10), { passive: true });
  const closeDrawer = () => { mobDrawer.classList.remove("open"); mobDrawer.setAttribute("aria-hidden", "true"); menuBtn.setAttribute("aria-expanded", "false"); };
  menuBtn.addEventListener("click", () => {
    const next = !mobDrawer.classList.contains("open");
    mobDrawer.classList.toggle("open", next);
    mobDrawer.setAttribute("aria-hidden", String(!next));
    menuBtn.setAttribute("aria-expanded", String(next));
  });
  $$("a", mobDrawer).forEach((a) => a.addEventListener("click", closeDrawer));
  addEventListener("keydown", (e) => { if (e.key === "Escape") closeDrawer(); });
  addEventListener("resize", () => { if (innerWidth > 1040 && mobDrawer.classList.contains("open")) closeDrawer(); });

  /* scroll reveal */
  const reveals = $$(".reveal");
  if (reduce || !("IntersectionObserver" in window)) {
    reveals.forEach((el) => el.classList.add("in"));
  } else {
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) { if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); } }
    }, { threshold: 0.08, rootMargin: "0px 0px -30px 0px" });
    reveals.forEach((el) => io.observe(el));
  }

  /* salju */
  const cv = $("#snow"), cx = cv.getContext("2d");
  let flakes = [], W = 0, H = 0, running = !reduce && !document.hidden;
  const dpr = Math.min(2, devicePixelRatio || 1);
  const size = () => { W = cv.width = document.documentElement.clientWidth * dpr; H = cv.height = innerHeight * dpr; };
  size(); addEventListener("resize", size);
  for (let i = 0; i < Math.min(70, Math.round(innerWidth / 18)); i++) flakes.push({ x: Math.random(), y: Math.random(), r: 1 + Math.random() * 2.6, s: 0.15 + Math.random() * 0.5, w: Math.random() * 6.28 });
  function snow() {
    if (!running) return;
    cx.clearRect(0, 0, W, H);
    for (const f of flakes) {
      f.y += f.s / 600; f.w += 0.01;
      if (f.y > 1.02) { if (f.tmp) { f.dead = 1; continue; } f.y = -0.02; f.x = Math.random(); }
      cx.fillStyle = f.tmp ? f.c : "rgba(108,150,200,.35)";
      cx.beginPath(); cx.arc((f.x + Math.sin(f.w) * 0.01) * W, f.y * H, f.r * dpr, 0, 6.28); cx.fill();
      if (f.tmp) f.s += 0.06;
    }
    flakes = flakes.filter((f) => !f.dead);
    requestAnimationFrame(snow);
  }
  document.addEventListener("visibilitychange", () => { const was = running; running = !reduce && !document.hidden; if (running && !was) snow(); });
  if (running) snow();

  /* Pure Minimalist Code Editor Floating Vector Motion Engine */
  const hmArc = $("#hmArc"), hmArcLen = hmArc.getTotalLength();
  const hmSignal = $("#hmSignal"), hmHalo = $("#hmHalo"), hmCore = $("#hmCore");
  const hmEdFile = $("#hmEdFile"), hmEdTab2 = $("#hmEdTab2"), hmEdStatus = $("#hmEdStatus"), hmEdPos = $("#hmEdPos"), hmLines = $("#hmLines"), hmCaret = $("#hmCaret"), hmActiveLn = $("#hmActiveLn");
  const hmKeycap = $("#hmKeycap"), hmKeyLbl = $("#hmKeyLbl"), hmKeyRing = $("#hmKeyRing");
  const hmRTitle = $("#hmRTitle"), hmRMeta = $("#hmRMeta");
  const hmSBox = $("#hmSBox"), hmSDot = $("#hmSDot"), hmSCheck = $("#hmSCheck"), hmSHead = $("#hmSHead"), hmSSub = $("#hmSSub");
  const hmFBtn = $("#hmFBtn"), hmFTxt = $("#hmFTxt");
  const hmDots = [$("#hmDot0"), $("#hmDot1"), $("#hmDot2")];
  const hmViews = { run: $("#hmViewRun"), lsp: $("#hmViewLsp"), git: $("#hmViewGit") };

  const HM_MODES = [
    {
      file: "main.ts", tab2: "utils.ts", key: "⌘↵", view: "run", color: "#1f9d6b",
      edStatus: ["TypeScript · LSP", "TypeScript · LSP"], pos: "Ln 4, Col 22",
      rTitle: ["TERMINAL", "TERMINAL"], rMeta: "zsh",
      badge: ["0 ERRORS", "0 ERROR"],
      subIdle: ["Press ⌘↵ to run file", "Tekan ⌘↵ untuk jalankan"],
      subDone: ["Built & running · 14 ms", "Berjalan mulus · 14 ms"],
      footIdle: ["Local-First IDE", "IDE Local-First"],
      footDone: ["Zero Telemetry", "Tanpa Telemetri"],
      lines: [
        [["#2f86c9", "import"], ["#13213d", " { serve } from './io'"]],
        [["#2f86c9", "const"], ["#13213d", " app = createApp();"]],
        [["#13213d", "app.get("], ["#1f9d6b", "'/health'"], ["#13213d", ", ok);"]],
        [["#2f86c9", "serve"], ["#13213d", "(app, { port: "], ["#e0721a", "3000"], ["#13213d", " });"]],
        [["#64748b", "// ready in 14 ms"]],
      ],
    },
    {
      file: "parser.rs", tab2: "ast.rs", key: "⌘S", view: "lsp", color: "#2f86c9",
      edStatus: ["Rust · rust-analyzer", "Rust · rust-analyzer"], pos: "Ln 3, Col 19",
      rTitle: ["PROBLEMS", "DIAGNOSTIK"], rMeta: "LSP",
      badge: ["CLEAN", "BERSIH"],
      subIdle: ["Press ⌘S to check", "Tekan ⌘S untuk periksa"],
      subDone: ["0 errors · 0 warnings", "0 error · 0 peringatan"],
      footIdle: ["Local-First IDE", "IDE Local-First"],
      footDone: ["Instant AST Symbols", "Simbol AST Instan"],
      lines: [
        [["#2f86c9", "pub fn"], ["#13213d", " parse(src: &str) {"]],
        [["#2f86c9", "  let"], ["#13213d", " ast = Tree::new(src);"]],
        [["#2f86c9", "  if"], ["#13213d", " ast.is_valid() {"]],
        [["#13213d", "    emit("], ["#1f9d6b", "\"ok\""], ["#13213d", ");"]],
        [["#13213d", "  } }"]],
      ],
    },
    {
      file: "index.tsx", tab2: "theme.css", key: "⌘↵", view: "git", color: "#1f9d6b",
      edStatus: ["Git · main", "Git · main"], pos: "Ln 4, Col 16",
      rTitle: ["SOURCE CONTROL", "GIT COMMIT"], rMeta: "main",
      badge: ["COMMITTED", "TERSIMPAN"],
      subIdle: ["Press ⌘↵ to commit", "Tekan ⌘↵ untuk commit"],
      subDone: ["1 file · working tree clean", "1 berkas · repo bersih"],
      footIdle: ["Local-First IDE", "IDE Local-First"],
      footDone: ["Built-in Diff & Git", "Diff & Git Bawaan"],
      lines: [
        [["#2f86c9", "export function"], ["#13213d", " App() {"]],
        [["#2f86c9", "  const"], ["#13213d", " theme = useTheme();"]],
        [["#2f86c9", "  return"], ["#13213d", " <Shell mode={theme}>"]],
        [["#1f9d6b", "    <Editor autofocus />"]],
        [["#13213d", "  </Shell>; }"]],
      ],
    },
  ];

  const HM_DUR = 6800;
  let hmElapsed = 0, hmLast = 0, hmMode = 0, hmPressed = false, hmArrived = false;

  function renderHmTexts() {
    const m = HM_MODES[hmMode];
    hmEdStatus.textContent = T(...m.edStatus);
    hmRTitle.textContent = T(...m.rTitle);
    if (hmArrived || reduce) {
      hmSHead.textContent = T(...m.badge);
      hmSSub.textContent = T(...m.subDone);
      hmFTxt.textContent = T(...m.footDone);
    } else {
      hmSHead.textContent = T("READY", "SIAGA");
      hmSSub.textContent = T(...m.subIdle);
      hmFTxt.textContent = T(...m.footIdle);
    }
  }
  rerender.push(renderHmTexts);

  function setHmArrived(m) {
    hmArrived = true;
    hmViews[m.view].classList.add("on");
    hmSBox.setAttribute("fill", "#ecfdf5");
    hmSBox.setAttribute("stroke", "#1f9d6b");
    hmSDot.setAttribute("fill", "#1f9d6b");
    hmSCheck.classList.add("on");
    hmSHead.setAttribute("fill", "#15803d");
    hmFBtn.setAttribute("fill", "#13213d");
    hmFTxt.setAttribute("fill", "#ffffff");
    renderHmTexts();
  }

  function resetHmCycle() {
    const m = HM_MODES[hmMode];
    hmDots.forEach((d, i) => {
      const active = i === hmMode;
      d.setAttribute("aria-selected", String(active));
      if (active) d.setAttribute("aria-current", "true");
      else d.removeAttribute("aria-current");
    });
    hmEdFile.textContent = m.file;
    hmEdTab2.textContent = m.tab2;
    hmEdPos.textContent = m.pos;
    hmKeyLbl.textContent = m.key;
    hmRMeta.textContent = m.rMeta;
    hmHalo.setAttribute("fill", m.color);
    hmCore.setAttribute("fill", m.color);
    hmLines.innerHTML = m.lines.map((parts, idx) => {
      const y = 113 + idx * 19;
      const tspans = parts.map(([fill, text]) => `<tspan fill="${fill}">${esc(text)}</tspan>`).join("");
      return `<text class="hm-cln hm-mono" x="112" y="${y}" font-size="8.9" font-weight="600">${tspans}</text>`;
    }).join("");
    hmCaret.setAttribute("x", "112");
    hmCaret.setAttribute("y", "103");
    hmActiveLn.setAttribute("y", "101");
    Object.values(hmViews).forEach((v) => v.classList.remove("on"));
    hmSBox.setAttribute("fill", "#f1f5f9");
    hmSBox.setAttribute("stroke", "#cbd5e1");
    hmSDot.setAttribute("fill", "#cbd5e1");
    hmSCheck.classList.remove("on");
    hmSHead.setAttribute("fill", "#64748b");
    hmFBtn.setAttribute("fill", "#ffffff");
    hmFTxt.setAttribute("fill", "#13213d");
    hmKeycap.setAttribute("class", "hm-keycap");
    hmKeyRing.classList.remove("pop");
    hmSignal.setAttribute("opacity", "0");
    hmPressed = false;
    hmArrived = false;
    renderHmTexts();
    if (reduce) {
      $$("#hmLines .hm-cln").forEach((el) => el.classList.add("on"));
      setHmArrived(m);
    }
  }

  hmDots.forEach((d, i) => d.addEventListener("click", () => {
    hmMode = i;
    hmElapsed = 0;
    resetHmCycle();
  }));

  function tickHm(ts) {
    if (!hmLast) hmLast = ts;
    const dt = Math.min(80, ts - hmLast);
    hmLast = ts;
    if (!document.hidden && !reduce) {
      hmElapsed += dt;
      if (hmElapsed >= HM_DUR) {
        hmElapsed %= HM_DUR;
        hmMode = (hmMode + 1) % HM_MODES.length;
        resetHmCycle();
      }
      const m = HM_MODES[hmMode];
      const lineEls = $$("#hmLines .hm-cln");
      let activeIdx = 0;
      lineEls.forEach((el, i) => {
        if (hmElapsed >= 180 + i * 240) {
          el.classList.add("on");
          activeIdx = i;
        }
      });
      hmActiveLn.setAttribute("y", String(101 + activeIdx * 19));
      hmCaret.setAttribute("y", String(103 + activeIdx * 19));
      const curLineText = m.lines[activeIdx]?.map((p) => p[1]).join("") || "";
      hmCaret.setAttribute("x", String(Math.min(254, 114 + curLineText.length * 5.2)));
      hmCaret.setAttribute("opacity", Math.floor(hmElapsed / 420) % 2 === 0 ? "1" : "0.15");

      if (hmElapsed < 1750) {
        hmKeycap.setAttribute("class", hmElapsed > 1250 ? "hm-keycap hover" : "hm-keycap");
      } else if (hmElapsed < 2450) {
        hmKeycap.setAttribute("class", hmElapsed < 2180 ? "hm-keycap press" : "hm-keycap");
        if (!hmPressed && hmElapsed >= 1840) {
          hmPressed = true;
          hmKeyRing.classList.remove("pop");
          void hmKeyRing.getBoundingClientRect();
          hmKeyRing.classList.add("pop");
        }
      } else if (hmElapsed < 3750) {
        hmKeycap.setAttribute("class", "hm-keycap");
        const p = Math.min(1, Math.max(0, (hmElapsed - 2450) / 1150));
        const ease = p < .5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
        const pt = hmArc.getPointAtLength(ease * hmArcLen);
        hmSignal.setAttribute("transform", `translate(${pt.x.toFixed(1)},${pt.y.toFixed(1)})`);
        hmSignal.setAttribute("opacity", p > .96 ? "0" : "1");
      } else {
        hmSignal.setAttribute("opacity", "0");
        if (!hmArrived) setHmArrived(m);
      }
    }
    requestAnimationFrame(tickHm);
  }

  resetHmCycle();
  if (!reduce) requestAnimationFrame(tickHm);

  /* Apa yang baru di v4.0.0 */
  const WHATS_NEW = [
    {
      tone: "sky",
      icon: '<rect x="3" y="4" width="18" height="14" rx="2"/><path d="M9 4v14M15 4v14M3 10h18"/>',
      kind: ["Minimalist Craft", "Fokus Editor Minimalis"],
      title: ["Code-Editor-First Minimalist Experience", "Pengalaman Minimalis Berfokus Editor Kode"],
      items: [
        ["Clean editor-first default layouts across all 8 WCAG AA designs open directly to your code canvas, keeping optional AI panels one shortcut away.", "Tata letak awal yang bersih di seluruh 8 desain WCAG AA langsung membuka kanvas kode, sementara panel AI opsional tetap satu pintasan saja."],
        ["Elevated core Dashboard actions (Open file ⌘P, Open terminal, Search), tightened compact ControlShell titlebars, aligned ZenShell omnibar spacing, and boosted MCP Command Palette ranking.", "Aksi inti Dashboard (Buka berkas ⌘P, Buka terminal, Cari) menjadi prioritas utama, ditambah pemolesan titlebar ControlShell, jarak omnibar ZenShell, dan pencarian MCP di Command Palette."],
        ["Eliminated CSS !important specificity debt and modularized component stylesheets so themes and extensions compose cleanly.", "Menghapus utang spesifisitas !important CSS dan memodularisasi stylesheet komponen agar tema dan ekstensi lebih bersih."],
      ],
      tags: [["Editor-First", "Fokus Editor"], ["8 WCAG AA Designs", "8 Desain WCAG AA"], ["Zero !important", "Nol !important"]],
    },
    {
      tone: "mint",
      icon: '<path d="M13 2 3 14h7l-1 8 10-12h-7l1-8Z"/>',
      kind: ["Speed & Runtime", "Kecepatan & Performa"],
      title: ["Zero-Lag Keystroke Engine & Faster Boot", "Mesin Ketik Tanpa Lag & Boot Lebih Cepat"],
      items: [
        ["Decoupled live cursor state into an external micro-store — zero synchronous JSON.stringify cascades or wasted panel re-renders while typing.", "Memisahkan state kursor ke micro-store eksternal — nol eksekusi JSON.stringify sinkron atau re-render panel yang sia-sia saat mengetik."],
        ["Cut Welcome-screen eager bundle preload via lightweight webview state boundaries, lazy English dictionary loading, and event-driven terminal error detection (0% idle CPU).", "Memangkas preload bundel layar awal lewat pemisahan state webview ringan, pemuatan kamus Inggris secara lazy, dan deteksi error terminal berbasis event (0% CPU saat idle)."],
        ["Added streaming database exports, single-spawn git diff branch reviews, and non-blocking async asset serving in previews and webviews.", "Menambahkan ekspor database secara streaming, review branch git diff dalam satu proses, serta pembacaan aset asinkron di preview dan webview."],
      ],
      tags: [["Zero-Lag Typing", "Ketik Tanpa Lag"], ["Streaming DB Export", "Ekspor DB Streaming"], ["Fast Boot", "Boot Cepat"]],
    },
    {
      tone: "rose",
      icon: '<path d="M12 3 4 7v5c0 5 3.5 8.5 8 10 4.5-1.5 8-5 8-10V7l-8-4Z"/><path d="m9.5 12 1.8 1.8 3.5-3.8"/>',
      kind: ["Deep Security Hardening", "Penguatan Keamanan Mendalam"],
      title: ["Sandbox, Database & Trust Boundary Hardening", "Penguatan Sandbox, Database & Batas Kepercayaan"],
      items: [
        ["Upgraded MongoDB driver to 7.10.0, hardened multi-host DB URI secret extraction, cleared stale keychain credentials on host changes, and scoped MySQL schemas + Postgres cursor cleanup.", "Meng-upgrade driver MongoDB ke 7.10.0, memperkuat ekstraksi kredensial URI multi-host, membersihkan kredensial lama saat host berubah, dan mengunci cakupan skema MySQL + cleanup cursor Postgres."],
        ["Removed NOZEL_WEBVIEW_SECRET from Extension Host env, wrapped process.env behind capability checks, blocked extension process.kill/exit/abort, and enforced realpath symlink & UNC guards.", "Menghapus NOZEL_WEBVIEW_SECRET dari env Extension Host, melindungi process.env dengan gerbang kapabilitas, memblokir process.kill/exit/abort ekstensi, serta menegakkan cek symlink realpath & UNC."],
        ["Enforced per-window Remote Server v4 session isolation, masked multiline .env secrets, and scoped temp caches with 0o700 permissions.", "Menegakkan isolasi sesi Remote Server v4 per jendela, menyamarkan nilai rahasia multiline di .env, dan mengunci direktori temp dengan izin 0o700."],
      ],
      tags: [["MongoDB 7.10", "MongoDB 7.10"], ["ExtHost Sandbox", "Sandbox ExtHost"], ["Multi-Window Trust", "Isolasi Multi-Jendela"]],
    },
    {
      tone: "amber",
      icon: '<path d="M4 12a8 8 0 0 1 13.7-5.6L20 8.5M20 12a8 8 0 0 1-13.7 5.6L4 15.5"/><path d="M20 4v4.5h-4.5M4 20v-4.5h4.5"/>',
      kind: ["Preload & Web Reliability", "Keandalan Preload & Web"],
      title: ["Strict CSP & Preload/Runtime Reliability", "CSP Ketat & Keandalan Preload/Runtime"],
      items: [
        ["Fixed multi-window AI agent & checkpoint session keys across all 5 drivers plus clean utilityProcess tree shutdown with zero orphan processes.", "Memperbaiki kunci sesi agen AI & checkpoint lintas jendela pada seluruh 5 driver serta pembersihan pohon proses utilityProcess tanpa proses yatim."],
        ["Replaced per-subscriber Electron preload IPC listeners with a single O(1) multiplexer, permanently eliminating MaxListenersExceededWarning.", "Mengganti listener IPC per-subscriber di preload Electron dengan satu multiplexer O(1), menghilangkan MaxListenersExceededWarning secara permanen."],
        ["Hardened the product website with a strict 'self' Content-Security-Policy (zero 'unsafe-inline' scripts or styles) and direct local-first SQL execution showcase.", "Memperketat situs web dengan Content-Security-Policy 'self' tanpa 'unsafe-inline' pada script maupun style, serta demo eksekusi SQL lokal langsung."],
      ],
      tags: [["Strict CSP", "CSP Ketat"], ["O(1) Preload IPC", "IPC Preload O(1)"], ["Zero Orphan Procs", "Nol Proses Yatim"]],
    },
  ];
  function renderWhatsNew() {
    $("#wnGrid").innerHTML = WHATS_NEW.map((w) => `<article class="card wn-card"><div class="wn-top"><span class="wn-ic tone-${w.tone}"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${w.icon}</svg></span><div><div class="wn-kind">${T(...w.kind)}</div><h3>${T(...w.title)}</h3></div></div><ul class="wn-list">${w.items.map((it) => `<li><svg width="16" height="16" aria-hidden="true"><use href="#i-check"/></svg><span>${T(...it)}</span></li>`).join("")}</ul><div class="tags">${w.tags.map(([en, id]) => `<span class="tag" data-en="${esc(en)}" data-id="${esc(id)}">${esc(T(en, id))}</span>`).join("")}</div></article>`).join("");
  }
  rerender.push(renderWhatsNew);

  /* 6 Pilar Arsitektur Inti */
  const V3_CATS = [
    ["all", ["All 6 Pillars", "Semua 6 Pilar"]],
    ["core", ["Editor & Security", "Editor & Keamanan"]],
    ["remote", ["Remote & Live Share", "Remote & Live Share"]],
    ["ai", ["Codebase & Optional AI", "Codebase & AI Opsional"]],
  ];
  const PILLARS = [
    {
      cat: "ai", phase: "Codebase Engine", tone: "sky",
      icon: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5M8 11h6M11 8v6"/>',
      en: ["Worker-Isolated AST & Hybrid Search", "Persistent SQLite FTS5 + AST symbol call-graph running in an isolated worker, with local Ollama/ONNX or BYOK embeddings, Cmd+T Workspace Symbols, and Call Hierarchy."],
      id: ["AST Worker & Hybrid Codebase Intelligence", "SQLite FTS5 persisten + call-graph AST di proses worker terisolasi, Hybrid Embeddings lokal (Ollama/ONNX) atau BYOK, Cmd+T Simbol Workspace, dan Call Hierarchy."],
      tags: ["SQLite FTS5", "Ollama / ONNX", "Cmd+T"],
    },
    {
      cat: "core", phase: "Diff & Security", tone: "ice",
      icon: '<path d="M9 5H5v14h4M15 5h4v14h-4M12 4v16"/>',
      en: ["Unified Diff Review & Security Center", "Syntax-highlighted Side-by-Side and Unified @codemirror/merge diffs across Review Mode, Agent Arena, and GitHub PR Review, plus Ed25519 signed updates & Electron Fuses."],
      id: ["Review Diff Terpadu & Pusat Keamanan", "Diff Side-by-Side & Unified @codemirror/merge di Review Mode, Agent Arena, dan GitHub PR Review, dilengkapi pembaruan bertanda tangan Ed25519 & Electron Fuses."],
      tags: ["Side-by-Side Diff", "PR Review", "Electron Fuses"],
    },
    {
      cat: "core", phase: "Extensions", tone: "rose",
      icon: '<path d="M12 3 4 7v5c0 5 3.5 8.5 8 10 4.5-1.5 8-5 8-10V7l-8-4Z"/><path d="m9.5 12 1.8 1.8 3.5-3.8"/>',
      en: ["VS Code ExtHost Parity & Node Sandboxing", "Expanded vscode.authentication (OS Keychain + GitHub), scm, comments, debug providers & semantic tokens — backed by per-extension Node module capability sandboxing."],
      id: ["Paritas ExtHost VS Code & Sandboxing Node", "Dukungan vscode.authentication (Keychain OS + GitHub), scm, comments, debug provider & semantic tokens — diamankan sandboxing kapabilitas modul Node per ekstensi."],
      tags: ["Open VSX", "Capability Sandbox", "Keychain"],
    },
    {
      cat: "remote", phase: "Remote", tone: "mint",
      icon: '<rect x="3" y="4" width="18" height="14" rx="2"/><path d="M8 21h8M12 18v3M7 9l3 2.5L7 14m5 0h5"/>',
      en: ["True Remote Server Architecture v4", "Multiplexed remote daemon deployed over SSH, WSL, or Docker containers — running remote LSP, DAP, Extension Host, file watcher, and terminals natively on the target host."],
      id: ["Arsitektur Remote Server v4 Penuh", "Daemon remote termultipleks lewat SSH, WSL, atau container Docker — menjalankan LSP, DAP, Extension Host, file watcher, dan terminal secara native di host tujuan."],
      tags: ["SSH / WSL", "Docker", "Remote LSP"],
    },
    {
      cat: "remote", phase: "Collaboration", tone: "violet",
      icon: '<circle cx="8" cy="9" r="3"/><circle cx="16" cy="9" r="3"/><path d="M3 19a5 5 0 0 1 10 0m-2 0a5 5 0 0 1 10 0"/>',
      en: ["Real-Time CRDT Live Share (WebRTC P2P)", "Collaborate in real time with multi-cursor presence, follow-mode, shared read/write terminals, and collaborative diff voting over direct WebRTC P2P or self-hosted relay."],
      id: ["Live Share CRDT Real-Time (WebRTC P2P)", "Kolaborasi langsung dengan multi-kursor, mode ikuti (follow-mode), terminal baca/tulis bersama, dan voting diff kolaboratif lewat WebRTC P2P atau relay self-host."],
      tags: ["CRDT", "WebRTC P2P", "Follow-Mode"],
    },
    {
      cat: "ai", phase: "Optional Agents", tone: "amber",
      icon: '<path d="M12 3v6m0 6v6M3 12h6m6 0h6"/><circle cx="12" cy="12" r="3"/>',
      en: ["Pluggable Agents, Orchestrator v2 & Full MCP", "Bring Claude Code, Codex, Gemini, Antigravity, Ollama, or any ACP agent in isolated Git Worktrees with automatic Test-Gate before merge and full built-in IDE MCP support."],
      id: ["Agen Modular, Orchestrator v2 & MCP Penuh", "Gunakan Claude Code, Codex, Gemini, Antigravity, Ollama, atau agen ACP apa pun di Git Worktree terisolasi dengan Test-Gate otomatis sebelum merge dan dukungan MCP penuh."],
      tags: ["Git Worktree", "Test-Gate", "IDE MCP"],
    },
  ];
  let v3Cat = "all";
  function renderV3() {
    const f = $("#v3Filters"); f.innerHTML = "";
    V3_CATS.forEach(([id, label]) => {
      const b = document.createElement("button"); b.type = "button"; b.className = "chip";
      b.textContent = T(...label); b.setAttribute("aria-pressed", String(v3Cat === id));
      b.addEventListener("click", () => { v3Cat = id; renderV3(); });
      f.append(b);
    });
    const list = v3Cat === "all" ? PILLARS : PILLARS.filter((p) => p.cat === v3Cat);
    $("#v3Grid").innerHTML = list.map((p) => {
      const [title, desc] = lang === "id" ? p.id : p.en;
      return `<article class="card pillar"><div class="pillar-top"><span class="pillar-ic tone-${p.tone}"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p.icon}</svg></span><div><div class="pillar-phase">${p.phase}</div><h3>${title}</h3></div></div><p>${desc}</p><div class="tags">${p.tags.map((t) => `<span class="tag">${t}</span>`).join("")}</div></article>`;
    }).join("");
  }
  rerender.push(renderV3);

  /* demo alat */
  const TOOLS = [
    { id: "db", title: "queries.sql", icon: '<ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/>', en: ["Database", "PostgreSQL, MySQL, SQLite, MongoDB, and Redis — run local SQL with ⌘↵."], idn: ["Database", "PostgreSQL, MySQL, SQLite, MongoDB, dan Redis — jalankan SQL lokal dengan ⌘↵."] },
    { id: "api", title: "api.http", icon: '<path d="M4 12h14m-5-5 5 5-5 5"/>', en: ["HTTP client", ".http files, environments, secrets, cURL import."], idn: ["Klien HTTP", "Berkas .http, environment, rahasia terenkripsi, dan impor cURL."] },
    { id: "docker", title: "Docker", icon: '<path d="M3 13h18l-1 3a7 7 0 0 1-7 5H9a6 6 0 0 1-6-6v-2ZM6 9h3v3H6zm4 0h3v3h-3zm4 0h3v3h-3zm-4-4h3v3h-3z"/>', en: ["Docker & .env", "Containers, compose, logs, and a safe .env editor."], idn: ["Docker & .env", "Container, compose, log, serta editor .env yang aman."] },
    { id: "nb", title: "analysis.ipynb", icon: '<path d="M5 4h11l3 3v13H5zM9 16v-3m3 3V10m3 6v-5"/>', en: ["Notebooks", "Jupyter notebooks with a local kernel."], idn: ["Notebook", "Notebook Jupyter dengan kernel lokal."] },
    { id: "browser", title: "localhost:5173", icon: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3.5 3 14.5 0 18M12 3c-3 3.5-3 14.5 0 18"/>', en: ["Browser tab", "Preview your dev server at any device size, with DevTools."], idn: ["Tab browser", "Pratinjau dev server, ukuran perangkat, dan DevTools."] },
    { id: "ssh", title: "ssh deploy@kedai", icon: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 3 3-3 3m5 0h5"/>', en: ["Remote v4", "SSH, WSL & Docker daemon with remote LSP, DAP & terminal."], idn: ["Remote v4", "Daemon SSH, WSL & Docker dengan remote LSP, DAP & terminal."] },
  ];
  const list = $("#toolList");
  TOOLS.forEach((t, i) => {
    const b = document.createElement("button"); b.type = "button"; b.className = "tool-btn"; b.id = `tab-${t.id}`; b.setAttribute("role", "tab"); b.setAttribute("aria-controls", t.id === "docker" ? "dockerPanel" : `panel-${t.id}`); b.setAttribute("aria-selected", String(i === 0));
    b.innerHTML = `<span class="ic"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${t.icon}</svg></span><span><b></b><small></small></span>`;
    b.addEventListener("click", () => { $$(".tool-btn").forEach((x) => x.setAttribute("aria-selected", String(x === b))); $$(".demo-panel").forEach((p) => p.classList.toggle("on", p.dataset.panel === t.id)); $("#demoTitle").textContent = t.title; });
    list.append(b);
  });
  $("#demoTitle").textContent = TOOLS[0].title;
  rerender.push(() => $$(".tool-btn").forEach((b, i) => { const [n, d] = TOOLS[i][lang === "id" ? "idn" : "en"]; $("b", b).textContent = n; $("small", b).textContent = d; }));

  // database: direct local SQL execution first, with optional secondary AI helper
  const SQL_LOCAL = `<span class="k">SELECT</span> c.name, <span class="f">COUNT</span>(o.id) <span class="k">AS</span> orders, <span class="f">SUM</span>(oi.qty * p.price) <span class="k">AS</span> total
<span class="k">FROM</span> customers c
<span class="k">JOIN</span> orders o <span class="k">ON</span> o.customer_id = c.id
<span class="k">JOIN</span> order_items oi <span class="k">ON</span> oi.order_id = o.id
<span class="k">JOIN</span> products p <span class="k">ON</span> p.id = oi.product_id
<span class="k">GROUP BY</span> c.name <span class="k">ORDER BY</span> total <span class="k">DESC LIMIT</span> <span class="n">3</span>;`;
  const SQL_DRAFT = `<span class="c">-- Optional AI draft (review &amp; press ⌘↵ to run locally)</span>
<span class="k">SELECT</span> p.category, <span class="f">SUM</span>(oi.qty) <span class="k">AS</span> units, <span class="f">SUM</span>(oi.qty * p.price) <span class="k">AS</span> revenue
<span class="k">FROM</span> order_items oi
<span class="k">JOIN</span> products p <span class="k">ON</span> p.id = oi.product_id
<span class="k">GROUP BY</span> p.category <span class="k">ORDER BY</span> revenue <span class="k">DESC LIMIT</span> <span class="n">3</span>;`;
  let sqlMode = "local";
  let sqlRan = false;
  let busy = false;
  const renderSqlPanel = () => {
    $("#sqlCode").innerHTML = sqlMode === "draft" ? SQL_DRAFT : SQL_LOCAL;
    $("#askText").textContent = T("Optional AI helper drafted a category revenue query — inspect it, then click Run query.", "Asisten AI opsional menyusun query pendapatan per kategori — tinjau lalu klik Jalankan query.");
    if (!sqlRan) {
      $("#sqlMeta").textContent = T("PostgreSQL · shop · local", "PostgreSQL · shop · lokal");
    } else {
      $("#sqlMeta").textContent = sqlMode === "draft"
        ? `3 ${T("rows", "baris")} · 11 ms · ${T("local", "lokal")}`
        : `3 ${T("rows", "baris")} · 14 ms · ${T("local", "lokal")}`;
    }
  };
  rerender.push(renderSqlPanel);
  $("#sqlRun").addEventListener("click", async () => {
    if (busy) return;
    busy = true;
    sqlRan = true;
    $("#sqlRes").innerHTML = "";
    $("#sqlMeta").textContent = T("Running locally on PostgreSQL…", "Menjalankan langsung di PostgreSQL…");
    await wait(140);
    if (sqlMode === "draft") {
      $("#sqlMeta").textContent = `3 ${T("rows", "baris")} · 11 ms · ${T("local", "lokal")}`;
      const rows = [["Coffee Beans", "42", "126,000"], ["Cold Brew", "29", "58,000"], ["Pastries", "18", "33,000"]];
      $("#sqlRes").innerHTML = `<table class="res"><tr><th>category</th><th>units</th><th>revenue</th></tr>${rows.map((r) => `<tr><td>${r[0]}</td><td class="num">${r[1]}</td><td class="num">${r[2]}</td></tr>`).join("")}</table>`;
    } else {
      $("#sqlMeta").textContent = `3 ${T("rows", "baris")} · 14 ms · ${T("local", "lokal")}`;
      const rows = [["Nozi Pinguin", "6", "103,000"], ["Pingu", "4", "64,000"], ["Kawan Es", "3", "50,000"]];
      $("#sqlRes").innerHTML = `<table class="res"><tr><th>name</th><th>orders</th><th>total</th></tr>${rows.map((r) => `<tr><td>${r[0]}</td><td class="num">${r[1]}</td><td class="num">${r[2]}</td></tr>`).join("")}</table>`;
    }
    busy = false;
  });
  $("#sqlAiHelp").addEventListener("click", () => {
    if (busy) return;
    sqlMode = sqlMode === "local" ? "draft" : "local";
    sqlRan = false;
    $("#sqlRes").innerHTML = "";
    const bar = $("#sqlAskBar");
    const on = sqlMode === "draft";
    bar.hidden = !on;
    $("#sqlAiHelp").setAttribute("aria-pressed", String(on));
    renderSqlPanel();
  });

  // API
  const apiIdle = () => { if (!$("#apiRes").dataset.done) $("#apiRes").innerHTML = `<span class="c">// ${T("the response will appear here", "respons akan tampil di sini")}</span>`; };
  rerender.push(apiIdle);
  $("#apiSend").addEventListener("click", async () => {
    const out = $("#apiRes"); out.dataset.done = "1";
    out.innerHTML = '<span class="c">POST /login …</span>';
    await wait(450);
    out.innerHTML = `<span class="pill ok">200 OK</span>  <span class="c">12 ms · ${T("token saved as {{login…}}", "token tersimpan sebagai {{login…}}")}</span>\n<span class="c">GET /users …</span>`;
    await wait(550);
    out.innerHTML = '<span class="pill ok">200 OK</span>  <span class="c">9 ms · 77 B</span>\n[\n  { <span class="s">"id"</span>: <span class="n">1</span>, <span class="s">"name"</span>: <span class="s">"Nozi"</span>, <span class="s">"role"</span>: <span class="s">"admin"</span> },\n  { <span class="s">"id"</span>: <span class="n">2</span>, <span class="s">"name"</span>: <span class="s">"Pingu"</span>, <span class="s">"role"</span>: <span class="s">"user"</span> }\n]';
  });

  // Docker
  const CTS = [{ n: "db", img: "postgres:16-alpine", port: "5432→5432", up: true, db: 1 }, { n: "cache", img: "redis:7-alpine", port: "6379→6379", up: true, db: 1 }, { n: "web", img: "kedai-kopi:dev", port: "3000→3000", up: false }];
  let dlog = "";
  function renderDocker() {
    $("#dockerPanel").innerHTML = `<div class="dk-head"><span class="pill dim">docker-compose.yml</span><span class="dk-proj">kedai-kopi</span></div>` +
      CTS.map((c, i) => `<div class="ct ${c.up ? "up" : ""}"><span class="d"></span><span><b>${c.n}</b><small>${c.img}</small></span><span class="port">${c.port}</span><span class="dk-btns">${c.db && c.up ? `<button class="toggle" type="button" data-db="${i}">${T("Open in Database", "Buka di Database")}</button>` : ""}<button class="toggle" type="button" data-i="${i}">${c.up ? T("Stop", "Hentikan") : T("Start", "Jalankan")}</button></span></div>`).join("") +
      `<div class="logline">${dlog}</div>`;
    $$("[data-i]", $("#dockerPanel")).forEach((b) => b.addEventListener("click", () => { const c = CTS[+b.dataset.i]; c.up = !c.up; dlog = `$ docker ${c.up ? "start" : "stop"} ${c.n}  ✓`; renderDocker(); }));
    $$("[data-db]", $("#dockerPanel")).forEach((b) => b.addEventListener("click", () => { dlog = T(`✓ ${CTS[+b.dataset.db].n} added to Database. The password is read from the container and stored encrypted.`, `✓ ${CTS[+b.dataset.db].n} ditambahkan ke Database. Password diambil dari container dan disimpan terenkripsi.`); renderDocker(); }));
  }
  rerender.push(renderDocker);

  // notebook
  const chart = $("#chart"), SALES = [["Mon", 12], ["Tue", 19], ["Wed", 9], ["Thu", 24], ["Fri", 31]];
  chart.innerHTML = SALES.map(([d], i) => `<div class="bar-${i}"><span>${d}</span></div>`).join("");
  let runs = 0;
  $("#nbRun").addEventListener("click", async () => {
    $("#nbCount").textContent = "[*]";
    chart.classList.remove("is-run");
    await wait(280);
    $("#nbCount").textContent = `[${++runs}]`;
    void chart.offsetWidth;
    chart.classList.add("is-run");
  });

  // browser
  [["Responsive", ""], ["iPhone 15", "w-mobile"], ["iPad", "w-tablet"]].forEach(([n, cls], i) => {
    const b = document.createElement("button"); b.type = "button"; b.className = "toggle"; b.textContent = n; b.setAttribute("aria-pressed", String(i === 0));
    b.addEventListener("click", () => {
      const f = $("#frame");
      f.classList.remove("w-mobile", "w-tablet");
      if (cls) f.classList.add(cls);
      $$("#devices .toggle").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    });
    $("#devices").append(b);
  });

  // ssh / remote v4
  const term = $("#term");
  const termIdle = () => { if (!term.dataset.done) term.innerHTML = `<span class="c"># ${T("multiplexed remote daemon over SSH, WSL, or Docker", "daemon remote termultipleks lewat SSH, WSL, atau Docker")}</span>`; };
  rerender.push(termIdle);
  $("#sshGo").addEventListener("click", async () => {
    if (term.dataset.busy) return; term.dataset.busy = "1"; term.dataset.done = "1"; term.innerHTML = "";
    const STEPS = [["p", "$ "], ["", "ssh deploy@kedai.example\n", 1], ["h", "✓ remote daemon v4 ready · Linux · remote LSP + watcher active\n"], ["p", "$ "], ["", "ls app/\n", 1], ["", "main.py  requirements.txt  static/  templates/\n"], ["h", T("✓ main.py opened with remote Pyright LSP & live diagnostics.\n", "✓ main.py terbuka dengan remote Pyright LSP & diagnostik live.\n")]];
    for (const [k, t, typed] of STEPS) {
      const s = document.createElement("span"); if (k) s.className = k; term.append(s);
      if (!typed || reduce) { s.textContent = t; await wait(250); continue; }
      for (const ch of t) { s.textContent += ch; await wait(22); }
    }
    delete term.dataset.busy;
  });

  /* screenshot + preload */
  const imgCache = new Map();
  function preload(src) { if (imgCache.has(src)) return imgCache.get(src); const i = new Image(); i.src = src; imgCache.set(src, i); return i; }
  function swap(img, src) {
    if (img.getAttribute("src") === src) return;
    const n = preload(src);
    if (n.complete && n.naturalWidth) { img.src = src; img.classList.remove("swap"); return; }
    img.classList.add("swap");
    n.onload = () => { img.src = src; img.classList.remove("swap"); };
  }
  const SHOTS = [
    { img: "img/db.jpg", en: ["Database", "A .sql file run with Mod+Enter against PostgreSQL; results in the bottom panel."], id: ["Database", "Query dari berkas .sql dijalankan ke PostgreSQL dengan Mod+Enter; hasilnya tampil di panel bawah."] },
    { img: "img/er.jpg", en: ["ER diagram", "Generated from the actual foreign keys and exportable as SVG."], id: ["Diagram ER", "Dibuat dari foreign key yang sebenarnya dan dapat diekspor sebagai SVG."] },
    { img: "img/api.jpg", en: ["HTTP client", "Send right from an .http file; the response opens on the side."], id: ["Klien HTTP", "Request dikirim langsung dari berkas .http; respons terbuka di sisi kanan."] },
    { img: "img/nb.jpg", en: ["Notebook", "Python kernel, outputs, plots, and errors — saved as a normal .ipynb."], id: ["Notebook", "Kernel Python, output, grafik, dan pesan error — tersimpan dalam format .ipynb standar."] },
  ];
  let shot = 0;
  function renderShots() {
    const tabs = $("#shotTabs"); tabs.innerHTML = "";
    SHOTS.forEach((s, i) => { const b = document.createElement("button"); b.type = "button"; b.className = "chip"; b.textContent = s[lang][0]; b.setAttribute("aria-pressed", String(i === shot)); b.addEventListener("click", () => { shot = i; swap($("#shotImg"), s.img); renderShots(); }); tabs.append(b); });
    const [t, d] = SHOTS[shot][lang]; $("#shotTitle").textContent = t; $("#shotDesc").textContent = d; $("#shotImg").alt = `${t}: ${d}`;
  }
  rerender.push(renderShots);

  /* desain */
  const DESIGNS = [
    ["antartika", "Antartika", ["Dark ice blue with the Nozi mascot and orange accents.", "Nuansa gelap biru es dengan maskot Nozi dan aksen oranye."]],
    ["studio", "Studio", ["A classic IDE layout with clean editor focus and optional right drawer.", "Tata letak IDE klasik dengan fokus editor bersih dan panel kanan opsional."]],
    ["studio-light", "Studio Light", ["The same layout in a clean, light palette.", "Tata letak yang sama dengan palet terang yang bersih."]],
    ["aurora", "Aurora Glass", ["A macOS-style translucent sidebar with the command palette in the title bar.", "Sidebar transparan bergaya macOS dengan palet perintah di title bar."]],
    ["zen", "Zen Paper", ["Warm tones, a single focused column, and an omnibar at the bottom.", "Nuansa hangat dengan satu kolom fokus dan omnibar di bawah."]],
    ["control", "Control Room", ["A dense layout with a run toolbar, split editors, and Git staging.", "Tata letak padat dengan toolbar run, split editor, dan staging Git."]],
    ["tuxedo", "Tuxedo", ["High-contrast black and white, with Nozi in a bow tie.", "Hitam-putih kontras tinggi dengan Nozi berdasi kupu-kupu."]],
    ["kawanan", "Kawanan", ["Bright, rounded, and cheerful, with a whole flock of Nozis.", "Terang, membulat, dan ceria dengan sekawanan Nozi."]],
  ];
  let design = 0;
  function renderDesigns() {
    const tabs = $("#designTabs"); tabs.innerHTML = "";
    DESIGNS.forEach(([id, name], i) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "chip";
      b.innerHTML = `<i class="sw-${id}"></i>${name}`;
      b.setAttribute("aria-pressed", String(i === design));
      b.addEventListener("click", () => {
        design = i;
        swap($("#designImg"), `img/designs/${id}.jpg`);
        document.documentElement.dataset.accent = id;
        renderDesigns();
      });
      tabs.append(b);
    });
    const d = DESIGNS[design];
    $("#designName").textContent = d[1];
    $("#designDesc").textContent = T(...d[2]);
    $("#designImg").alt = `${d[1]} — ${T(...d[2])}`;
  }
  rerender.push(renderDesigns);
  (window.requestIdleCallback || ((fn) => setTimeout(fn, 900)))(() => {
    SHOTS.forEach((s) => preload(s.img));
    DESIGNS.forEach(([id]) => preload(`img/designs/${id}.jpg`));
  });

  /* perbandingan jujur */
  const AHEAD = [
    ["Zero-Lag CodeMirror 6 Editor & Real PTY Terminal: decoupled cursor micro-store, 10 incremental CM6 compartments, real node-pty/ConPTY split terminals, LSP diagnostics, and multi-language DAP debugger.", "Editor CodeMirror 6 Tanpa Lag & Terminal PTY Asli: micro-store kursor terpisah, 10 compartment CM6 inkremental, terminal split node-pty/ConPTY asli, diagnostik LSP, dan debugger DAP multi-bahasa."],
    ["Built-in Local-First Dev Suite: 5-engine Database client (PostgreSQL, MySQL, SQLite, MongoDB 7.10, Redis) with streaming exports & ER diagrams, .http API client, Docker & .env masked editor, Jupyter notebooks, and isolated dev browser tab.", "Paket Dev Local-First Bawaan: klien Database 5 engine (PostgreSQL, MySQL, SQLite, MongoDB 7.10, Redis) dengan ekspor streaming & diagram ER, klien API .http, Docker & editor .env tersamar, notebook Jupyter, dan tab browser dev terisolasi."],
    ["Worker-Isolated AST & Hybrid Codebase Search: persistent SQLite FTS5 + AST symbol call-graph in a dedicated utilityProcess worker, Cmd+T Workspace Symbols, Call Hierarchy, and offline Ollama/ONNX or BYOK embeddings.", "AST Worker & Pencarian Codebase Hybrid: SQLite FTS5 persisten + call-graph AST di worker utilityProcess terisolasi, Cmd+T Simbol Workspace, Call Hierarchy, dan embedding offline Ollama/ONNX atau BYOK."],
    ["True Remote Server Architecture v4 (SSH / WSL / Devcontainer): per-window isolated remote daemon over SSH, wsl.exe, or docker exec running remote LSP, DAP, Extension Host, file watcher, and terminals natively on the target host.", "Arsitektur Remote Server v4 Penuh (SSH / WSL / Devcontainer): daemon remote terisolasi per jendela lewat SSH, wsl.exe, atau docker exec untuk menjalankan LSP, DAP, Extension Host, file watcher, dan terminal secara native di host tujuan."],
    ["VS Code Extension Host Parity & Deep Node Sandboxing: Open VSX extensions with vscode.authentication (OS Keychain + GitHub), scm, comments, debug providers, semantic tokens, capability-gated process.env, and realpath symlink guards.", "Paritas Extension Host VS Code & Sandboxing Node Mendalam: ekstensi Open VSX dengan vscode.authentication (Keychain OS + GitHub), scm, comments, provider debug, semantic tokens, process.env berkapabilitas, dan proteksi symlink realpath."],
    ["Unified @codemirror/merge Diff Review, Live Share & Security Center: Side-by-Side and Unified diffs across Review Mode & GitHub PRs, real-time CRDT Live Share (WebRTC P2P), Ed25519 + SHA-512 signed updates, and Electron Fuses.", "Review Diff @codemirror/merge Terpadu, Live Share & Pusat Keamanan: diff Side-by-Side dan Unified di Review Mode & PR GitHub, Live Share CRDT real-time (WebRTC P2P), pembaruan bertanda tangan Ed25519 + SHA-512, dan Electron Fuses."],
    ["Optional Pluggable AI Agents & Full MCP: bring Claude Code, Codex, Gemini, Antigravity, Ollama, or any ACP agent when you want — with Git Worktree Orchestrator v2, automatic Test-Gate, per-message checkpoints, and built-in IDE MCP.", "Agen AI Modular Opsional & MCP Penuh: pakai Claude Code, Codex, Gemini, Antigravity, Ollama, atau agen ACP apa pun saat dibutuhkan — lengkap dengan Orchestrator v2 Git Worktree, Test-Gate otomatis, checkpoint per pesan, dan MCP IDE bawaan."],
  ];
  const BEHIND = [
    ["Broader extension compatibility: extensions come from Open VSX, and some niche VS Code APIs are still expanding.", "Kompatibilitas ekstensi yang lebih luas: ekstensi berasal dari Open VSX, dan sebagian kecil API khusus VS Code masih terus diperluas."],
    ["Public notarized Apple Developer &amp; Windows EV certificates for zero-warning OS Gatekeeper / SmartScreen installs (CI signing hooks are ready).", "Sertifikat Apple Developer notarized &amp; Windows EV publik agar bebas peringatan Gatekeeper / SmartScreen (hook signing CI sudah siap)."],
  ];
  const li2 = (x, icon, cls) => `<li><svg width="18" height="18" class="${cls}" aria-hidden="true"><use href="#${icon}"/></svg><span>${T(...x)}</span></li>`;
  rerender.push(() => { $("#aheadList").innerHTML = AHEAD.map((x) => li2(x, "i-check", "ic-ok")).join(""); $("#behindList").innerHTML = BEHIND.map((x) => li2(x, "i-dot", "ic-warn")).join(""); });

  /* FAQ */
  const FAQ = [
    [["Is Alexel Studio free?", "Yes. It's open source (MIT), needs no account, has zero telemetry, and has no paid plan. Optional AI agents use your own subscription, API key, or local Ollama model."], ["Apakah Alexel Studio gratis?", "Ya. Alexel Studio bersifat open source (MIT), tanpa akun, tanpa telemetri, dan tanpa paket berbayar. Agen AI opsional menggunakan langganan, API key, atau model lokal Ollama Anda sendiri."]],
    [["Do I have to use AI features?", "No. Alexel Studio v4.0.0 opens directly to a clean, fast code editor, terminal, debugger, Git, and built-in dev tools. AI panels stay closed by default until you open them."], ["Apakah saya wajib memakai fitur AI?", "Tidak. Alexel Studio v4.0.0 langsung terbuka ke editor kode yang bersih dan cepat, lengkap dengan terminal, debugger, Git, dan alat developer bawaan. Panel AI tertutup secara bawaan sampai Anda membukanya."]],
    [["Where are my database passwords stored?", "They're encrypted with your operating system's keychain (Keychain, DPAPI, or libsecret), never shown in the interface, and never sent to an AI agent. Stale credentials are also cleared automatically when a connection host changes."], ["Di mana password database saya disimpan?", "Password dienkripsi menggunakan keychain sistem operasi (Keychain, DPAPI, atau libsecret), tidak pernah ditampilkan di antarmuka, dan tidak pernah dikirim ke agen AI. Kredensial lama juga dibersihkan otomatis saat host koneksi berubah."]],
    [["Which AI agents are supported?", "Claude Code, Codex, Antigravity, Gemini, any ACP agent, BYOK &amp; local LLMs (Ollama, LM Studio, OpenRouter, OpenAI, Anthropic, Gemini API) with MCP servers, and extensions such as Cline, Roo Code, Continue, and Kilo."], ["Agen AI apa saja yang didukung?", "Claude Code, Codex, Antigravity, Gemini, agen apa pun yang mendukung ACP, BYOK &amp; LLM lokal (Ollama, LM Studio, OpenRouter, OpenAI, Anthropic, Gemini API) lengkap dengan server MCP, serta ekstensi seperti Cline, Roo Code, Continue, dan Kilo."]],
    [["Can I install extensions?", "Yes, from Open VSX. Themes, language packs, tree views, webviews, tests, and debuggers run in the extension host with per-extension capability sandboxing."], ["Apakah saya bisa memasang ekstensi?", "Bisa, dari Open VSX. Tema, paket bahasa, tree view, webview, test, dan debugger berjalan di extension host lengkap dengan sandboxing kapabilitas per ekstensi."]],
    [["Does it work offline?", "Yes. Everything runs locally except cloud AI agents and the extension catalog — the editor, PTY terminal, LSP, DAP, Git, database client, AST codebase search, and Ollama models all work fully offline."], ["Apakah bisa digunakan secara offline?", "Bisa. Semua fitur berjalan lokal kecuali agen AI cloud dan katalog ekstensi — editor, terminal PTY, LSP, DAP, Git, klien database, pencarian AST codebase, dan model Ollama semuanya bekerja penuh secara offline."]],
  ];
  rerender.push(() => { const open = $$("#faqList details").map((d) => d.open); $("#faqList").innerHTML = FAQ.map((f, i) => { const [q, a] = T(f[0], f[1]); return `<details${open[i] ? " open" : ""}><summary>${q}</summary><p>${a}</p></details>`; }).join(""); });

  /* unduh: tebak OS, tandai kartunya */
  const ua = navigator.userAgent, plat = (navigator.userAgentData?.platform || navigator.platform || "").toLowerCase();
  const os = /iphone|ipad|android/i.test(ua) ? null : /mac/.test(plat) || /Mac OS X/.test(ua) ? "mac" : /win/.test(plat) || /Windows/.test(ua) ? "win" : /linux|x11/.test(plat) || /Linux/.test(ua) ? "linux" : null;
  let arm = /arm|aarch64/i.test(ua) || (os === "mac" && !navigator.userAgentData);
  const url = (f) => `${REPO}/releases/latest/download/${f}`;
  $$(".file").forEach((a) => (a.href = url(a.dataset.file)));
  const pick = () => (os === "mac" ? (arm ? "Alexel-Studio-mac-arm64.dmg" : "Alexel-Studio-mac-x64.dmg") : os === "win" ? (arm ? "Alexel-Studio-win-arm64.exe" : "Alexel-Studio-win-x64.exe") : os === "linux" ? "Alexel-Studio-linux-x86_64.AppImage" : null);
  const setCta = () => { if (pick()) $("#ctaMain").href = url(pick()); };
  setCta();
  navigator.userAgentData?.getHighEntropyValues?.(["architecture"]).then((v) => { arm = v.architecture === "arm"; setCta(); }).catch(() => {});
  if (os) $(`.os[data-os="${os}"]`).classList.add("mine");
  const osName = { mac: "macOS", win: "Windows", linux: "Linux" }[os];
  rerender.push(() => {
    $("#ctaLabel").textContent = os ? T(`Download for ${osName}`, `Unduh untuk ${osName}`) : T("Download", "Unduh");
    $("#dlSub").textContent = os ? T(`We detected ${osName}; it's highlighted below.`, `Sistem Anda terdeteksi sebagai ${osName} dan sudah ditandai di bawah.`) : T("Choose your operating system below.", "Silakan pilih sistem operasi Anda di bawah.");
  });
  $("#copyDeb").addEventListener("click", async (e) => { try { await navigator.clipboard.writeText("sudo apt install ./Alexel-Studio-linux-amd64.deb"); e.target.textContent = T("Copied", "Tersalin"); setTimeout(() => (e.target.textContent = T("Copy", "Salin")), 1500); } catch {} });

  applyLang();
})();
