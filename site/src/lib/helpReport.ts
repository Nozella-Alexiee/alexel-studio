import { FORMSUBMIT_ENDPOINT, SUPPORT_EMAIL } from "../data/help";
import type { Lang } from "../data/i18n";

export type BugCategory = "bug" | "install" | "ext-mcp" | "feature" | "other";

export interface BugCategoryOption {
  readonly id: BugCategory;
  readonly labelEn: string;
  readonly labelId: string;
}

export const BUG_CATEGORIES: readonly BugCategoryOption[] = [
  { id: "bug", labelEn: "Bug / Crash", labelId: "Bug / Crash" },
  { id: "install", labelEn: "Install / OS", labelId: "Instalasi / OS" },
  { id: "ext-mcp", labelEn: "Extensions / MCP", labelId: "Ekstensi / MCP" },
  { id: "feature", labelEn: "Feature request", labelId: "Saran fitur" },
  { id: "other", labelEn: "Other", labelId: "Lainnya" },
];

export interface BugReportPayload {
  name: string;
  email: string;
  category: BugCategory;
  environment: string;
  summary: string;
  details: string;
  honey?: string;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validateBugReport(payload: BugReportPayload, lang: Lang): string | null {
  if (payload.name.trim().length < 2) {
    return lang === "en"
      ? "Please enter your name (at least 2 characters)."
      : "Mohon isi nama Anda (minimal 2 karakter).";
  }
  if (!EMAIL_RE.test(payload.email.trim())) {
    return lang === "en"
      ? "Please enter a valid reply email address."
      : "Mohon masukkan alamat email balasan yang valid.";
  }
  if (payload.summary.trim().length < 4) {
    return lang === "en"
      ? "Please add a short title (at least 4 characters)."
      : "Mohon tulis judul ringkas (minimal 4 karakter).";
  }
  if (payload.details.trim().length < 12) {
    return lang === "en"
      ? "Please describe the issue and steps to reproduce (at least 12 characters)."
      : "Mohon jelaskan kendala dan langkah reproduksinya (minimal 12 karakter).";
  }
  return null;
}

export function formatBugReportBody(payload: BugReportPayload): string {
  const catLabel = BUG_CATEGORIES.find((c) => c.id === payload.category)?.labelEn ?? payload.category;
  return [
    `Alexel Studio Support Report`,
    `Category: ${catLabel}`,
    `Name: ${payload.name.trim()}`,
    `Reply Email: ${payload.email.trim()}`,
    `Environment: ${payload.environment.trim() || "Not specified"}`,
    `Summary: ${payload.summary.trim()}`,
    ``,
    `Details & Steps to Reproduce:`,
    payload.details.trim(),
  ].join("\n");
}

export function buildBugReportMailto(
  payload: BugReportPayload,
  toEmail: string = SUPPORT_EMAIL
): string {
  const catLabel = BUG_CATEGORIES.find((c) => c.id === payload.category)?.labelEn ?? payload.category;
  const subject = `[Alexel Studio · ${catLabel}] ${payload.summary.trim() || "Bug Report"}`;
  const body = formatBugReportBody(payload);
  return `mailto:${toEmail}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

export async function submitBugReport(
  payload: BugReportPayload
): Promise<{ ok: true } | { ok: false; error: string }> {
  const catLabel = BUG_CATEGORIES.find((c) => c.id === payload.category)?.labelEn ?? payload.category;
  try {
    const res = await fetch(FORMSUBMIT_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        _subject: `[Alexel Studio · ${catLabel}] ${payload.summary.trim()}`,
        _replyto: payload.email.trim(),
        _url: "https://alexel-studio.netlify.app/help",
        _template: "table",
        _captcha: "false",
        _honey: payload.honey ?? "",
        category: catLabel,
        name: payload.name.trim(),
        email: payload.email.trim(),
        environment: payload.environment.trim(),
        summary: payload.summary.trim(),
        details: payload.details.trim(),
      }),
    });

    if (!res.ok) {
      return { ok: false, error: `HTTP ${res.status}` };
    }

    const data = (await res.json()) as { success?: boolean | string; message?: string };
    const success = data.success === true || data.success === "true";
    if (!success) {
      return { ok: false, error: data.message || "Delivery service rejected request." };
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Network error",
    };
  }
}
