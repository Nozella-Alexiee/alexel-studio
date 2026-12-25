import { useEffect, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";
import { useApp } from "../lib/appContext";

export type TourChapterId = "editor" | "quickfix" | "run" | "devtools" | "ai" | "remote";

interface TourChapter {
  readonly id: TourChapterId;
  readonly tag: string;
  readonly titleEn: string;
  readonly titleId: string;
  readonly descEn: string;
  readonly descId: string;
  readonly file: string;
}

export const TOUR_CHAPTERS: readonly TourChapter[] = [
  {
    id: "editor",
    tag: "01",
    titleEn: "Editor & linked tags",
    titleId: "Editor & tag tertaut",
    descEn: "Virtual cursor edits JSX tags atomically while completion popups stay instant.",
    descId: "Tag JSX berpasangan berubah serentak sementara popup autocomplete tetap instan.",
    file: "src/components/Cart.tsx",
  },
  {
    id: "quickfix",
    tag: "02",
    titleEn: "Diagnostics & quick-fix",
    titleId: "Diagnostik & quick-fix",
    descEn: "Wavy TypeScript squiggles surface inline and resolve in one click.",
    descId: "Garis bergelombang TypeScript muncul langsung dan beres dalam satu klik.",
    file: "src/pricing/cart.ts",
  },
  {
    id: "run",
    tag: "03",
    titleEn: "One-click run & output",
    titleId: "Run sekali klik & output",
    descEn: "Press Run to execute locally with live duration, exit code, and clean logs.",
    descId: "Tekan Run untuk eksekusi lokal lengkap dengan durasi, exit code, dan log rapi.",
    file: "src/pricing/cart.ts",
  },
  {
    id: "devtools",
    tag: "04",
    titleEn: "HTTP & database client",
    titleId: "Klien HTTP & database",
    descEn: "Send .http requests and inspect SQL query rows without leaving the editor.",
    descId: "Kirim request .http dan cek hasil query SQL tanpa berpindah aplikasi.",
    file: "api/orders.http",
  },
  {
    id: "ai",
    tag: "05",
    titleEn: "Antigravity & MCP worktree",
    titleId: "Antigravity & worktree MCP",
    descEn: "Watch live MCP tool calls, climbing tokens, inline diff, and Worktree Test-Gate.",
    descId: "Pantau panggilan tool MCP, token berjalan, diff inline, dan Worktree Test-Gate.",
    file: "alexel://agent/agy",
  },
  {
    id: "remote",
    tag: "06",
    titleEn: "Remote v4 & secret guard",
    titleId: "Remote v4 & penjaga rahasia",
    descEn: "Connect SSH/WSL/Docker daemons and block .env or private keys before push.",
    descId: "Sambungkan daemon SSH/WSL/Docker dan cegah .env atau private key ikut ter-push.",
    file: "ssh://prod-sgp",
  },
];

const CHAPTER_MS = 5500;
const SPINNER = ["·", "✢", "✽", "✻", "✶", "*"];
const FULL_PROMPT = "fix discount threshold in cart.ts";
const FULL_TAG = "OrderCard";

/**
 * Katydex-inspired Auto-Looping Living Product Tour.
 * Continuously demonstrates Alexel Studio's core workflows (5.5s per chapter) with a
 * frosted virtual cursor, character-by-character typing, wavy diagnostics, Quick-Fix,
 * hopping Run button with 3-dot wave loader, HTTP/DB preview, Antigravity MCP stream,
 * and Remote v4 + pre-push Secret Guard scan beam.
 */
export function LivingTour() {
  const { lang, t } = useApp();
  const [chapterIdx, setChapterIdx] = useState(0);
  const [paused, setPaused] = useState(false);
  const [inView, setInView] = useState(false);
  const [phase, setPhase] = useState(0); // 0..4 sub-beats inside each 5.5s chapter
  const [typedTag, setTypedTag] = useState(FULL_TAG);
  const [typedPrompt, setTypedPrompt] = useState(FULL_PROMPT);
  const [spinIdx, setSpinIdx] = useState(0);
  const [tokens, setTokens] = useState(0);
  const sectionRef = useRef<HTMLElement>(null);

  const chapter = TOUR_CHAPTERS[chapterIdx] ?? TOUR_CHAPTERS[0];

  // Start continuous auto-loop cleanly when visible in viewport
  useEffect(() => {
    const el = sectionRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setInView(true);
      return;
    }
    const obs = new IntersectionObserver(
      ([entry]) => setInView(entry.isIntersecting),
      { threshold: 0.12 }
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  // Respect prefers-reduced-motion: settle cleanly with zero forced auto-cycling
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setPaused(true);
      setPhase(4);
    }
  }, []);

  // Auto-advance chapters every 5.5s while playing and visible
  useEffect(() => {
    if (paused || !inView) return;
    const id = window.setInterval(() => {
      setChapterIdx((i) => (i + 1) % TOUR_CHAPTERS.length);
    }, CHAPTER_MS);
    return () => window.clearInterval(id);
  }, [paused, inView, chapterIdx]);

  // Choreograph internal beats within the active 5.5s chapter
  useEffect(() => {
    if (paused) {
      setPhase(4);
      setTypedTag(FULL_TAG);
      setTypedPrompt(FULL_PROMPT);
      setTokens(324);
      return;
    }

    setPhase(0);
    setTypedTag("Card");
    setTypedPrompt("");
    setTokens(0);

    const timers: number[] = [
      window.setTimeout(() => setPhase(1), 650),
      window.setTimeout(() => setPhase(2), 1850),
      window.setTimeout(() => setPhase(3), 3100),
      window.setTimeout(() => setPhase(4), 4100),
    ];

    // Chapter-specific typing / streaming counters
    let iv = 0;
    if (chapter.id === "editor") {
      const target = "OrderCard";
      let n = 4;
      iv = window.setInterval(() => {
        if (n <= target.length) {
          setTypedTag(target.slice(0, n));
          n++;
        } else {
          window.clearInterval(iv);
        }
      }, 210);
    } else if (chapter.id === "ai") {
      let n = 0;
      iv = window.setInterval(() => {
        if (n <= FULL_PROMPT.length) {
          setTypedPrompt(FULL_PROMPT.slice(0, n));
          n++;
        } else {
          window.clearInterval(iv);
        }
      }, 42);
    }

    return () => {
      timers.forEach((tid) => window.clearTimeout(tid));
      if (iv) window.clearInterval(iv);
    };
  }, [chapter.id, chapterIdx, paused]);

  // Spinner & climbing tokens during AI chapter
  useEffect(() => {
    if (chapter.id !== "ai" || paused || !inView) return;
    const sIv = window.setInterval(() => setSpinIdx((s) => (s + 1) % SPINNER.length), 130);
    const tIv = window.setInterval(() => {
      setTokens((cur) => (cur >= 324 ? 324 : Math.min(324, cur + 18)));
    }, 180);
    return () => {
      window.clearInterval(sIv);
      window.clearInterval(tIv);
    };
  }, [chapter.id, chapterIdx, paused, inView]);

  const jumpTo = (i: number) => {
    setChapterIdx(i);
    setPhase(0);
  };

  return (
    <section className="sec tour-sec" id="tour" ref={sectionRef}>
      <div className="sec-beam" aria-hidden="true" />
      <div className="wrap">
        <div className="row-between mb-lg reveal">
          <div>
            <div className="label">{t("tour.label")}</div>
            <h2 className="h2">{t("tour.title")}</h2>
          </div>
          <p className="body-copy tour-intro-copy">{t("tour.sub")}</p>
        </div>

        <div className="tour-layout">
          {/* Left Chapter Rail with Live Auto-Progress Bars */}
          <div className="tour-chapters" role="tablist" aria-label={t("tour.title")}>
            {TOUR_CHAPTERS.map((ch, i) => {
              const active = i === chapterIdx;
              return (
                <button
                  key={ch.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className={active ? "tour-ch on" : "tour-ch"}
                  onClick={() => jumpTo(i)}
                >
                  <div className="tour-ch-head">
                    <span className="tour-ch-num mono">{ch.tag}</span>
                    <span className="tour-ch-title">
                      {lang === "en" ? ch.titleEn : ch.titleId}
                    </span>
                  </div>
                  <p className="tour-ch-desc">{lang === "en" ? ch.descEn : ch.descId}</p>
                  <span className="tour-ch-track" aria-hidden="true">
                    {active && (
                      <span
                        key={`${chapterIdx}-${paused ? "p" : "r"}`}
                        className={paused || !inView ? "tour-ch-fill paused" : "tour-ch-fill"}
                      />
                    )}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Right Living Machined IDE Stage */}
          <div className="tour-window" data-chapter={chapter.id} data-phase={phase}>
            <div className="tour-topbar">
              <div className="bezel-dots" aria-hidden="true">
                <span />
                <span />
                <span />
              </div>
              <div className="tour-file-pill mono">{chapter.file}</div>
              <button
                type="button"
                className="icon-ctrl"
                onClick={() => setPaused((p) => !p)}
                aria-label={paused ? t("tour.play") : t("tour.pause")}
                title={paused ? t("tour.play") : t("tour.pause")}
              >
                {paused ? <Play size={13} /> : <Pause size={13} />}
              </button>
            </div>

            <div className="tour-canvas">
              {/* Chapter 1: Editor & Atomic Linked Tags + Autocomplete */}
              {chapter.id === "editor" && (
                <div className="tour-scene" key="editor">
                  <div className="tour-code">
                    <div className="t-line"><span className="t-ln">1</span><span className="tok-kw">export function</span> <span className="tok-fn">OrderSummary</span>() {"{"}</div>
                    <div className="t-line"><span className="t-ln">2</span>  <span className="tok-kw">return</span> (</div>
                    <div className={phase >= 1 ? "t-line t-active" : "t-line"}>
                      <span className="t-ln">3</span>    &lt;<span className="tok-type t-linked">{typedTag}</span><span className={phase < 3 ? "cli-caret" : "t-hidden"} /> variant=<span className="tok-str">&quot;obsidian&quot;</span>&gt;
                    </div>
                    <div className="t-line"><span className="t-ln">4</span>      &lt;<span className="tok-type">Price</span> value={"{"}117882{"}"} /&gt;</div>
                    <div className={phase >= 1 ? "t-line t-active" : "t-line"}>
                      <span className="t-ln">5</span>    &lt;/<span className="tok-type t-linked">{typedTag}</span>&gt;
                    </div>
                    <div className="t-line"><span className="t-ln">6</span>  );</div>
                    <div className="t-line"><span className="t-ln">7</span>{"}"}</div>
                  </div>
                  {phase >= 2 && (
                    <div className="tour-ac" role="presentation">
                      <div className="tour-ac-item on">
                        <span className="mono">OrderCard</span>
                        <span className="xs-copy">Linked Tag</span>
                      </div>
                      <div className="tour-ac-item">
                        <span className="mono">OrderList</span>
                        <span className="xs-copy">Component</span>
                      </div>
                      <div className="tour-ac-item">
                        <span className="mono">OrderBadge</span>
                        <span className="xs-copy">Component</span>
                      </div>
                    </div>
                  )}
                  <div className="tour-toast-mini">
                    {phase >= 3 ? "✓ Paired tags renamed atomically" : "Linked Editing active · JSX"}
                  </div>
                </div>
              )}

              {/* Chapter 2: Wavy Diagnostics & 1-Click Quick-Fix */}
              {chapter.id === "quickfix" && (
                <div className="tour-scene" key="quickfix">
                  <div className="tour-code">
                    <div className="t-line"><span className="t-ln">1</span><span className="tok-kw">const</span> TAX_RATE = <span className="tok-num">0.11</span>;</div>
                    <div className={phase < 3 ? "t-line t-active" : "t-line"}>
                      <span className="t-ln">2</span><span className="tok-kw">function</span> <span className="tok-fn">total</span>(
                      <span className={phase < 3 ? "t-wavy" : "tok-type"}>
                        {phase >= 3 ? "list: CartItem[]" : "list"}
                      </span>
                      ) {"{"}
                    </div>
                    <div className="t-line"><span className="t-ln">3</span>  <span className="tok-kw">return</span> list.reduce((s, i) =&gt; s + i.price, <span className="tok-num">0</span>);</div>
                    <div className="t-line"><span className="t-ln">4</span>{"}"}</div>
                  </div>

                  {phase >= 1 && phase < 3 && (
                    <div className="tour-qf-pop">
                      <div className="xs-copy txt-err">ts(7006) · Parameter &apos;list&apos; implicitly has &apos;any&apos;</div>
                      <div className={phase >= 2 ? "tour-ac-item on mt-xs" : "tour-ac-item mt-xs"}>
                        <span>Quick Fix: Annotate as CartItem[]</span>
                        <span className="mono xs-copy">⌘.</span>
                      </div>
                    </div>
                  )}

                  <div className="tour-toast-mini">
                    {phase >= 3 ? (
                      <span className="txt-green">✓ 0 errors · TypeScript LSP clean</span>
                    ) : (
                      <span className="txt-err">1 diagnostic · Quick Fix available</span>
                    )}
                  </div>
                </div>
              )}

              {/* Chapter 3: One-Click Run with Nudge -> Hop -> Wave Dots -> Output */}
              {chapter.id === "run" && (
                <div className="tour-scene" key="run">
                  <div className="tour-code compact">
                    <div className="t-line"><span className="t-ln">1</span><span className="tok-kw">const</span> items = [<span className="tok-str">&quot;V60&quot;</span>, <span className="tok-str">&quot;Matcha&quot;</span>];</div>
                    <div className="t-line"><span className="t-ln">2</span><span className="tok-kw">const</span> res = <span className="tok-fn">calculateTotal</span>(items);</div>
                    <div className="t-line"><span className="t-ln">3</span><span className="tok-type">console</span>.<span className="tok-fn">log</span>(res);</div>
                  </div>

                  <div className="tour-run-bar">
                    <span className="xs-copy mono">~/alexel-project · main</span>
                    <span
                      className={`tour-run-btn${phase === 1 ? " nudge" : ""}${phase === 2 ? " hop busy" : ""}`}
                    >
                      {phase === 2 ? (
                        <span className="tour-wave" aria-hidden="true">
                          <i /><i /><i />
                        </span>
                      ) : (
                        <>
                          <Play size={11} aria-hidden="true" />
                          <span>Run</span>
                        </>
                      )}
                    </span>
                  </div>

                  <div className="tour-term-out mono">
                    {phase < 3 ? (
                      <span className="txt-faint">
                        {phase === 2 ? "Executing local worker…" : "Waiting to run cart.ts"}
                      </span>
                    ) : (
                      <div className="cli-line col-gap-xs">
                        <span className="txt-ink">{"{ sub: 118000, discount: 11800, tax: 11682, total: 117882 }"}</span>
                        <span className="txt-green">Done · exit 0 · 14 ms</span>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Chapter 4: Built-in HTTP & Database Client */}
              {chapter.id === "devtools" && (
                <div className="tour-scene" key="devtools">
                  <div className="tour-split">
                    <div className="tour-pane">
                      <div className="tour-pane-h mono">POST /api/orders · .http</div>
                      <div className="mono xs-copy txt-muted mt-xs">
                        Authorization: Bearer {"{{$secret API_KEY}}"}
                      </div>
                      {phase >= 2 && (
                        <div className="tour-res-badge cli-line mt-sm">
                          <span className="txt-green mono">200 OK</span>
                          <span className="xs-copy">19 ms · JSON</span>
                        </div>
                      )}
                    </div>
                    <div className="tour-pane">
                      <div className="tour-pane-h mono">PostgreSQL · Keychain</div>
                      <div className="tour-db-table mono mt-xs">
                        <div className="tour-db-row head"><span>id</span><span>status</span><span>total</span></div>
                        <div className={phase >= 3 ? "tour-db-row cli-line" : "tour-db-row dim"}><span>#408</span><span className="txt-green">paid</span><span>117,882</span></div>
                        <div className={phase >= 3 ? "tour-db-row cli-line" : "tour-db-row dim"}><span>#409</span><span className="txt-blue">sync</span><span>84,500</span></div>
                      </div>
                    </div>
                  </div>
                  <div className="tour-toast-mini">
                    {phase >= 3 ? "✓ Secrets encrypted via OS safeStorage" : "Querying local database & REST client…"}
                  </div>
                </div>
              )}

              {/* Chapter 5: Antigravity MCP Streaming Replay */}
              {chapter.id === "ai" && (
                <div className="tour-scene" key="ai">
                  <div className="tour-ai-screen mono">
                    <div className="cli-line txt-ink">
                      <span className="txt-blue">❯ </span>
                      {typedPrompt}
                      {phase < 2 && <span className="cli-caret" />}
                    </div>
                    {phase >= 1 && (
                      <div className="cli-line txt-muted">
                        <span className="cli-spin">{phase < 4 ? SPINNER[spinIdx] : "●"}</span>
                        {phase < 2
                          ? ` Calling alexel-mcp (GetDiagnostics)… · ↓ ${tokens} tok`
                          : ` Called alexel-mcp · ↓ ${tokens} tokens`}
                      </div>
                    )}
                    {phase >= 2 && (
                      <div className="cli-line txt-muted">
                        Found missing threshold guard on member discount in cart.ts.
                      </div>
                    )}
                    {phase >= 3 && (
                      <div className="cli-line col-gap-xs">
                        <div className="cli-diff-del">- const discount = member ? sub * 0.1 : 0;</div>
                        <div className="cli-diff-add">+ const discount = member &amp;&amp; sub &gt; 100_000 ? sub * 0.1 : 0;</div>
                      </div>
                    )}
                    {phase >= 4 && (
                      <div className="cli-line txt-green">
                        $ vitest run cart.test.ts · 14/14 passed · Worktree Test-Gate OK
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Chapter 6: Remote v4 Wire & Pre-push Secret Guard Beam */}
              {chapter.id === "remote" && (
                <div className="tour-scene" key="remote">
                  <div className="remote-topo">
                    <span className="topo-node">Local IDE</span>
                    <span className="remote-wire">
                      <span className="remote-packet" />
                      <span className="topo-rtt">17 ms</span>
                    </span>
                    <span className="topo-node active">prod-sgp · v4</span>
                  </div>
                  <div className="gh-files-wrap mt-sm">
                    {phase >= 1 && phase < 3 && <div className="gh-scan-beam" aria-hidden="true" />}
                    <div className="gh-files">
                      <div className="gh-file"><span className="mono">src/pricing/cart.ts</span><span className="gh-badge gh-badge-safe">Safe</span></div>
                      <div className="gh-file"><span className="mono">.env</span><span className={phase >= 3 ? "gh-badge gh-badge-skip" : "gh-badge gh-badge-warn"}>{phase >= 3 ? "Skipped" : "Scanning…"}</span></div>
                      <div className="gh-file"><span className="mono">deploy.pem</span><span className={phase >= 3 ? "gh-badge gh-badge-skip" : "gh-badge gh-badge-warn"}>{phase >= 3 ? "Skipped" : "Scanning…"}</span></div>
                    </div>
                  </div>
                  <div className="tour-toast-mini">
                    {phase >= 3 ? "✓ Pushed 1 file. Blocked .env & deploy.pem" : "Pre-push secret scanner active…"}
                  </div>
                </div>
              )}

              {/* Frosted Virtual Cursor gliding smoothly across each chapter */}
              <div className="tour-cursor" aria-hidden="true">
                <span className="tour-cursor-ring" />
              </div>
            </div>

            <div className="tour-statusbar">
              <span className="xs-copy">
                {lang === "en" ? "Auto-playing tour · click any chapter" : "Tur berjalan otomatis · klik chapter mana saja"}
              </span>
              <span className="mono xs-copy txt-blue">
                {chapterIdx + 1} / {TOUR_CHAPTERS.length}
              </span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
