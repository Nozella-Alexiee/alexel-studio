// Pure Git blame text formatter for Monaco inline blame decorations.

import { tl } from "../i18n";
import { timeAgo } from "../lib/format";
import type { BlameInfo } from "../lib/types";

const ZERO = /^0+$/;

/** Annotation text for 1-based `line`, or null if unavailable. */
export function blameText(info: BlameInfo | null, line: number): string | null {
  const sha = info?.lines[line - 1];
  if (!sha) return null;
  if (ZERO.test(sha)) return tl("Belum di-commit");
  const c = info!.commits[sha];
  if (!c) return null;
  return `${c.author}, ${timeAgo(c.time_s * 1000)} · ${c.summary}`;
}
