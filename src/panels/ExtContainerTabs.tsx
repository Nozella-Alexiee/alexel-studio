// Tab per wadah tampilan ekstensi di panel kanan (seperti secondary sidebar VS Code).
// Ekstensi AI yang sudah memiliki driver native di panel AI (mis. anthropic.claude-code, openai.chatgpt)
// otomatis disembunyikan dari bar tab atas agar tidak dobel, dan tetap bisa dibuka lewat menu overflow.

import { Layers } from "lucide-react";
import { isNativeBackedExtension } from "../agents/registry";
import { useExtContainers, type ExtContainer } from "../exthost/views";
import { setLayout, useStore } from "../state/store";

/** Daftar wadah ekstensi yang tampil di panel kanan (mengecualikan ekstensi AI yang sudah punya driver native). */
export function useVisibleExtContainers(all = false): ExtContainer[] {
  return useExtContainers().filter((c) => (all || c.location !== "activitybar") && !isNativeBackedExtension(c.owner));
}

/** Daftar wadah ekstensi AI native-backed (mis. Claude Code / Codex webview) yang disembunyikan dari bar atas. */
export function useHiddenNativeExtContainers(): ExtContainer[] {
  return useExtContainers().filter((c) => isNativeBackedExtension(c.owner));
}

/** Apakah ada wadah ekstensi non-duplikat yang tampil di panel kanan. */
export function useHasVisibleRightExtContainers(all = false): boolean {
  return useVisibleExtContainers(all).length > 0;
}

/** Wadah yang sedang dipilih (mencakup wadah tersembunyi jika user membukanya manual lewat overflow). */
export function useActiveContainer(all = false): ExtContainer | null {
  const allContainers = useExtContainers().filter((c) => all || c.location !== "activitybar");
  const visible = allContainers.filter((c) => !isNativeBackedExtension(c.owner));
  const chosen = useStore((s) => s.layouts[s.settings.design]?.extContainer);
  return allContainers.find((c) => c.id === chosen) ?? visible[0] ?? allContainers[0] ?? null;
}

export function ContainerIcon({ c, size = 14 }: { c: ExtContainer; size?: number }) {
  if (!c.icon) return <Layers size={size} aria-hidden />;
  // Ikon SVG ekstensi biasanya satu warna: dipakai sebagai mask supaya ikut warna teks.
  return <span className="ext-container-icon" aria-hidden style={{ width: size, height: size, WebkitMaskImage: `url("${c.icon}")`, maskImage: `url("${c.icon}")` }} />;
}

/** Tab per ekstensi non-duplikat di panel kanan. */
export function ExtContainerTabs({ all = false }: { all?: boolean }) {
  const visible = useVisibleExtContainers(all);
  const l = useStore((s) => s.layouts[s.settings.design]);
  const active = useActiveContainer(all);
  // Jika user sengaja membuka webview ekstensi native-backed lewat menu overflow, tampilkan tab sementara agar jelas konteksnya.
  const list = l?.rightView === "extviews" && active && !visible.some((c) => c.id === active.id) ? [...visible, active] : visible;
  return (
    <>
      {list.map((c) => {
        const on = l?.rightView === "extviews" && active?.id === c.id;
        return (
          <button key={c.id} role="tab" aria-selected={on} className={`ext-container-tab ${on ? "is-on" : ""}`} title={c.title} onClick={() => setLayout({ right: true, rightView: "extviews", extContainer: c.id })}>
            <ContainerIcon c={c} size={13} />
            <span>{c.title.toUpperCase()}</span>
          </button>
        );
      })}
    </>
  );
}

/** Wadah activitybar (sidebar kiri di VS Code) untuk rail kiri (tetap mengecualikan ekstensi AI native-backed). */
export function useSidebarContainers(): ExtContainer[] {
  return useExtContainers().filter((c) => c.location === "activitybar" && !isNativeBackedExtension(c.owner));
}
