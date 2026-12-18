// Pratinjau ganti nama simbol: daftar perubahan dari server bahasa ditampilkan dulu
// sebelum diterapkan ke semua berkas.

import { workspaceEditToEdits, type WireEdit } from "./codeActions";

export interface RenameFileEdits {
  uri: string;
  edits: WireEdit[];
}

export interface RenamePreviewItem {
  label: string;
  description?: string;
  detail?: string;
}

/** Ubah WorkspaceEdit hasil `textDocument/rename` menjadi daftar edit per berkas. */
export function renameWorkspaceEdit(edit: unknown): RenameFileEdits[] {
  return workspaceEditToEdits(edit);
}

/** Total perubahan di semua berkas. */
export function countRenameEdits(files: RenameFileEdits[]): number {
  return files.reduce((n, f) => n + f.edits.length, 0);
}

/** Daftar item quick pick: satu baris per perubahan, dikelompokkan per berkas. */
export function renamePreviewItems(files: RenameFileEdits[], pathOf: (uri: string) => string, maxItems = 200): RenamePreviewItem[] {
  const items: RenamePreviewItem[] = [];
  let total = 0;
  const sorted = [...files].sort((a, b) => pathOf(a.uri).localeCompare(pathOf(b.uri)));
  for (const f of sorted) {
    const path = pathOf(f.uri);
    const edits = [...f.edits].sort((a, b) => a.range.s.l - b.range.s.l || a.range.s.c - b.range.s.c);
    for (const e of edits) {
      total++;
      if (items.length >= maxItems) continue;
      items.push({
        label: `${path}:${e.range.s.l + 1}:${e.range.s.c + 1}`,
        description: `→ ${e.newText.replace(/\r?\n/g, "⏎")}`,
      });
    }
  }
  if (total > maxItems) items.push({ label: `… +${total - maxItems}`, description: "" });
  return items;
}

/** Judul quick pick ringkas: jumlah perubahan dan jumlah berkas. */
export function renamePreviewTitle(files: RenameFileEdits[]): { count: number; files: number } {
  return { count: countRenameEdits(files), files: files.length };
}
