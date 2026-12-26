// Live LSP workspace diagnostics cache shared between renderer IPC (`set_workspace_diagnostics`)
// and the built-in Alexel Studio MCP server (`ide_diagnostics`, `alexel://diagnostics`).

import path from "node:path";

export interface WorkspaceDiagnostic {
  file: string;
  line: number;
  col?: number;
  severity: "error" | "warning" | "info" | "hint";
  message: string;
  source?: string;
}

const diagnosticsByRoot = new Map<string, WorkspaceDiagnostic[]>();

function normRootKey(root: string): string {
  const resolved = path.resolve(root);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

export function setWorkspaceDiagnostics(root: string, items: WorkspaceDiagnostic[]): void {
  if (!root) return;
  const key = normRootKey(root);
  diagnosticsByRoot.set(
    key,
    (Array.isArray(items) ? items : []).map((d) => ({
      file: String(d.file ?? ""),
      line: Math.max(1, Number(d.line) || 1),
      ...(typeof d.col === "number" ? { col: Math.max(1, d.col) } : {}),
      severity: d.severity === "error" || d.severity === "warning" || d.severity === "info" || d.severity === "hint" ? d.severity : "error",
      message: String(d.message ?? ""),
      ...(d.source ? { source: String(d.source) } : {}),
    }))
  );
}

export function getWorkspaceDiagnostics(root: string, file?: string): WorkspaceDiagnostic[] {
  if (!root) return [];
  const key = normRootKey(root);
  const all = diagnosticsByRoot.get(key) ?? [];
  if (!file || !file.trim()) return all.slice();
  const absTarget = path.resolve(root, file.trim());
  const relTarget = path.relative(path.resolve(root), absTarget).split(path.sep).join("/");
  const norm = (s: string) => (process.platform === "win32" ? s.toLowerCase() : s);
  const wantAbs = norm(absTarget);
  const wantRel = norm(relTarget);
  return all.filter((d) => {
    const dAbs = norm(path.resolve(root, d.file));
    const dRel = norm(d.file.replace(/\\/g, "/").replace(/^\.\//, ""));
    return dAbs === wantAbs || dRel === wantRel;
  });
}
