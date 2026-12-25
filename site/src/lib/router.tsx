import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";

export type RoutePath = "/" | "/download" | "/ecosystem" | "/changelog" | "/docs" | "/help";

const VALID_ROUTES: readonly RoutePath[] = [
  "/",
  "/download",
  "/ecosystem",
  "/changelog",
  "/docs",
  "/help",
];

export function normalizeRoute(pathname: string): RoutePath {
  const clean = pathname.replace(/\/+$/, "") || "/";
  return (VALID_ROUTES as readonly string[]).includes(clean) ? (clean as RoutePath) : "/";
}

interface RouterValue {
  route: RoutePath;
  hash: string;
  navigate: (to: RoutePath, hash?: string) => void;
}

const RouterContext = createContext<RouterValue | null>(null);

export function RouterProvider({ children }: { children: ReactNode }) {
  const [route, setRoute] = useState<RoutePath>(() =>
    typeof window !== "undefined" ? normalizeRoute(window.location.pathname) : "/"
  );
  const [hash, setHash] = useState<string>(() =>
    typeof window !== "undefined" ? window.location.hash : ""
  );

  useEffect(() => {
    const sync = () => {
      setRoute(normalizeRoute(window.location.pathname));
      setHash(window.location.hash);
    };
    window.addEventListener("popstate", sync);
    window.addEventListener("hashchange", sync);
    return () => {
      window.removeEventListener("popstate", sync);
      window.removeEventListener("hashchange", sync);
    };
  }, []);

  const navigate = useCallback((to: RoutePath, nextHash?: string) => {
    const resolvedHash = nextHash ?? "";
    const targetUrl = resolvedHash ? `${to}${resolvedHash}` : to;
    if (typeof window !== "undefined") {
      if (window.location.pathname !== to || window.location.hash !== resolvedHash) {
        window.history.pushState(null, "", targetUrl);
      }
      setRoute(to);
      setHash(resolvedHash);
      if (resolvedHash) {
        requestAnimationFrame(() => {
          const el = document.querySelector(resolvedHash);
          if (el) el.scrollIntoView({ behavior: "smooth" });
        });
      } else {
        window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
      }
    } else {
      setRoute(to);
      setHash(resolvedHash);
    }
  }, []);

  return <RouterContext.Provider value={{ route, hash, navigate }}>{children}</RouterContext.Provider>;
}

export function useRouter(): RouterValue {
  const ctx = useContext(RouterContext);
  if (!ctx) throw new Error("useRouter must be used inside RouterProvider");
  return ctx;
}
