import { useEffect, useRef, useState, type FormEvent } from "react";
import { Database, FileCode2, GitMerge, Puzzle, Terminal } from "lucide-react";
import { DESIGN_THEMES } from "../data/ecosystem";
import { RELEASE_VERSION } from "../data/releases";
import { useApp, type WorkbenchTabId } from "../lib/appContext";

const WB_STATUS: Record<WorkbenchTabId, readonly [string, string]> = {
  editor: ["TypeScript (TSX)", "0 errors"],
  merge: ["Git · conflict.merge", "3-way active"],
  term: ["zsh · PTY", "exit 0"],
  db: ["SQLite · orders.db", "4 rows"],
  ext: ["Open VSX & MCP", "sandboxed"],
};

type MergeChoice = "unresolved" | "current" | "incoming" | "both";

interface TermEntry {
  kind: "cmd" | "ok" | "accent" | "muted" | "plain";
  text: string;
}

const SANDBOX_EXTENSIONS = [
  {
    name: "Open VSX Registry",
    desc: "Official grammars, themes, and tools in sidebar ExtContainerTabs.",
    api: "vscode.diff",
  },
  {
    name: "Offline .vsix Host",
    desc: "Air-gapped atomic swaps with per-extension Keychain isolation.",
    api: "window.terminals",
  },
  {
    name: "Node Capability Sandbox",
    desc: "Guards fs, child_process, and net modules under Workspace Trust.",
    api: "ExtContainerTabs",
  },
] as const;

export function MiniWorkbench() {
  const { lang, t, workbenchTab, setWorkbenchTab, openLightbox, showToast } = useApp();

  // Editor state
  const [peekOpen, setPeekOpen] = useState(false);
  const [peekTouched, setPeekTouched] = useState(false);
  const [tagRenamed, setTagRenamed] = useState(false);
  const wbRef = useRef<HTMLDivElement>(null);

  // 3-Way Git Merge state
  const [mergeChoice, setMergeChoice] = useState<MergeChoice>("unresolved");

  // Terminal state
  const [termInput, setTermInput] = useState("");
  const [termStatus, setTermStatus] = useState<string | null>(null);
  const [termLogs, setTermLogs] = useState<TermEntry[]>([
    { kind: "cmd", text: "$ ax --version" },
    { kind: "accent", text: `Alexel Studio ${RELEASE_VERSION} · CodeMirror 6 · MIT` },
  ]);
  const termLogRef = useRef<HTMLDivElement>(null);

  // DB & HTTP state
  const [subDb, setSubDb] = useState<"sql" | "http">("sql");
  const [secretShown, setSecretShown] = useState(false);
  const [httpSent, setHttpSent] = useState(false);

  // Open VSX & MCP + 8 Shells state
  const [mcpProbed, setMcpProbed] = useState(false);
  const [themeIdx, setThemeIdx] = useState(0);

  const peekTouchedRef = useRef(peekTouched);
  peekTouchedRef.current = peekTouched;

  // Auto-open Peek Definition once when scrolled into view
  useEffect(() => {
    const el = wbRef.current;
    if (!el || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    if (!("IntersectionObserver" in window)) return;
    let timer = 0;
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries[0]?.isIntersecting) return;
        io.disconnect();
        timer = window.setTimeout(() => {
          if (!peekTouchedRef.current) setPeekOpen(true);
        }, 600);
      },
      { threshold: 0.25 }
    );
    io.observe(el);
    return () => {
      io.disconnect();
      if (timer) window.clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    if (!peekOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPeekTouched(true);
        setPeekOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [peekOpen]);

  useEffect(() => {
    if (termLogRef.current) {
      termLogRef.current.scrollTop = termLogRef.current.scrollHeight;
    }
  }, [termLogs]);

  const runCmd = (raw: string) => {
    const c = raw.trim();
    if (!c) return;
    if (c === "clear") {
      setTermLogs([]);
      return;
    }
    const next: TermEntry[] = [{ kind: "cmd", text: `$ ${c}` }];
    if (c === "ax --version") {
      next.push({ kind: "accent", text: `Alexel Studio ${RELEASE_VERSION} · CodeMirror 6 · MIT` });
      setTermStatus("exit 0 · 8 ms");
    } else if (c === "git status") {
      next.push({ kind: "plain", text: "On branch main · nothing to commit, working tree clean" });
      setTermStatus("exit 0 · 14 ms");
    } else if (c === "npm test") {
      next.push({ kind: "ok", text: "✓ 42 passed (42) · 312 ms · zero PTY leaks" });
      setTermStatus("42/42 pass");
    } else if (c === "ls") {
      next.push({ kind: "plain", text: "electron/  src/  site/  package.json  README.md  SECURITY.md" });
    } else if (c === "help") {
      next.push({ kind: "muted", text: "Commands: ax --version, git status, npm test, ls, clear" });
    } else {
      next.push({
        kind: "muted",
        text: "demo shell: try 'git status', 'npm test', 'ls', or 'ax --version'",
      });
    }
    setTermLogs((prev) => [...prev, ...next]);
  };

  const onTermSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    runCmd(termInput);
    setTermInput("");
  };

  const tagName = tagRenamed ? "CheckoutCard" : "OrderCard";
  const curTheme = DESIGN_THEMES[themeIdx] ?? DESIGN_THEMES[0];
  const curThemeCap = lang === "en" ? curTheme.captionEn : curTheme.captionId;

  const statusMeta = WB_STATUS[workbenchTab];
  const statusState =
    workbenchTab === "merge" && mergeChoice !== "unresolved"
      ? `resolved (${mergeChoice})`
      : workbenchTab === "term" && termStatus
        ? termStatus
        : workbenchTab === "ext" && mcpProbed
          ? "MCP 200 OK · 3.2 ms"
          : statusMeta[1];

  return (
    <section className="band" id="sec-wb" ref={wbRef}>
      <div className="container">
        <span className="eyebrow rv">{t("wb.eyebrow")}</span>
        <h2 className="h2 rv">{t("wb.h2")}</h2>
        <p className="lead rv">{t("wb.lead")}</p>

        <div className="wb rv">
          <div className="wb-title">
            <div className="stage-dots">
              <i />
              <i />
              <i />
            </div>
            <span>alexel-studio &middot; ~/projects/checkout</span>
            <span className="wb-title-accent">Live prototype</span>
          </div>

          <div className="wb-shell">
            <div className="wb-act" role="tablist" aria-label="Workbench modes">
              <button
                type="button"
                role="tab"
                aria-selected={workbenchTab === "editor"}
                className={workbenchTab === "editor" ? "on" : undefined}
                title="OrderSummary.tsx"
                aria-label="Editor"
                onClick={() => setWorkbenchTab("editor")}
              >
                <FileCode2 aria-hidden="true" />
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={workbenchTab === "merge"}
                className={workbenchTab === "merge" ? "on" : undefined}
                title="conflict.merge"
                aria-label="3-Way Git Merge"
                onClick={() => setWorkbenchTab("merge")}
              >
                <GitMerge aria-hidden="true" />
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={workbenchTab === "term"}
                className={workbenchTab === "term" ? "on" : undefined}
                title="zsh — local"
                aria-label="Terminal"
                onClick={() => setWorkbenchTab("term")}
              >
                <Terminal aria-hidden="true" />
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={workbenchTab === "db"}
                className={workbenchTab === "db" ? "on" : undefined}
                title="orders.db · api.http"
                aria-label="Database and HTTP"
                onClick={() => setWorkbenchTab("db")}
              >
                <Database aria-hidden="true" />
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={workbenchTab === "ext"}
                className={workbenchTab === "ext" ? "on" : undefined}
                title="Open VSX & MCP"
                aria-label="Open VSX and MCP"
                onClick={() => setWorkbenchTab("ext")}
              >
                <Puzzle aria-hidden="true" />
              </button>
            </div>

            <div className="wb-main">
              <div className="wb-tabs">
                <button
                  type="button"
                  className={workbenchTab === "editor" ? "on" : undefined}
                  onClick={() => setWorkbenchTab("editor")}
                >
                  OrderSummary.tsx
                </button>
                <button
                  type="button"
                  className={workbenchTab === "merge" ? "on" : undefined}
                  onClick={() => setWorkbenchTab("merge")}
                >
                  conflict.merge
                </button>
                <button
                  type="button"
                  className={workbenchTab === "term" ? "on" : undefined}
                  onClick={() => setWorkbenchTab("term")}
                >
                  zsh — local
                </button>
                <button
                  type="button"
                  className={workbenchTab === "db" ? "on" : undefined}
                  onClick={() => setWorkbenchTab("db")}
                >
                  orders.db · api.http
                </button>
                <button
                  type="button"
                  className={workbenchTab === "ext" ? "on" : undefined}
                  onClick={() => setWorkbenchTab("ext")}
                >
                  Open VSX &amp; MCP
                </button>
              </div>

              {/* Tab 1: Editor + Peek Definition + Atomic Linked Tag Rename */}
              {workbenchTab === "editor" && (
                <div className="wb-pane">
                  <div className="wb-toolbar">
                    <div className="chip-group">
                      <button
                        type="button"
                        className={peekOpen ? "chip on" : "chip"}
                        onClick={() => {
                          setPeekTouched(true);
                          setPeekOpen((v) => !v);
                        }}
                      >
                        ⌥F12 Peek Definition
                      </button>
                      <button
                        type="button"
                        className={tagRenamed ? "chip on" : "chip"}
                        onClick={() => setTagRenamed((v) => !v)}
                      >
                        {tagRenamed
                          ? "Restore tag: <CheckoutCard> → <OrderCard>"
                          : "Rename tag: <OrderCard> → <CheckoutCard>"}
                      </button>
                    </div>
                    <span className="mono wb-toolbar-meta">Linked editing active</span>
                  </div>
                  <div className="code-stage">
                    <div className="ln">
                      <i>1</i>
                      <span>
                        <span className="tok-k">import</span> {"{ "}
                        <span className="tok-t">{tagName}</span>
                        {", Price } "}
                        <span className="tok-k">from</span>{" "}
                        <span className="tok-s">&quot;./components/card&quot;</span>;
                      </span>
                    </div>
                    {peekOpen && (
                      <div className="peek-card">
                        <div className="peek-top">
                          <span>src/components/card.tsx &middot; line 14</span>
                          <span className="tok-faint">2 references &middot; Esc to close</span>
                        </div>
                        <div className="peek-body">
                          <span className="tok-k">export function</span>{" "}
                          <span className="tok-t">{tagName}</span>
                          {"({ variant, children }: CardProps) {"}
                          <br />
                          &nbsp;&nbsp;<span className="tok-k">return</span>{" "}
                          {"<section data-surface={variant}>{children}</section>;"}
                          <br />
                          {"}"}
                        </div>
                      </div>
                    )}
                    <div className="ln">
                      <i>2</i>
                      <span />
                    </div>
                    <div className="ln">
                      <i>3</i>
                      <span>
                        <span className="tok-k">export function</span> OrderSummary({"{ subtotal }"}: Props) {"{"}
                      </span>
                    </div>
                    <div className="ln">
                      <i>4</i>
                      <span>
                        &nbsp;&nbsp;<span className="tok-k">const</span> tax = Math.round(subtotal *{" "}
                        <span className="tok-s">0.11</span>);
                      </span>
                    </div>
                    <div className="ln">
                      <i>5</i>
                      <span>&nbsp;&nbsp;<span className="tok-k">return</span> (</span>
                    </div>
                    <div className="ln">
                      <i>6</i>
                      <span>
                        &nbsp;&nbsp;&nbsp;&nbsp;&lt;<span className="tok-tag">{tagName}</span>{" "}
                        variant=<span className="tok-s">&quot;obsidian&quot;</span>&gt;
                      </span>
                    </div>
                    <div className="ln">
                      <i>7</i>
                      <span>
                        &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&lt;<span className="tok-t">Price</span>{" "}
                        value={"{subtotal + tax}"} currency=<span className="tok-s">&quot;IDR&quot;</span> /&gt;
                      </span>
                    </div>
                    <div className="ln">
                      <i>8</i>
                      <span>
                        &nbsp;&nbsp;&nbsp;&nbsp;&lt;/<span className="tok-tag">{tagName}</span>&gt;
                      </span>
                    </div>
                    <div className="ln">
                      <i>9</i>
                      <span>&nbsp;&nbsp;);</span>
                    </div>
                    <div className="ln">
                      <i>10</i>
                      <span>{"}"}</span>
                    </div>
                    <div className="ln">
                      <i>11</i>
                      <span className="tok-c">
                        // Toggle buttons above to test real CM6 Peek &amp; atomic linked tag sync
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {/* Tab 2: Interactive 3-Way Git Merge */}
              {workbenchTab === "merge" && (
                <div className="wb-pane">
                  <div className="wb-toolbar">
                    <div className="chip-group">
                      <button
                        type="button"
                        className={mergeChoice === "current" ? "chip on" : "chip"}
                        onClick={() => setMergeChoice("current")}
                      >
                        Accept Current (HEAD)
                      </button>
                      <button
                        type="button"
                        className={mergeChoice === "incoming" ? "chip on" : "chip"}
                        onClick={() => setMergeChoice("incoming")}
                      >
                        Accept Incoming (main)
                      </button>
                      <button
                        type="button"
                        className={mergeChoice === "both" ? "chip on" : "chip"}
                        onClick={() => setMergeChoice("both")}
                      >
                        Accept Both
                      </button>
                      <button
                        type="button"
                        className="chip"
                        onClick={() => setMergeChoice("unresolved")}
                      >
                        Reset
                      </button>
                    </div>
                    <span className="mono wb-toolbar-meta">src/net/client.ts &middot; 1 conflict</span>
                  </div>

                  <div className="merge-grid">
                    <div
                      className={
                        mergeChoice === "current" || mergeChoice === "both"
                          ? "merge-col selected"
                          : "merge-col"
                      }
                    >
                      <div className="merge-head">
                        <span>Current Change (HEAD)</span>
                        <span className="tok-sapphire">ours</span>
                      </div>
                      <div className="merge-line cur">const timeoutMs = 1200;</div>
                      <div className="merge-line cur">const retries = 2;</div>
                    </div>

                    <div
                      className={
                        mergeChoice === "incoming" || mergeChoice === "both"
                          ? "merge-col selected"
                          : "merge-col"
                      }
                    >
                      <div className="merge-head">
                        <span>Incoming Change (main)</span>
                        <span className="tok-ok">theirs</span>
                      </div>
                      <div className="merge-line inc">const timeoutMs = 4500;</div>
                      <div className="merge-line inc">const retries = 3;</div>
                    </div>
                  </div>

                  <div className="merge-result">
                    <div className="merge-result-head">
                      <span>Merged Output (Base: timeoutMs = 1000)</span>
                      <span className={mergeChoice === "unresolved" ? "tok-amber" : "tok-ok"}>
                        {mergeChoice === "unresolved" ? "conflict pending" : `resolved · ${mergeChoice}`}
                      </span>
                    </div>
                    {mergeChoice === "unresolved" && (
                      <>
                        <div className="merge-line del">&lt;&lt;&lt;&lt;&lt;&lt;&lt; HEAD</div>
                        <div className="merge-line cur">const timeoutMs = 1200; const retries = 2;</div>
                        <div className="merge-line">=======</div>
                        <div className="merge-line inc">const timeoutMs = 4500; const retries = 3;</div>
                        <div className="merge-line del">&gt;&gt;&gt;&gt;&gt;&gt;&gt; main</div>
                      </>
                    )}
                    {mergeChoice === "current" && (
                      <>
                        <div className="merge-line cur">const timeoutMs = 1200;</div>
                        <div className="merge-line cur">const retries = 2;</div>
                      </>
                    )}
                    {mergeChoice === "incoming" && (
                      <>
                        <div className="merge-line inc">const timeoutMs = 4500;</div>
                        <div className="merge-line inc">const retries = 3;</div>
                      </>
                    )}
                    {mergeChoice === "both" && (
                      <>
                        <div className="merge-line cur">const timeoutMs = 1200; // HEAD</div>
                        <div className="merge-line cur">const retries = 2;</div>
                        <div className="merge-line inc">const timeoutMs = 4500; // main</div>
                        <div className="merge-line inc">const retries = 3;</div>
                      </>
                    )}
                  </div>
                </div>
              )}

              {/* Tab 3: Local PTY Terminal */}
              {workbenchTab === "term" && (
                <div className="wb-pane">
                  <div className="chip-group">
                    {["ax --version", "git status", "npm test", "ls", "clear"].map((cmd) => (
                      <button key={cmd} type="button" className="chip" onClick={() => runCmd(cmd)}>
                        {cmd}
                      </button>
                    ))}
                  </div>
                  <div className="term-log" ref={termLogRef}>
                    {termLogs.map((entry, idx) => (
                      <div key={idx}>
                        {entry.kind === "cmd" ? (
                          <>
                            <span className="tok-ok">$</span> {entry.text.slice(2)}
                          </>
                        ) : entry.kind === "accent" ? (
                          <span className="tok-sapphire">{entry.text}</span>
                        ) : entry.kind === "ok" ? (
                          <span className="tok-ok">{entry.text}</span>
                        ) : entry.kind === "muted" ? (
                          <span className="tok-faint">{entry.text}</span>
                        ) : (
                          entry.text
                        )}
                      </div>
                    ))}
                  </div>
                  <form className="term-form" onSubmit={onTermSubmit}>
                    <span className="tok-ok">$</span>
                    <input
                      type="text"
                      value={termInput}
                      onChange={(e) => setTermInput(e.target.value)}
                      placeholder="Run a demo command (help, git status, npm test)..."
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </form>
                </div>
              )}

              {/* Tab 4: SQLite & .http Keychain */}
              {workbenchTab === "db" && (
                <div className="wb-pane">
                  <div className="wb-toolbar">
                    <div className="chip-group">
                      <button
                        type="button"
                        className={subDb === "sql" ? "chip on" : "chip"}
                        onClick={() => setSubDb("sql")}
                      >
                        SQLite &middot; orders.db
                      </button>
                      <button
                        type="button"
                        className={subDb === "http" ? "chip on" : "chip"}
                        onClick={() => setSubDb("http")}
                      >
                        api.http &middot; Keychain
                      </button>
                    </div>
                    {subDb === "http" && (
                      <div className="chip-group">
                        <button
                          type="button"
                          className="chip"
                          onClick={() => setSecretShown((v) => !v)}
                        >
                          {secretShown ? "Mask secret" : "Reveal secret"}
                        </button>
                        <button
                          type="button"
                          className="chip on"
                          onClick={() => {
                            setHttpSent(true);
                            showToast("200 OK · 14 ms");
                          }}
                        >
                          Send request
                        </button>
                      </div>
                    )}
                  </div>

                  {subDb === "sql" ? (
                    <>
                      <div className="code-stage compact">
                        <span className="tok-k">SELECT</span> id, workspace, amount_idr, status{" "}
                        <span className="tok-k">FROM</span> orders <span className="tok-k">ORDER BY</span>{" "}
                        id <span className="tok-k">DESC LIMIT</span> 4;
                      </div>
                      <div className="db-table-wrap">
                        <table className="db-table">
                          <thead>
                            <tr>
                              <th>id</th>
                              <th>workspace</th>
                              <th>amount_idr</th>
                              <th>status</th>
                            </tr>
                          </thead>
                          <tbody>
                            <tr>
                              <td>#1048</td>
                              <td>studio-gresik</td>
                              <td>420,000</td>
                              <td className="tok-ok">settled</td>
                            </tr>
                            <tr>
                              <td>#1047</td>
                              <td>nozel-labs</td>
                              <td>185,000</td>
                              <td className="tok-ok">settled</td>
                            </tr>
                            <tr>
                              <td>#1046</td>
                              <td>local-sandbox</td>
                              <td>94,500</td>
                              <td className="tok-amber">pending</td>
                            </tr>
                            <tr>
                              <td>#1045</td>
                              <td>open-mit</td>
                              <td>610,000</td>
                              <td className="tok-ok">settled</td>
                            </tr>
                          </tbody>
                        </table>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="code-stage compact">
                        {`### Check latest verified release\n`}
                        <span className="tok-k">GET</span>{" "}
                        {`https://api.local.dev/v1/releases/${RELEASE_VERSION}\nAuthorization: Bearer `}
                        <span className="tok-amber">
                          {secretShown
                            ? "axl_live_••••9d4f (from macOS Keychain)"
                            : "{{$secret RELEASE_TOKEN}}"}
                        </span>
                        {`\nAccept: application/json`}
                      </div>
                      <div className={httpSent ? "code-stage pre-out" : "code-stage pre-out pre-muted"}>
                        {httpSent ? (
                          <>
                            <span className="tok-ok">HTTP/1.1 200 OK &middot; 14 ms &middot; 328 B</span>
                            {`\n{\n  "version": "${RELEASE_VERSION}",\n  "sha256": "published",\n  "telemetry": false\n}`}
                          </>
                        ) : (
                          'Click "Send request" to execute locally with Keychain header injection.'
                        )}
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* Tab 5: Open VSX & MCP Showcase + Clean shells (8) Switcher */}
              {workbenchTab === "ext" && (
                <div className="wb-pane">
                  <div className="ext-grid">
                    {SANDBOX_EXTENSIONS.map((ext) => (
                      <div className="ext-card" key={ext.name}>
                        <strong>{ext.name}</strong>
                        <span>{ext.desc}</span>
                        <code>{ext.api}</code>
                      </div>
                    ))}
                  </div>

                  <div className="mcp-probe-box">
                    <div className="mcp-probe-row">
                      <span>
                        <span className="tok-sapphire">POST</span> 127.0.0.1/mcp &middot;{" "}
                        <span className="tok-bright">GetDiagnostics</span>
                        <span className="tok-faint"> &middot; ~/.claude/ide</span>
                      </span>
                      <button
                        type="button"
                        className={mcpProbed ? "chip on" : "chip"}
                        onClick={() => {
                          setMcpProbed(true);
                          showToast("GetDiagnostics · 0 errors (3.2 ms)");
                        }}
                      >
                        {mcpProbed ? "Re-run probe" : "Send JSON-RPC probe"}
                      </button>
                    </div>
                    {mcpProbed && (
                      <pre className="mcp-probe-json">
                        {`{"jsonrpc":"2.0","id":1,"result":{"uri":"src/OrderSummary.tsx","errors":0,"warnings":0,"latencyMs":3.2,"bridge":"loopback"}}`}
                      </pre>
                    )}
                  </div>

                  <div className="shells-divider">
                    <span>shells ({DESIGN_THEMES.length})</span>
                    <span className="mono">WCAG AA · click frame to zoom</span>
                  </div>
                  <div className="chip-group">
                    {DESIGN_THEMES.map((theme, idx) => (
                      <button
                        key={theme.id}
                        type="button"
                        className={idx === themeIdx ? "chip on" : "chip"}
                        onClick={() => setThemeIdx(idx)}
                      >
                        {theme.label}
                      </button>
                    ))}
                  </div>
                  <div
                    className="theme-preview-box"
                    role="button"
                    tabIndex={0}
                    aria-label="Zoom theme capture"
                    onClick={() => openLightbox(curTheme.src, curThemeCap)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        openLightbox(curTheme.src, curThemeCap);
                      }
                    }}
                  >
                    <img src={curTheme.src} alt={curThemeCap} loading="lazy" decoding="async" />
                  </div>
                  <div className="theme-cap-row">
                    <span>{curThemeCap}</span>
                    <span className="mono tok-faint">Click to zoom</span>
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="wb-status">
            <div className="wb-status-grp">
              <span className="tok-sapphire">main</span>
              <span>{statusMeta[0]}</span>
              <span className="status-ok">{statusState}</span>
            </div>
            <div className="wb-status-grp">
              <span>MCP: loopback</span>
              <span>Keychain: ready</span>
              <span>0 telemetry</span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
