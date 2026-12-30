import { RELEASE_VERSION, REPO_URL } from "../data/releases";
import { HOME_FAQS } from "../data/seo";
import { useApp } from "../lib/appContext";
import { handleNavClick, useRouter } from "../lib/router";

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
                  Full Monaco Editor 0.58.0, Electron 45.8.2, Dark Modern UI, Seti icons &amp; 8 WCAG AA shells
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
                {t("author.site")} ↗
              </a>
              <a href={REPO_URL} target="_blank" rel="noreferrer" className="btn-ghost sm">
                {t("author.gh")} ↗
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
              {HOME_FAQS.map(([q, a]) => (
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
            <a
              href="/download"
              className="btn-white lg"
              onClick={(e) => handleNavClick(e, navigate, "/download")}
            >
              Download {RELEASE_VERSION}
            </a>
            <a
              href="/docs"
              className="btn-ghost"
              onClick={(e) => handleNavClick(e, navigate, "/docs")}
            >
              {t("cta.docs")}
            </a>
          </div>
        </div>
      </section>
    </>
  );
}
