import { useEffect, useMemo, useState, type FormEvent } from "react";
import { CheckCircle2, Copy, ExternalLink, Mail, Search, Send } from "lucide-react";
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
      const haystack = [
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
        .toLowerCase();
      return haystack.includes(q);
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
    const validationMsg = validateBugReport(currentPayload, lang);
    if (validationMsg) {
      setFormError(validationMsg);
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
        lang === "en"
          ? `Direct delivery could not complete (${res.error}). Use Open in Email App or Copy report text below.`
          : `Pengiriman otomatis gagal (${res.error}). Gunakan Buka di Aplikasi Email atau Salin teks laporan di bawah.`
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
    <main className="page-shell sub-page">
      <div className="wrap">
        {/* Header */}
        <div className="help-hero">
          <div className="label">{t("help.label")}</div>
          <h1 className="h2">{t("help.title")}</h1>
          <p className="body-copy mt-sm">{t("help.sub")}</p>
          <div className="row-wrap mt-md">
            <a className="btn-blue lg" href="#report-bug">
              <Send size={15} aria-hidden="true" />
              <span>{t("help.jumpReport")}</span>
            </a>
            <button type="button" className="btn-subtle lg" onClick={() => navigate("/docs")}>
              <span>{t("help.openDocs")}</span>
            </button>
          </div>
        </div>

        <div className="sec-beam mt-lg" aria-hidden="true" />

        {/* Guides & Feature Walkthroughs */}
        <section id="guides" aria-label={t("help.guidesTitle")}>
          <div className="row-between mb-md">
            <h2 className="h3">{t("help.guidesTitle")}</h2>
            <div className="help-search-wrap">
              <Search size={14} className="help-search-icon" aria-hidden="true" />
              <input
                type="search"
                className="search-input help-search-input"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t("help.searchPlaceholder")}
                aria-label={t("help.searchPlaceholder")}
              />
            </div>
          </div>

          <div className="shot-nav" role="tablist" aria-label="Guide categories">
            {HELP_CATEGORIES.map((cat) => (
              <button
                key={cat.id}
                type="button"
                role="tab"
                aria-selected={category === cat.id}
                className={category === cat.id ? "shot-tab on" : "shot-tab"}
                onClick={() => setCategory(cat.id)}
              >
                {lang === "en" ? cat.labelEn : cat.labelId}
              </button>
            ))}
          </div>

          {filteredGuides.length === 0 ? (
            <div className="flat-card mt-sm">
              <p className="body-copy">{t("help.empty")}</p>
              <a className="text-link mt-sm" href="#report-bug">
                {t("help.jumpReport")} →
              </a>
            </div>
          ) : (
            <div className="help-guide-grid">
              {filteredGuides.map((guide, i) => {
                const title = lang === "en" ? guide.titleEn : guide.titleId;
                const summaryText = lang === "en" ? guide.summaryEn : guide.summaryId;
                const steps = lang === "en" ? guide.stepsEn : guide.stepsId;
                return (
                  <details
                    className="help-guide-card"
                    key={guide.id}
                    open={i < 2 || query.trim().length > 0 || category !== "all"}
                  >
                    <summary className="help-guide-summary">
                      <div className="help-guide-head">
                        <span className="help-guide-title">{title}</span>
                        <span className="small-copy">{summaryText}</span>
                      </div>
                      {guide.shortcut && <span className="ver-tag blue mono">{guide.shortcut}</span>}
                    </summary>

                    <div className="help-guide-body">
                      <ol className="help-steps">
                        {steps.map((s, idx) => (
                          <li key={idx}>{s}</li>
                        ))}
                      </ol>

                      {guide.command && (
                        <div className="code-cmd mt-sm">
                          <span>{guide.command}</span>
                          <button
                            type="button"
                            className="copy-inline"
                            onClick={() => copyText(guide.command!, lang === "en" ? "Copied" : "Disalin")}
                          >
                            {t("help.copyCmd")}
                          </button>
                        </div>
                      )}

                      {guide.docHash && (
                        <div className="mt-sm">
                          <button
                            type="button"
                            className="text-link"
                            onClick={() => navigate("/docs", guide.docHash)}
                          >
                            {t("help.readDoc")} ↗
                          </button>
                        </div>
                      )}
                    </div>
                  </details>
                );
              })}
            </div>
          )}
        </section>

        <div className="sec-beam mt-lg" aria-hidden="true" />

        {/* Bug Report & Support Form */}
        <section id="report-bug" className="help-report-grid" aria-label={t("help.report.title")}>
          <div className="help-report-info">
            <div className="label">{t("help.report.label")}</div>
            <h2 className="h2">{t("help.report.title")}</h2>
            <p className="body-copy mt-sm">{t("help.report.sub")}</p>

            <div className="help-email-box mt-md">
              <div className="row-wrap-tight">
                <Mail size={15} className="txt-blue" aria-hidden="true" />
                <span className="xs-copy">{t("help.report.directLabel")}</span>
              </div>
              <div className="row-between mt-xs">
                <span className="mono help-email-addr">{SUPPORT_EMAIL}</span>
                <button
                  type="button"
                  className="copy-inline"
                  onClick={() =>
                    copyText(SUPPORT_EMAIL, lang === "en" ? "Email copied" : "Email disalin")
                  }
                >
                  <Copy size={12} aria-hidden="true" /> {t("help.copyCmd")}
                </button>
              </div>
            </div>

            <div className="flat-card mt-md">
              <div className="flat-card-title">{t("help.report.tipsTitle")}</div>
              <ul className="clean-list">
                <li>
                  <span className="mark-ok">✓</span>
                  <span>
                    {lang === "en"
                      ? "Include exact OS, CPU architecture (arm64/x64), and app version."
                      : "Sertakan OS, arsitektur CPU (arm64/x64), dan versi aplikasi."}
                  </span>
                </li>
                <li>
                  <span className="mark-ok">✓</span>
                  <span>
                    {lang === "en"
                      ? "Write numbered steps to reproduce plus what you expected to happen."
                      : "Tuliskan langkah reproduksi berurutan serta hasil yang seharusnya terjadi."}
                  </span>
                </li>
                <li>
                  <span className="mark-ok">✓</span>
                  <span>
                    {lang === "en"
                      ? "Paste short error text only — never paste API keys or .env secrets."
                      : "Tempel pesan error seperlunya — jangan sertakan API key atau isi .env."}
                  </span>
                </li>
              </ul>
            </div>

            <div className="mt-md">
              <a
                className="text-link"
                href={`${REPO_URL}/issues/new`}
                target="_blank"
                rel="noopener noreferrer"
              >
                <ExternalLink size={14} aria-hidden="true" />
                <span>{t("help.report.ghIssue")}</span>
              </a>
            </div>
          </div>

          <div className="help-form-card">
            {submitState === "sent" ? (
              <div className="help-alert-ok" role="status" aria-live="polite">
                <CheckCircle2 size={28} className="txt-green" aria-hidden="true" />
                <h3 className="h3 h3-sm mt-sm">{t("help.report.sentTitle")}</h3>
                <p className="body-copy mt-xs">{t("help.report.sentBody")}</p>
                <p className="xs-copy mt-sm">
                  {lang === "en"
                    ? "Note: If this is the very first report ever sent from this site, please check nongzel52@gmail.com inbox/spam once to click the FormSubmit activation button."
                    : "Catatan: Jika ini pengiriman pertama kali dari website, buka kotak masuk/spam nongzel52@gmail.com sekali untuk mengklik tombol aktivasi FormSubmit."}
                </p>
                <button type="button" className="btn-subtle mt-md" onClick={resetForm}>
                  {t("help.report.sendAnother")}
                </button>
              </div>
            ) : (
              <form className="col-gap-sm" onSubmit={handleSubmit} noValidate>
                <div>
                  <label className="help-label">{t("help.report.cat")}</label>
                  <div className="help-cat-pills" role="radiogroup" aria-label={t("help.report.cat")}>
                    {BUG_CATEGORIES.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        role="radio"
                        aria-checked={bugCat === c.id}
                        className={bugCat === c.id ? "sb-tab on" : "sb-tab"}
                        onClick={() => setBugCat(c.id)}
                      >
                        {lang === "en" ? c.labelEn : c.labelId}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid-2">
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
                      placeholder={lang === "en" ? "Alex" : "Nama lengkap / panggilan"}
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
                    onChange={(e) => setEnvironment(e.target.value)}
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
                    placeholder={
                      lang === "en"
                        ? "e.g. Antigravity panel fails to load model list"
                        : "mis. Panel Antigravity gagal memuat daftar model"
                    }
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
                    placeholder={
                      lang === "en"
                        ? "1. Open Alexel Studio\n2. Click...\n3. Actual vs expected result..."
                        : "1. Buka Alexel Studio\n2. Klik...\n3. Hasil aktual vs yang diharapkan..."
                    }
                    required
                  />
                </div>

                {/* Honeypot anti-spam field */}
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
                  className="btn-blue lg help-submit"
                  disabled={submitState === "sending"}
                >
                  {submitState === "sending" ? (
                    <>
                      <span className="gh-spinner" aria-hidden="true" />
                      <span>{t("help.report.sending")}</span>
                    </>
                  ) : (
                    <>
                      <Send size={15} aria-hidden="true" />
                      <span>{t("help.report.submit")}</span>
                    </>
                  )}
                </button>

                <div className="help-fallback-row">
                  <a className="copy-inline" href={mailtoHref}>
                    <Mail size={12} aria-hidden="true" /> {t("help.report.fallbackMail")}
                  </a>
                  <button
                    type="button"
                    className="copy-inline"
                    onClick={() =>
                      copyText(
                        formatBugReportBody(currentPayload),
                        lang === "en" ? "Report copied" : "Laporan disalin"
                      )
                    }
                  >
                    <Copy size={12} aria-hidden="true" /> {t("help.report.copyReport")}
                  </button>
                </div>
              </form>
            )}
          </div>
        </section>
      </div>
    </main>
  );
}
