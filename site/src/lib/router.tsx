import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { buildJsonLd, ROUTE_SEO, type SeoRoutePath } from "../data/seo";

export type RoutePath = SeoRoutePath;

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

function setMetaContent(selector: string, content: string) {
  const el = document.querySelector<HTMLMetaElement>(selector);
  if (el) el.setAttribute("content", content);
}

export function applyRouteSeo(route: RoutePath) {
  if (typeof document === "undefined") return;
  const meta = ROUTE_SEO[route];
  document.title = meta.title;
  setMetaContent('meta[name="description"]', meta.description);
  setMetaContent('meta[property="og:url"]', meta.canonical);
  setMetaContent('meta[property="og:title"]', meta.title);
  setMetaContent('meta[property="og:description"]', meta.description);
  setMetaContent('meta[name="twitter:title"]', meta.title);
  setMetaContent('meta[name="twitter:description"]', meta.description);
  const canonicalEl = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (canonicalEl) canonicalEl.setAttribute("href", meta.canonical);
  const ldEl = document.getElementById("ld-json");
  if (ldEl) ldEl.textContent = JSON.stringify(buildJsonLd(route));
}

export function handleNavClick(
  e: ReactMouseEvent<HTMLAnchorElement>,
  navigate: (to: RoutePath, hash?: string) => void,
  to: RoutePath,
  hash?: string,
  after?: () => void
) {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
    return;
  }
  e.preventDefault();
  after?.();
  navigate(to, hash);
}

interface RouterValue {
  route: RoutePath;
  hash: string;
  navigate: (to: RoutePath, hash?: string) => void;
}

const RouterContext = createContext<RouterValue | null>(null);

interface RouterProviderProps {
  children: ReactNode;
  initialRoute?: RoutePath;
  initialHash?: string;
}

export function RouterProvider({ children, initialRoute, initialHash }: RouterProviderProps) {
  const [route, setRoute] = useState<RoutePath>(() =>
    initialRoute ?? (typeof window !== "undefined" ? normalizeRoute(window.location.pathname) : "/")
  );
  const [hash, setHash] = useState<string>(() =>
    initialHash ?? (typeof window !== "undefined" ? window.location.hash : "")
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

  useEffect(() => {
    applyRouteSeo(route);
  }, [route]);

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
          const id = resolvedHash.slice(1);
          const el = id ? document.getElementById(id) : null;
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
