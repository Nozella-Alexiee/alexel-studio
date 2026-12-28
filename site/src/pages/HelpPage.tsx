import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  HELP_CATEGORIES,
  HELP_GUIDES,
  SUPPORT_EMAIL,
  type HelpCategory,
} from "../data/help";
import {
  BUG_CATEGORIES,
  buildBugReportMailto,
  formatBugReportBody,
  submitBugReport,
  validateBugReport,
  type BugCategory,
  type BugReportPayload,
} from "../lib/helpReport";
import { RELEASE_VERSION, REPO_URL } from "../data/releases";
import { useApp } from "../lib/appContext";
import { useRouter } from "../lib/router";

export function HelpPage() {
  const { lang, t, platform, copyText } = useApp();
  const { navigate } = useRouter();

  const [category, setCategory] = useState<HelpCategory>("all");
  const [query, setQuery] = useState("");

  const defaultEnv = `${platform.osName} (${platform.asset.arch}) · Alexel Studio ${RELEASE_VERSION}`;
  const [bugCat, setBugCat] = useState<BugCategory>("bug");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [environment, setEnvironment] = useState(defaultEnv);
  const [envTouched, setEnvTouched] = useState(false);

  useEffect(() => {
    if (!envTouched) setEnvironment(`${platform.osName} (${platform.asset.arch}) · Alexel Studio ${RELEASE_VERSION}`);
  }, [platform.osName, platform.asset.arch, envTouched]);
  const [summary, setSummary] = useState("");
  const [details, setDetails] = useState("");
  const [honey, setHoney] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [submitState, setSubmitState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [deliveryError, setDeliveryError] = useState<string | null>(null);

  useEffect(() => {
    setFormError(null);
    setDeliveryError(null);
  }, [lang]);

  const filteredGuides = useMemo(() => {
    const q = query.trim().toLowerCase();
    return HELP_GUIDES.filter((g) => {
      if (category !== "all" && g.category !== category) return false;
      if (!q) return true;
      return [
        g.titleEn,
        g.titleId,
        g.summaryEn,
        g.summaryId,
        g.stepsEn.join(" "),
        g.stepsId.join(" "),
        g.command ?? "",
        g.shortcut ?? "",
      ]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [category, query]);

  const currentPayload: BugReportPayload = {
    name,
    email,
    category: bugCat,
    environment,
    summary,
    details,
    honey,
  };

  const mailtoHref = buildBugReportMailto(currentPayload, SUPPORT_EMAIL);

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setDeliveryError(null);
    const err = validateBugReport(currentPayload, lang);
    if (err) {
      setFormError(err);
      return;
    }
    setFormError(null);
    setSubmitState("sending");
    const res = await submitBugReport(currentPayload);
    if (res.ok) {
      setSubmitState("sent");
    } else {
      setSubmitState("error");
      setDeliveryError(
        `Direct delivery could not complete (${res.error}). Use Open in Email App or Copy report text below.`
      );
    }
  };

  const resetForm = () => {
    setName("");
    setEmail("");
    setSummary("");
    setDetails("");
    setHoney("");
    setEnvironment(defaultEnv);
    setBugCat("bug");
    setFormError(null);
    setDeliveryError(null);
    setSubmitState("idle");
  };

  return (
    <main className="view">
      <div className="sub-hero">
        <div className="container">
          <span className="eyebrow">{t("help.eyebrow")}</span>
          <h1>{t("help.title")}</h1>
          <p className="lead">{t("help.sub")}</p>
        </div>
      </div>

      <div className="sub-body">
        <div className="container">
          <div className="sub-toolbar">
            <input
              type="search"
              className="help-in"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("help.searchPlaceholder")}
              aria-label={t("help.searchPlaceholder")}
            />
          </div>

          <div className="seg" role="tablist" aria-label="Guide categories">
            {HELP_CATEGORIES.map((cat) => (
              <button
                key={cat.id}
                type="button"
                role="tab"
                aria-selected={category === cat.id}
                className={category === cat.id ? "on" : undefined}
                onClick={() => setCategory(cat.id)}
              >
                {lang === "en" ? cat.labelEn : cat.labelId}
              </button>
            ))}
          </div>

          {filteredGuides.length === 0 ? (
            <p className="lead">{t("help.empty")}</p>
          ) : (
            <div className="faq">
              {filteredGuides.map((guide, i) => {
                const title = lang === "en" ? guide.titleEn : guide.titleId;
                const steps = lang === "en" ? guide.stepsEn : guide.stepsId;
                return (
                  <details
                    key={guide.id}
                    open={i < 2 || query.trim().length > 0 || category !== "all"}
                  >
                    <summary>{title}</summary>
                    <div className="faq-body">
                      <ol className="help-steps">
                        {steps.map((s, idx) => (
                          <li key={idx}>{s}</li>
                        ))}
                      </ol>
                      {guide.command && (
                        <div className="code-pre compact">
                          {guide.command}
                          <button
                            type="button"
                            className="copy-pill"
                            onClick={() => copyText(guide.command!, "Copied to clipboard")}
                          >
                            {t("help.copyCmd")}
                          </button>
                        </div>
                      )}
                      <div className="help-links-row">
                        {guide.shortcut && (
                          <span className="mono help-shortcut">{guide.shortcut}</span>
                        )}
                        {guide.docHash && (
                          <button
                            type="button"
                            className="text-link"
                            onClick={() => navigate("/docs", guide.docHash)}
                          >
                            {t("help.readDoc")} ↗
                          </button>
                        )}
                      </div>
                    </div>
                  </details>
                );
              })}
            </div>
          )}

          <section id="report-bug" className="help-report-section">
            <div>
              <span className="eyebrow muted">{t("help.report.eyebrow")}</span>
              <h2 className="h2">{t("help.report.title")}</h2>
              <p className="lead">{t("help.report.sub")}</p>

              <div className="help-email-box">
                <span className="help-label">{t("help.report.directLabel")}</span>
                <div className="help-email-row">
                  <span className="mono tok-bright">{SUPPORT_EMAIL}</span>
                  <button
                    type="button"
                    className="btn-ghost sm"
                    onClick={() => copyText(SUPPORT_EMAIL, "Email copied")}
                  >
                    {t("help.copyCmd")}
                  </button>
                </div>
              </div>

              <div className="gallery-cta">
                <a
                  className="text-link"
                  href={`${REPO_URL}/issues/new`}
                  target="_blank"
                  rel="noreferrer"
                >
                  {t("help.report.ghIssue")} ↗
                </a>
              </div>
            </div>

            <div className="help-form-card">
              {submitState === "sent" ? (
                <div className="help-alert-ok" role="status" aria-live="polite">
                  <h3>{t("help.report.sentTitle")}</h3>
                  <p className="lead">{t("help.report.sentBody")}</p>
                  <button
                    type="button"
                    className="btn-ghost sm g-btn-gap"
                    onClick={resetForm}
                  >
                    {t("help.report.sendAnother")}
                  </button>
                </div>
              ) : (
                <form className="help-form" onSubmit={handleSubmit} noValidate>
                  <div className="help-field">
                    <span className="help-label">{t("help.report.cat")}</span>
                    <div className="chip-group" role="radiogroup" aria-label={t("help.report.cat")}>
                      {BUG_CATEGORIES.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          role="radio"
                          aria-checked={bugCat === c.id}
                          className={bugCat === c.id ? "chip on" : "chip"}
                          onClick={() => setBugCat(c.id)}
                        >
                          {lang === "en" ? c.labelEn : c.labelId}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="help-grid-2">
                    <div className="help-field">
                      <label className="help-label" htmlFor="bug-name">
                        {t("help.report.name")} *
                      </label>
                      <input
                        id="bug-name"
                        type="text"
                        className="help-input"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder="Alex"
                        required
                      />
                    </div>
                    <div className="help-field">
                      <label className="help-label" htmlFor="bug-email">
                        {t("help.report.email")} *
                      </label>
                      <input
                        id="bug-email"
                        type="email"
                        className="help-input"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="you@domain.com"
                        required
                      />
                    </div>
                  </div>

                  <div className="help-field">
                    <label className="help-label" htmlFor="bug-env">
                      {t("help.report.env")}
                    </label>
                    <input
                      id="bug-env"
                      type="text"
                      className="help-input mono"
                      value={environment}
                      onChange={(e) => {
                        setEnvTouched(true);
                        setEnvironment(e.target.value);
                      }}
                    />
                  </div>

                  <div className="help-field">
                    <label className="help-label" htmlFor="bug-summary">
                      {t("help.report.summary")} *
                    </label>
                    <input
                      id="bug-summary"
                      type="text"
                      className="help-input"
                      value={summary}
                      onChange={(e) => setSummary(e.target.value)}
                      placeholder="e.g. .vsix extension sidebar fails to render"
                      required
                    />
                  </div>

                  <div className="help-field">
                    <label className="help-label" htmlFor="bug-details">
                      {t("help.report.details")} *
                    </label>
                    <textarea
                      id="bug-details"
                      className="help-textarea"
                      rows={5}
                      value={details}
                      onChange={(e) => setDetails(e.target.value)}
                      placeholder={"1. Open Alexel Studio\n2. Click...\n3. Actual vs expected result..."}
                      required
                    />
                  </div>

                  <input
                    type="text"
                    name="_honey"
                    className="sr-only"
                    tabIndex={-1}
                    autoComplete="off"
                    value={honey}
                    onChange={(e) => setHoney(e.target.value)}
                    aria-hidden="true"
                  />

                  {formError && (
                    <div className="help-alert-err" role="alert">
                      {formError}
                    </div>
                  )}
                  {deliveryError && (
                    <div className="help-alert-err" role="alert">
                      {deliveryError}
                    </div>
                  )}

                  <button
                    type="submit"
                    className="btn-white full"
                    disabled={submitState === "sending"}
                  >
                    {submitState === "sending" ? t("help.report.sending") : t("help.report.submit")}
                  </button>

                  <div className="help-fallback-row">
                    <a className="btn-ghost sm" href={mailtoHref}>
                      {t("help.report.fallbackMail")}
                    </a>
                    <button
                      type="button"
                      className="btn-ghost sm"
                      onClick={() =>
                        copyText(formatBugReportBody(currentPayload), "Report copied")
                      }
                    >
                      {t("help.report.copyReport")}
                    </button>
                  </div>
                </form>
              )}
            </div>
          </section>
        </div>
      </div>
    </main>
  );
}
