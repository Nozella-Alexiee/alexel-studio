// @vitest-environment happy-dom
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { monacoLanguageFor } from "../editor/monacoLanguages";
import { isAllowedEditorLinkScheme, monaco } from "../editor/monacoSetup";
import { ALEXEL_MONACO_THEME, syncMonacoTheme, toMonacoHex } from "../editor/monacoTheme";
import * as docs from "../editor/documents";
import { api } from "../lib/ipc";

afterAll(async () => {
  await vi.dynamicImportSettled();
});

afterEach(() => vi.restoreAllMocks());

describe("Monaco color normalizer & dynamic theme bridge", () => {
  it("converts #rgb, #rrggbb, rgb/rgba comma & slash syntax, and invalid strings safely", () => {
    expect(toMonacoHex("#abc", "#000000")).toBe("#aabbcc");
    expect(toMonacoHex("#123456", "#000000")).toBe("#123456");
    expect(toMonacoHex("rgba(201, 209, 224, 0.5)", "#000000")).toBe("#c9d1e080");
    expect(toMonacoHex("rgb(255 0 128 / 1)", "#000000")).toBe("#ff0080");
    expect(toMonacoHex("transparent", "#111111")).toBe("#00000000");
    expect(toMonacoHex("not-a-color", "#123456")).toBe("#123456");
  });

  it("defines and applies alexel-dynamic theme across dark and light schemes without throwing", () => {
    const defSpy = vi.spyOn(monaco.editor, "defineTheme");
    const setSpy = vi.spyOn(monaco.editor, "setTheme");

    document.documentElement.dataset.scheme = "dark";
    document.documentElement.style.setProperty("--ed-bg", "#161923");
    document.documentElement.style.setProperty("--ed-active-line", "rgba(201, 209, 224, 0.07)");
    syncMonacoTheme();

    expect(defSpy).toHaveBeenCalledWith(ALEXEL_MONACO_THEME, expect.objectContaining({ base: "vs-dark" }));
    expect(setSpy).toHaveBeenCalledWith(ALEXEL_MONACO_THEME);

    document.documentElement.dataset.scheme = "light";
    syncMonacoTheme();
    expect(defSpy).toHaveBeenLastCalledWith(ALEXEL_MONACO_THEME, expect.objectContaining({ base: "vs" }));
  });
});

describe("Monaco Zero-Trust link opener", () => {
  it("allows only http and https schemes and blocks dangerous URI schemes", () => {
    expect(isAllowedEditorLinkScheme("https")).toBe(true);
    expect(isAllowedEditorLinkScheme("HTTP")).toBe(true);
    expect(isAllowedEditorLinkScheme("javascript")).toBe(false);
    expect(isAllowedEditorLinkScheme("file")).toBe(false);
    expect(isAllowedEditorLinkScheme("data")).toBe(false);
    expect(isAllowedEditorLinkScheme("command")).toBe(false);
  });
});

describe("monacoLanguageFor mapping", () => {
  it("maps core languages, config filenames, and legacy extensions accurately", () => {
    expect(monacoLanguageFor("app.ts").monacoId).toBe("typescript");
    expect(monacoLanguageFor("Comp.tsx").monacoId).toBe("typescriptreact");
    expect(monacoLanguageFor("App.jsx").monacoId).toBe("javascriptreact");
    expect(monacoLanguageFor("main.py").monacoId).toBe("python");
    expect(monacoLanguageFor("lib.rs").monacoId).toBe("rust");
    expect(monacoLanguageFor("index.php").monacoId).toBe("php");
    expect(monacoLanguageFor("README.md").monacoId).toBe("markdown");
    expect(monacoLanguageFor("Dockerfile").monacoId).toBe("dockerfile");
    expect(monacoLanguageFor("deploy.sh").monacoId).toBe("shell");
    expect(monacoLanguageFor("unknown.xyz123").monacoId).toBe("plaintext");
  });
});

describe("Monaco shared ITextModel lifecycle & LF invariant", () => {
  it("normalizes CRLF to LF, shares one ITextModel across split views, preserves undoable indent conversion, and disposes cleanly", async () => {
    docs.registerMonaco(monaco, syncMonacoTheme);
    vi.spyOn(api, "readText").mockResolvedValue({ content: "fn() {\r\n\treturn 1;\r\n}", mtime_ms: 10, eol: "crlf" });

    const doc = await docs.openDocument("/ws/shared.ts");
    expect(doc.model).not.toBeNull();
    expect(doc.eol).toBe("crlf");
    expect(doc.model!.getEOL()).toBe("\n");
    expect(doc.model!.getValue()).toBe("fn() {\n\treturn 1;\n}");

    const modelRef = doc.model!;
    const vStates: Record<number, unknown> = {};
    const makeEditor = (id: number) => {
      let curModel: typeof modelRef | null = null;
      let scroll = 0;
      return {
        getModel: () => curModel,
        setModel: (m: typeof modelRef | null) => {
          curModel = m;
        },
        updateOptions: () => {},
        saveViewState: () => ({ id, scroll }),
        restoreViewState: (s: { scroll?: number }) => {
          scroll = s?.scroll ?? 0;
        },
        getScrollTop: () => (vStates[id] as number) ?? scroll,
        setScrollTop: (n: number) => {
          scroll = n;
          vStates[id] = n;
        },
        getPosition: () => ({ lineNumber: 1, column: 1 }),
      } as unknown as docs.EditorInstance;
    };

    const e0 = makeEditor(0);
    const e1 = makeEditor(1);
    docs.attachView(0, e0);
    docs.attachView(1, e1);
    docs.showInView(0, "/ws/shared.ts");
    docs.showInView(1, "/ws/shared.ts");
    expect(e0.getModel()).toBe(e1.getModel());

    vStates[0] = 42;
    vStates[1] = 128;
    docs.detachFromView(0, "/ws/shared.ts");
    docs.detachFromView(1, "/ws/shared.ts");
    expect(doc.scroll[0]).toBe(42);
    expect(doc.scroll[1]).toBe(128);

    // Undoable indent conversion
    docs.setDocIndent("/ws/shared.ts", 2, true, true);
    expect(modelRef.getValue()).toBe("fn() {\n  return 1;\n}");
    docs.editDocumentText("/ws/shared.ts", "const x = 1;");
    expect(modelRef.getValue()).toBe("const x = 1;");

    // Rename disposes old URI model and creates new URI model
    docs.renameDocument("/ws/shared.ts", "/ws/shared-renamed.ts");
    expect(modelRef.isDisposed()).toBe(true);
    expect(doc.model?.uri.path).toBe("/ws/shared-renamed.ts");
    const newModel = doc.model!;

    // Close disposes new model cleanly
    docs.closeDocument("/ws/shared-renamed.ts");
    expect(newModel.isDisposed()).toBe(true);
    docs.attachView(0, null);
    docs.attachView(1, null);
  });
});
