// Minimal DOM polyfills so monaco-editor imports cleanly inside happy-dom / minimal WebKit environments.

if (typeof window !== "undefined") {
  window.matchMedia ??= (() => ({
    matches: false,
    media: "",
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

if (typeof document !== "undefined") {
  document.queryCommandSupported ??= () => false;
}

const g = globalThis as Record<string, unknown>;
g.CSS ??= { escape: (s: string) => String(s).replace(/([^\w-])/g, "\\$1") };
g.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
