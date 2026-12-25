import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { DICTIONARIES, detectInitialLang, type Lang, type TranslationKey } from "../data/i18n";
import { detectPlatformAsync, detectPlatformFromUA, type DetectedPlatform } from "../data/releases";

export type WorkbenchTabId = "editor" | "db" | "http" | "docker" | "notebook" | "browser" | "remote" | "ai";

interface AppContextValue {
  lang: Lang;
  setLang: (next: Lang) => void;
  toggleLang: () => void;
  t: (key: TranslationKey) => string;
  platform: DetectedPlatform;
  cmdOpen: boolean;
  setCmdOpen: (open: boolean) => void;
  workbenchTab: WorkbenchTabId;
  setWorkbenchTab: (tab: WorkbenchTabId) => void;
  copyText: (text: string, label?: string) => void;
  showToast: (message: string) => void;
}

const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(detectInitialLang);
  const [platform, setPlatform] = useState<DetectedPlatform>(() =>
    detectPlatformFromUA(typeof navigator !== "undefined" ? navigator.userAgent : "")
  );
  const [cmdOpen, setCmdOpen] = useState(false);
  const [workbenchTab, setWorkbenchTab] = useState<WorkbenchTabId>("editor");
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toastTimer = useRef<number | null>(null);

  useEffect(() => {
    document.documentElement.lang = lang;
    try {
      localStorage.setItem("alexel.lang", lang);
    } catch {
      // Ignore restricted storage
    }
  }, [lang]);

  useEffect(() => {
    let active = true;
    detectPlatformAsync().then((res) => {
      if (active) setPlatform(res);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCmdOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const setLang = useCallback((next: Lang) => setLangState(next), []);
  const toggleLang = useCallback(() => setLangState((prev) => (prev === "en" ? "id" : "en")), []);
  const t = useCallback((key: TranslationKey) => DICTIONARIES[lang][key], [lang]);

  const showToast = useCallback((message: string) => {
    setToastMsg(message);
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToastMsg(null), 2200);
  }, []);

  const copyText = useCallback(
    (text: string, label = "Copied to clipboard") => {
      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(text).catch(() => {});
      }
      showToast(label);
    },
    [showToast]
  );

  return (
    <AppContext.Provider
      value={{
        lang,
        setLang,
        toggleLang,
        t,
        platform,
        cmdOpen,
        setCmdOpen,
        workbenchTab,
        setWorkbenchTab,
        copyText,
        showToast,
      }}
    >
      {children}
      {toastMsg && (
        <div className="toast" role="status" aria-live="polite">
          {toastMsg}
        </div>
      )}
    </AppContext.Provider>
  );
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error("useApp must be used inside AppProvider");
  return ctx;
}
