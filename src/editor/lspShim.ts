// Handles LSP server→client requests (workspace/configuration, workspaceFolders, dynamic registration, refresh).
// banyak server (YAML, Prisma, Docker…) memintanya saat start: `workspace/configuration` yang dijawab
// null membuat Prisma crash. Request itu dijawab di sini sebelum sampai ke klien; sisanya lewat biasa.

export interface ShimContext {
  /** Nilai per seksi untuk `workspace/configuration` (mis. { prisma: { enableDiagnostics: true } }). */
  settings: Record<string, unknown> | null;
  rootUri: string;
  rootName: string;
  /** Optional callback triggered when the server requests a Monaco feature refresh. */
  onRefresh?: (kind: "codeLens" | "inlayHint" | "semanticTokens") => void;
}

const HANDLED = /"method"\s*:\s*"(workspace\/configuration|client\/registerCapability|client\/unregisterCapability|window\/workDoneProgress\/create|workspace\/workspaceFolders|workspace\/codeLens\/refresh|workspace\/inlayHint\/refresh|workspace\/semanticTokens\/refresh|workspace\/diagnostic\/refresh|workspace\/inlineValue\/refresh|workspace\/foldingRange\/refresh|window\/showDocument)"/;

/** Ambil nilai bersarang: "yaml.format" → settings.yaml.format; seksi kosong → seluruh objek. */
function section(settings: Record<string, unknown> | null, name: string | undefined): unknown {
  if (!settings) return null;
  if (!name) return settings;
  let cur: unknown = settings;
  for (const part of name.split(".")) {
    if (cur && typeof cur === "object" && part in (cur as Record<string, unknown>)) cur = (cur as Record<string, unknown>)[part];
    else return null;
  }
  return cur;
}

/** Balasan JSON-RPC untuk request server yang kita tangani, atau null bila bukan urusan kita. */
export function answerServerRequest(message: string, ctx: ShimContext): string | null {
  // Cek murah di seluruh pesan sebelum parse JSON penuh (server dapat menaruh "params" sebelum "method").
  if (!HANDLED.test(message)) return null;
  let m: { id?: number | string; method?: string; params?: { items?: { section?: string }[] } };
  try {
    m = JSON.parse(message);
  } catch {
    return null;
  }
  if (m.id === undefined || !m.method) return null;
  let result: unknown;
  switch (m.method) {
    case "workspace/configuration":
      result = (m.params?.items ?? []).map((i) => section(ctx.settings, i.section));
      break;
    case "workspace/workspaceFolders":
      result = [{ uri: ctx.rootUri, name: ctx.rootName }];
      break;
    case "workspace/codeLens/refresh":
      ctx.onRefresh?.("codeLens");
      result = null;
      break;
    case "workspace/inlayHint/refresh":
      ctx.onRefresh?.("inlayHint");
      result = null;
      break;
    case "workspace/semanticTokens/refresh":
      ctx.onRefresh?.("semanticTokens");
      result = null;
      break;
    default:
      result = null; // registerCapability, unregisterCapability, workDoneProgress/create, refresh, showDocument
  }
  return JSON.stringify({ jsonrpc: "2.0", id: m.id, result });
}
