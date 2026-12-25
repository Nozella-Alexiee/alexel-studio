import { useEffect, type RefObject } from "react";

/**
 * Linear / Apple-style spring-sliding active pill indicator (layoutId equivalent).
 * Measures the selected [role="tab"][aria-selected="true"] inside containerRef and
 * updates the single .spring-pill child purely via CSSOM transform/size (zero inline JSX styles).
 */
export function useSpringTabs(
  containerRef: RefObject<HTMLDivElement | null>,
  pillRef: RefObject<HTMLSpanElement | null>,
  activeKey: string
) {
  useEffect(() => {
    const container = containerRef.current;
    const pill = pillRef.current;
    if (!container || !pill) return;

    const place = () => {
      const active = container.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
      if (!active) return;
      const x = active.offsetLeft;
      const y = active.offsetTop;
      const w = active.offsetWidth;
      const h = active.offsetHeight;
      pill.style.transform = `translate3d(${x}px, ${y}px, 0)`;
      pill.style.width = `${w}px`;
      pill.style.height = `${h}px`;
      pill.style.opacity = "1";
    };

    place();
    window.addEventListener("resize", place, { passive: true });
    return () => window.removeEventListener("resize", place);
  }, [containerRef, pillRef, activeKey]);
}
