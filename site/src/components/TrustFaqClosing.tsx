import { RELEASE_VERSION, REPO_URL } from "../data/releases";
import { useApp } from "../lib/appContext";
import { useRouter } from "../lib/router";

const FAQS = [
  [
    "Is Alexel Studio really free and open source?",
    "Yes. Released 100% under the MIT license with zero paid tiers, zero telemetry, and zero account walls.",
  ],
  [
    "Does it work without an internet connection?",
    "Yes. Editor, terminal, 3-way Git merge, local databases, Jupyter notebooks, Docker, and offline .vsix extensions all run locally.",
  ],
  [
    "Why were custom built-in AI agents removed in v5.6.0?",
    "To keep the core IDE fast, lean, and unbiased. Install official Open VSX / .vsix extensions or connect external tools via the decoupled loopback MCP Server and ~/.claude/ide WebSocket bridge.",
  ],
  [
    "Why does macOS flag unsigned builds?",
    "Community builds currently ship without a paid Apple Developer ID certificate. Verify the SHA-256 digest, then run xattr -cr once.",
  ],
  [
    "Are VS Code extensions supported?",
    "Yes. Install themes, grammars, and compatible extensions from Open VSX or offline .vsix inside the Node capability sandbox with native vscode.diff, window.terminals, and ExtContainerTabs.",
  ],
] as const;

export function TrustFaqClosing() {
  const { t } = useApp();
  const { navigate } = useRouter();

  return (
    <>
      <section className="band">
        <div className="container">
          <span className="eyebrow muted rv">{t("priv.eyebrow")}</span>
          <h2 className="h2 rv">{t("priv.h2")}</h2>

          <div className="pillars">
            <div className="pillar rv">
              <h3>{t("priv.c1.t")}</h3>
              <p>{t("priv.c1.d")}</p>
            </div>
            <div className="pillar rv rv-d1">
              <h3>{t("priv.c2.t")}</h3>
              <p>{t("priv.c2.d")}</p>
            </div>
            <div className="pillar rv rv-d2">
              <h3>{t("priv.c3.t")}</h3>
              <p>{t("priv.c3.d")}</p>
            </div>
            <div className="pillar rv">
              <h3>{t("priv.c4.t")}</h3>
              <p>{t("priv.c4.d")}</p>
            </div>
          </div>

          <div className="ledger">
            <div className="ledger-col rv">
              <h3>
                <i className="ledger-dot ok" aria-hidden="true" />
                {t("status.now")}
              </h3>
              <ul>
                <li>Pure local-first core with zero bundled LLM runtime or AI telemetry</li>
                <li>
                  Upgraded Open VSX / offline <code>.vsix</code> host with{" "}
                  <code>vscode.diff</code>, <code>window.terminals</code> &amp;{" "}
                  <code>ExtContainerTabs</code>
                </li>
                <li>
                  Decoupled Built-in IDE MCP Server, Live Tool Playground &amp;{" "}
                  <code>~/.claude/ide</code> WebSocket bridge
                </li>
                <li>
                  Beyond-Monaco CodeMirror 6, interactive 3-way Git merge &amp; 8 WCAG AA shells
                </li>
              </ul>
            </div>

            <div className="ledger-col rv rv-d1">
              <h3>
                <i className="ledger-dot warn" aria-hidden="true" />
                {t("status.wip")}
              </h3>
              <ul>
                <li>
                  Community macOS builds are currently unsigned (one-time{" "}
                  <code>xattr -cr</code>)
                </li>
                <li>Self-hosted Live Share relay documentation is still being finalized</li>
                <li>Built-in Visual Git graph continues active refinement</li>
              </ul>
            </div>
          </div>

          <div className="author-strip rv">
            <div>
              <span className="eyebrow muted">{t("author.eyebrow")}</span>
              <div className="author-name">
                {t("author.credit")} &middot;{" "}
                <span className="author-loc">{t("author.location")}</span>
              </div>
            </div>
            <div className="author-links">
              <a
                href="https://nozel.my.id"
                target="_blank"
                rel="noreferrer"
                className="btn-ghost sm"
              >
                {t("author.site")} &nearr;
              </a>
              <a href={REPO_URL} target="_blank" rel="noreferrer" className="btn-ghost sm">
                {t("author.gh")} &nearr;
              </a>
            </div>
          </div>
        </div>
      </section>

      <section className="band">
        <div className="container">
          <div className="faq-grid rv">
            <div>
              <span className="eyebrow muted">{t("faq.eyebrow")}</span>
              <h2 className="h2">{t("faq.h2")}</h2>
            </div>
            <div className="faq">
              {FAQS.map(([q, a]) => (
                <details key={q}>
                  <summary>{q}</summary>
                  <p>{a}</p>
                </details>
              ))}
            </div>
          </div>
        </div>
      </section>

      <section className="closing">
        <div className="container rv">
          <span className="eyebrow">{t("cta.eyebrow")}</span>
          <h2 className="h2 closing-h2">{t("cta.h2")}</h2>
          <p className="lead center">{t("cta.sub")}</p>
          <div className="hero-ctas">
            <button type="button" className="btn-white lg" onClick={() => navigate("/download")}>
              Download {RELEASE_VERSION}
            </button>
            <button type="button" className="btn-ghost" onClick={() => navigate("/docs")}>
              {t("cta.docs")}
            </button>
          </div>
        </div>
      </section>
    </>
  );
}
