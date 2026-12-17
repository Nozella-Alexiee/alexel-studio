// Penyimpanan memori proyek persisten di `.alexel/memory/memory.json`.
// Terkunci pada workspace yang dipercaya (`isTrustedWorkspace`), menolak symlink keluar,
// dan menolak/menyaring pola rahasia sebelum disimpan.

import fs from "node:fs";
import path from "node:path";
import { isRealPathWithin, isSensitiveFilePath, isTrustedWorkspace, type Ctx } from "../util";

export type MemoryCategory = "architecture" | "convention" | "preference" | "decision";

export interface ProjectMemoryEntry {
  id: string;
  category: MemoryCategory;
  title: string;
  content: string;
  enabled: boolean;
  updatedAt: number;
}

export interface SaveProjectMemoryInput {
  id?: string;
  category: MemoryCategory;
  title: string;
  content: string;
  enabled?: boolean;
}

const VALID_CATEGORIES = new Set<MemoryCategory>(["architecture", "convention", "preference", "decision"]);

// Pola rahasia dasar yang tidak boleh tersimpan di memori proyek.
const SECRET_PATTERNS: RegExp[] = [
  /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}\b/,
  /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bglpat-[A-Za-z0-9_-]{16,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{20,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
  /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|rediss?):\/\/[^\s:@/]+:[^\s@/]+@[^\s/]+/i,
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
];

export function containsSecretPattern(text: string): boolean {
  return SECRET_PATTERNS.some((re) => re.test(text));
}

function memoryFilePath(ctx: Ctx, root: string): { memoryDir: string; filePath: string } {
  if (!root || !isTrustedWorkspace(ctx, root)) {
    throw new Error("Workspace belum dipercaya. Percayai folder dulu untuk memakai Project Memory.");
  }
  const alexelDir = path.join(root, ".alexel");
  const memoryDir = path.join(alexelDir, "memory");
  const filePath = path.join(memoryDir, "memory.json");
  if (fs.existsSync(alexelDir) && !isRealPathWithin(root, alexelDir)) {
    throw new Error("Folder .alexel berada di luar workspace (symlink tidak diizinkan).");
  }
  if (fs.existsSync(memoryDir) && !isRealPathWithin(root, memoryDir)) {
    throw new Error("Folder .alexel/memory berada di luar workspace (symlink tidak diizinkan).");
  }
  return { memoryDir, filePath };
}

function readRawEntries(ctx: Ctx, root: string): ProjectMemoryEntry[] {
  const { memoryDir, filePath } = memoryFilePath(ctx, root);
  if (!fs.existsSync(filePath)) return [];
  const st = fs.lstatSync(filePath);
  if (st.isSymbolicLink() || !st.isFile()) throw new Error("Berkas memory.json tidak boleh berupa symlink.");
  if (!isRealPathWithin(memoryDir, filePath) || isSensitiveFilePath(filePath)) {
    throw new Error("Lokasi berkas memory.json tidak valid.");
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((x): x is ProjectMemoryEntry => !!x && typeof x === "object" && typeof (x as ProjectMemoryEntry).id === "string")
      .map((x) => ({
        id: x.id,
        category: VALID_CATEGORIES.has(x.category) ? x.category : "decision",
        title: String(x.title ?? "").slice(0, 120),
        content: String(x.content ?? "").slice(0, 4000),
        enabled: x.enabled !== false,
        updatedAt: Number(x.updatedAt) || Date.now(),
      }));
  } catch {
    return [];
  }
}

function writeRawEntries(ctx: Ctx, root: string, entries: ProjectMemoryEntry[]): void {
  const { memoryDir, filePath } = memoryFilePath(ctx, root);
  fs.mkdirSync(memoryDir, { recursive: true });
  if (!isRealPathWithin(root, memoryDir)) throw new Error("Path .alexel/memory tidak valid.");
  const st = fs.lstatSync(filePath, { throwIfNoEntry: false });
  if (st?.isSymbolicLink()) throw new Error("Berkas memory.json tidak boleh berupa symlink.");
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(entries, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, filePath);
}

export function listProjectMemory(ctx: Ctx, root?: string | null): { entries: ProjectMemoryEntry[]; trusted: boolean } {
  if (!root || !isTrustedWorkspace(ctx, root)) return { entries: [], trusted: false };
  try {
    return { entries: readRawEntries(ctx, root), trusted: true };
  } catch {
    return { entries: [], trusted: true };
  }
}

export function saveProjectMemory(ctx: Ctx, root: string, input: SaveProjectMemoryInput): ProjectMemoryEntry {
  const title = input.title.trim().slice(0, 120);
  const content = input.content.trim().slice(0, 4000);
  if (!title || !content) throw new Error("Judul dan isi memori proyek tidak boleh kosong.");
  if (containsSecretPattern(title) || containsSecretPattern(content)) {
    throw new Error("Memori proyek menolak API key, token, atau private key. Simpan rahasia hanya di OS Keychain.");
  }
  const category: MemoryCategory = VALID_CATEGORIES.has(input.category) ? input.category : "decision";
  const entries = readRawEntries(ctx, root);
  const id = input.id?.trim() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const entry: ProjectMemoryEntry = {
    id,
    category,
    title,
    content,
    enabled: input.enabled !== false,
    updatedAt: Date.now(),
  };
  const idx = entries.findIndex((e) => e.id === id);
  if (idx >= 0) entries[idx] = entry;
  else entries.unshift(entry);
  writeRawEntries(ctx, root, entries);
  return entry;
}

export function deleteProjectMemory(ctx: Ctx, root: string, id: string): boolean {
  const entries = readRawEntries(ctx, root);
  const next = entries.filter((e) => e.id !== id);
  if (next.length === entries.length) return false;
  writeRawEntries(ctx, root, next);
  return true;
}

/** Susun ringkasan memori proyek (maksimal ~6 KB) untuk disisipkan ke konteks agen AI. */
export function readProjectMemoryContext(ctx: Ctx, root?: string | null, opts?: { maxChars?: number }): string {
  if (!root || !isTrustedWorkspace(ctx, root)) return "";
  const maxChars = Math.max(500, Math.min(12_000, opts?.maxChars ?? 6_000));
  let entries: ProjectMemoryEntry[];
  try {
    entries = readRawEntries(ctx, root).filter((e) => e.enabled);
  } catch {
    return "";
  }
  if (!entries.length) return "";
  const parts: string[] = [];
  let used = 0;
  for (const e of entries) {
    const line = `- [${e.category}] **${e.title}**: ${e.content}`;
    if (used + line.length + 1 > maxChars) break;
    parts.push(line);
    used += line.length + 1;
  }
  return parts.join("\n");
}
