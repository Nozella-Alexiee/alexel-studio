// Penjadwalan tugas non-kritis setelah frame pertama tergambar (first paint).

let firstPaintDone = false;

export function markFirstPaint(): void {
  firstPaintDone = true;
}

export function isFirstPaintDone(): boolean {
  return firstPaintDone;
}

/**
 * Jalankan callback setelah first paint selesai dan browser berada di fase idle.
 * Mengembalikan fungsi pembatalan untuk cleanup effect React.
 */
export function afterFirstPaint(fn: () => void, timeout = 1500): () => void {
  let cancelled = false;
  let raf1 = 0;
  let raf2 = 0;
  let idleId: number | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const invoke = () => {
    if (cancelled) return;
    firstPaintDone = true;
    fn();
  };

  const scheduleIdle = () => {
    if (cancelled) return;
    const ric = typeof window !== "undefined" ? (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback : undefined;
    if (typeof ric === "function") {
      idleId = ric(invoke, { timeout });
    } else {
      timer = setTimeout(invoke, 50);
    }
  };

  if (typeof requestAnimationFrame === "function") {
    raf1 = requestAnimationFrame(() => {
      if (cancelled) return;
      raf2 = requestAnimationFrame(scheduleIdle);
    });
  } else {
    timer = setTimeout(invoke, 50);
  }

  return () => {
    cancelled = true;
    if (typeof cancelAnimationFrame === "function") {
      if (raf1) cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
    }
    const cic = typeof window !== "undefined" ? (window as Window & { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback : undefined;
    if (idleId !== null && typeof cic === "function") cic(idleId);
    if (timer !== null) clearTimeout(timer);
  };
}
