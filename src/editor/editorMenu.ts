// Editor context menu: quick fixes, navigation/refactoring, selection, and clipboard actions for Monaco.

import { prettyKeys } from "../app/commands";
import { openMenu, type MenuItem } from "../components/Overlays";
import { hostProviders } from "../exthost/features";
import { tl } from "../i18n";
import { call } from "../lib/ipc";
import { activeTab } from "../state/store";
import { shownPath, viewOf, type EditorInstance } from "./documents";
import { prettierParser } from "./prettierFormat";

function matchEditor(target: EventTarget | null, editorEl?: Element | null): { view: EditorInstance; path: string | null } | null {
  for (const g of [0, 1]) {
    const v = viewOf(g);
    if (!v) continue;
    const dom = v.getDomNode();
    if (!dom) continue;
    if ((editorEl && dom === editorEl) || (target instanceof Node && dom.contains(target))) {
      return { view: v, path: shownPath(g) ?? (activeTab()?.kind === "text" ? activeTab()!.id : null) };
    }
  }
  return null;
}

export function openEditorMenu(e: MouseEvent, editorEl?: Element | null): boolean {
  const matched = matchEditor(e.target, editorEl);
  if (!matched) return false;
  const { view, path } = matched;
  const hasSel = !(view.getSelection()?.isEmpty() ?? true);
  const edit = (action: string) => () => {
    view.focus();
    void call("edit_action", { action });
  };
  const has = (kind: string) => !!path && hostProviders(kind, path).length > 0;
  const items: MenuItem[] = [
    { label: tl("Aksi cepat / perbaikan"), keys: prettyKeys("Mod+."), run: () => void import("../app/editorCommands").then((m) => m.quickFix()) },
    { label: "", separator: true },
    { label: tl("Ke definisi"), keys: "F12", disabled: !path, run: () => void import("../app/editorCommands").then((m) => m.definition()) },
    { label: tl("Intip definisi"), keys: prettyKeys("Alt+F12"), disabled: !path, run: () => void import("../app/editorCommands").then((m) => m.peekDefinition()) },
    { label: tl("Cari semua referensi"), keys: prettyKeys("Shift+F12"), disabled: !path && !has("references"), run: () => void import("../app/editorCommands").then((m) => m.references()) },
    { label: tl("Tampilkan Call Hierarchy"), keys: prettyKeys("Shift+Alt+H"), disabled: !path, run: () => void import("../app/commands").then((m) => m.openCallHierarchyAtCursor()) },
    { label: tl("Tampilkan Type Hierarchy"), disabled: !path, run: () => void import("./typeHierarchy").then((m) => m.showTypeHierarchyForActive()) },
    { label: tl("Ganti nama simbol"), keys: "F2", disabled: !path && !has("rename"), run: () => void import("../app/editorCommands").then((m) => m.rename()) },
    { label: tl("Rapikan dokumen"), keys: prettyKeys("Shift+Alt+F"), disabled: !path && !has("formatting") && !(path && prettierParser(path)), run: () => void import("../app/editorCommands").then((m) => m.format()) },
    { label: "", separator: true },
    { label: tl("Perluas seleksi AST"), keys: prettyKeys("Shift+Alt+Right"), run: () => void import("../app/editorCommands").then((m) => m.expandSelection()) },
    { label: tl("Perkecil seleksi AST"), keys: prettyKeys("Shift+Alt+Left"), run: () => void import("../app/editorCommands").then((m) => m.shrinkSelection()) },
    { label: "", separator: true },
    { label: tl("Potong"), keys: prettyKeys("Mod+X"), disabled: !hasSel, run: edit("cut") },
    { label: tl("Salin"), keys: prettyKeys("Mod+C"), disabled: !hasSel, run: edit("copy") },
    { label: tl("Tempel"), keys: prettyKeys("Mod+V"), run: edit("paste") },
    { label: tl("Pilih semua"), keys: prettyKeys("Mod+A"), run: edit("selectAll") },
  ];
  openMenu(e, items);
  return true;
}
