import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { evaluateCartBuffer, INITIAL_WORKBENCH_CODE, QUICK_FIX_CODE, tokenizeTs } from "../lib/safeSandbox";
import { DICTIONARIES } from "../data/i18n";
import { detectPlatformFromUA, downloadUrlFor, PLATFORM_GROUPS, RELEASE_VERSION } from "../data/releases";
import { normalizeRoute } from "../lib/router";
import { filterCommands, type PaletteCommand } from "../components/CommandPalette";
import { DOCS_ARTICLES } from "../data/docs";
import { DESIGN_THEMES, ECOSYSTEM_ITEMS, KEYCAP_SLIDES } from "../data/ecosystem";
import { CHANGELOG_RELEASES } from "../data/changelog";
import { HELP_GUIDES, SUPPORT_EMAIL } from "../data/help";
import { buildBugReportMailto, validateBugReport } from "../lib/helpReport";
import { buildJsonLd, buildSitemapXml, HOME_FAQS, ROUTE_SEO, SEO_ROUTES } from "../data/seo";

describe("safeSandbox zero-eval evaluator", () => {
  it("computes initial coffee shop cart totals accurately", () => {
    const res = evaluateCartBuffer(INITIAL_WORKBENCH_CODE);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.sub).toBe(118_000);
      expect(res.discount).toBe(11_800);
      expect(res.tax).toBe(11_682);
      expect(res.total).toBe(117_882);
      expect(res.diagnostics.length).toBe(1);
    }
  });

  it("removes implicit-any diagnostic once quick-fix types are applied", () => {
    const res = evaluateCartBuffer(QUICK_FIX_CODE);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.diagnostics).toEqual([]);
      expect(res.total).toBe(117_882);
    }
  });

  it("responds dynamically when user edits qty and TAX_RATE", () => {
    const edited = INITIAL_WORKBENCH_CODE.replace("qty: 2", "qty: 3").replace("0.11", "0.10");
    const res = evaluateCartBuffer(edited);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.sub).toBe(38_000 * 3 + 42_000);
      expect(res.taxRate).toBe(0.1);
    }
  });

  it("reports clean syntax error on unclosed delimiter", () => {
    const res = evaluateCartBuffer("const TAX_RATE = 0.11; const items = [{ name: 'a', price: 1, qty: 1 }");
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.message).toContain("Unclosed");
    }
  });

  it("tokenizes TypeScript cleanly while preserving exact source text", () => {
    const lines = tokenizeTs(INITIAL_WORKBENCH_CODE);
    const reconstructed = lines.map((line) => line.map((t) => t.text).join("")).join("\n");
    expect(reconstructed).toBe(INITIAL_WORKBENCH_CODE);
    const flat = lines.flat();
    expect(flat.some((t) => t.kind === "comment" && t.text.startsWith("//"))).toBe(true);
    expect(flat.some((t) => t.kind === "kw" && t.text === "const")).toBe(true);
    expect(flat.some((t) => t.kind === "str" && t.text.includes("V60"))).toBe(true);
    expect(flat.some((t) => t.kind === "num" && t.text === "0.11")).toBe(true);
    expect(flat.some((t) => t.kind === "fn" && t.text === "calculateTotal")).toBe(true);
  });
});

describe("i18n EN / ID key parity", () => {
  it("has 100% matching translation keys and non-empty values", () => {
    const enKeys = Object.keys(DICTIONARIES.en).sort();
    const idKeys = Object.keys(DICTIONARIES.id).sort();
    expect(idKeys).toEqual(enKeys);
    for (const k of enKeys as Array<keyof typeof DICTIONARIES.en>) {
      expect(DICTIONARIES.en[k].trim().length).toBeGreaterThan(0);
      expect(DICTIONARIES.id[k].trim().length).toBeGreaterThan(0);
    }
  });

  it("credits Alexander verbatim in author metadata", () => {
    expect(DICTIONARIES.en["author.credit"]).toBe("Built by Alexander");
    expect(DICTIONARIES.id["author.credit"]).toBe("Built by Alexander");
  });
});

describe("releases metadata & OS detection", () => {
  it("points all 7 installer download URLs to v5.7.2 with valid SHA-256 digests when published", () => {
    expect(RELEASE_VERSION).toBe("v5.7.2");
    expect(CHANGELOG_RELEASES[0].version).toBe("v5.7.2");
    expect(CHANGELOG_RELEASES[0].latest).toBe(true);
    const allAssets = PLATFORM_GROUPS.flatMap((g) => g.assets);
    expect(allAssets.length).toBe(7);
    for (const asset of allAssets) {
      expect(asset.sha256 === "" || /^[a-f0-9]{64}$/.test(asset.sha256)).toBe(true);
      expect(asset.sizeBytes).toBeGreaterThan(50_000_000);
      expect(downloadUrlFor(asset)).toBe(
        `https://github.com/Nozella-Alexiee/alexel-studio/releases/download/${RELEASE_VERSION}/${asset.filename}`
      );
    }
  });

  it("detects macOS, Windows, and Linux platforms accurately", () => {
    expect(detectPlatformFromUA("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", "arm").asset.id).toBe(
      "mac-arm64"
    );
    expect(detectPlatformFromUA("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", "x86").asset.id).toBe(
      "mac-x64"
    );
    expect(detectPlatformFromUA("Mozilla/5.0 (Windows NT 10.0; Win64; x64)").asset.id).toBe("win-x64");
    expect(detectPlatformFromUA("Mozilla/5.0 (X11; Linux x86_64)").asset.id).toBe("linux-appimage");
  });
});

describe("router, v5.6.0 ecosystem & command palette", () => {
  it("normalizes trailing slashes and unknown routes safely", () => {
    expect(normalizeRoute("/download/")).toBe("/download");
    expect(normalizeRoute("/ecosystem")).toBe("/ecosystem");
    expect(normalizeRoute("/changelog")).toBe("/changelog");
    expect(normalizeRoute("/docs")).toBe("/docs");
    expect(normalizeRoute("/docs/")).toBe("/docs");
    expect(normalizeRoute("/help")).toBe("/help");
    expect(normalizeRoute("/help/")).toBe("/help");
    expect(normalizeRoute("/unknown-path")).toBe("/");
  });

  it("ships complete bilingual help guides aligned with v5.6.0 Open VSX / MCP architecture", () => {
    const ids = new Set<string>();
    expect(HELP_GUIDES.length).toBeGreaterThanOrEqual(8);
    for (const g of HELP_GUIDES) {
      expect(ids.has(g.id)).toBe(false);
      ids.add(g.id);
      expect(g.titleEn.trim().length).toBeGreaterThan(0);
      expect(g.titleId.trim().length).toBeGreaterThan(0);
      expect(g.stepsEn.length).toBeGreaterThanOrEqual(3);
      expect(g.stepsId.length).toBeGreaterThanOrEqual(3);
    }
    const helpBlob = JSON.stringify(HELP_GUIDES).toLowerCase();
    expect(helpBlob).not.toContain("gemini cli");
    expect(helpBlob).not.toContain("antigravity");
    expect(helpBlob).toContain("open vsx");
    expect(helpBlob).toContain("~/.claude/ide");
  });

  it("validates bug reports and targets nongzel52@gmail.com mailto fallback", () => {
    expect(
      validateBugReport(
        { name: "", email: "bad", category: "bug", environment: "macOS", summary: "hi", details: "short" },
        "id"
      )
    ).not.toBeNull();
    expect(
      validateBugReport(
        {
          name: "Alex",
          email: "user@example.com",
          category: "bug",
          environment: "macOS arm64 · v5.7.2",
          summary: "Crash when opening diff",
          details: "1. Open repo 2. Click diff panel 3. Window freezes.",
        },
        "en"
      )
    ).toBeNull();

    const href = buildBugReportMailto({
      name: "Alex",
      email: "user@example.com",
      category: "bug",
      environment: "macOS arm64",
      summary: "Menu bug",
      details: "Repro steps here with plenty of detail.",
    });
    expect(SUPPORT_EMAIL).toBe("nongzel52@gmail.com");
    expect(href.startsWith("mailto:nongzel52@gmail.com?")).toBe(true);
    expect(href).toContain("Menu%20bug");
  });

  it("ships complete bilingual EN/ID documentation articles with unique ids", () => {
    const ids = new Set<string>();
    expect(DOCS_ARTICLES.length).toBeGreaterThanOrEqual(6);
    for (const doc of DOCS_ARTICLES) {
      expect(ids.has(doc.id)).toBe(false);
      ids.add(doc.id);
      expect(doc.titleEn.trim().length).toBeGreaterThan(0);
      expect(doc.titleId.trim().length).toBeGreaterThan(0);
      expect(doc.sections.length).toBeGreaterThan(0);
      for (const sec of doc.sections) {
        expect(sec.bodyEn.trim().length).toBeGreaterThan(0);
        expect(sec.bodyId.trim().length).toBeGreaterThan(0);
      }
    }
  });

  it("reflects v5.6.0 pure local-first Open VSX / .vsix + decoupled MCP Hub without built-in AI agents", () => {
    const ecoIds = ECOSYSTEM_ITEMS.map((i) => i.id);
    expect(ecoIds).toContain("openvsx");
    expect(ecoIds).toContain("vsix-offline");
    expect(ecoIds).toContain("builtin-mcp");
    expect(ecoIds).toContain("claude-ide-bridge");
    expect(ecoIds).not.toContain("antigravity");
    expect(ecoIds).not.toContain("byok-ollama");
    expect(KEYCAP_SLIDES.length).toBe(5);
    expect(KEYCAP_SLIDES.some((s) => s.src.includes("v5-ai"))).toBe(false);
    expect(DESIGN_THEMES.length).toBe(8);

    const docsBlob = JSON.stringify(DOCS_ARTICLES).toLowerCase();
    const clBlob = JSON.stringify(CHANGELOG_RELEASES).toLowerCase();
    const i18nBlob = JSON.stringify(DICTIONARIES).toLowerCase();
    expect(docsBlob).not.toContain("gemini cli");
    expect(docsBlob).not.toContain("antigravity");
    expect(clBlob).not.toContain("gemini cli");
    expect(i18nBlob).not.toContain("antigravity");
    expect(i18nBlob).not.toContain("ollama");
  });

  it("filters command palette items by label, badge, and keywords", () => {
    const sample: PaletteCommand[] = [
      { id: "1", label: "Download Matrix", badge: "Page", keywords: "dmg exe", run: () => {} },
      { id: "2", label: "Copy SHA-256", badge: "Verify", keywords: "checksum hash", run: () => {} },
    ];
    expect(filterCommands(sample, "checksum")).toHaveLength(1);
    expect(filterCommands(sample, "page")).toHaveLength(1);
    expect(filterCommands(sample, "")).toHaveLength(2);
  });

  it("contains zero raw HTML5 &nearr; entities in site/src", () => {
    const srcDir = path.resolve(process.cwd(), "src");
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
          const text = fs.readFileSync(full, "utf8");
          if (text.includes("&nearr;")) hits.push(path.relative(srcDir, full));
        }
      }
    };
    walk(srcDir);
    expect(hits).toEqual([]);
  });
});

describe("SEO metadata, structured data & crawlability", () => {
  it("defines unique title, description, and canonical URL for every public route", () => {
    const titles = new Set<string>();
    const canonicals = new Set<string>();
    for (const route of SEO_ROUTES) {
      const meta = ROUTE_SEO[route];
      expect(meta.title).toContain("Alexel Studio");
      expect(meta.description.length).toBeGreaterThan(60);
      expect(meta.canonical.startsWith("https://alexelstudio.my.id/")).toBe(true);
      expect(titles.has(meta.title)).toBe(false);
      expect(canonicals.has(meta.canonical)).toBe(false);
      titles.add(meta.title);
      canonicals.add(meta.canonical);
    }
  });

  it("emits valid JSON-LD graphs including SoftwareApplication, FAQPage, and BreadcrumbList", () => {
    const homeLd = buildJsonLd("/");
    const homeGraph = homeLd["@graph"] as Array<Record<string, unknown>>;
    expect(homeGraph.some((n) => n["@type"] === "WebSite")).toBe(true);
    expect(homeGraph.some((n) => n["@type"] === "SoftwareApplication")).toBe(true);
    const faq = homeGraph.find((n) => n["@type"] === "FAQPage");
    expect(faq).toBeDefined();
    expect((faq?.mainEntity as unknown[]).length).toBe(HOME_FAQS.length);

    const dlLd = buildJsonLd("/download");
    const dlGraph = dlLd["@graph"] as Array<Record<string, unknown>>;
    expect(dlGraph.some((n) => n["@type"] === "BreadcrumbList")).toBe(true);
    expect(dlGraph.some((n) => n["@type"] === "FAQPage")).toBe(true);
  });

  it("ships matching robots.txt and sitemap.xml in public/", () => {
    const robotsPath = path.resolve(process.cwd(), "public/robots.txt");
    const sitemapPath = path.resolve(process.cwd(), "public/sitemap.xml");
    const robots = fs.readFileSync(robotsPath, "utf8");
    const sitemap = fs.readFileSync(sitemapPath, "utf8");
    expect(robots).toContain("Allow: /");
    expect(robots).toContain("Sitemap: https://alexelstudio.my.id/sitemap.xml");
    expect(sitemap).toBe(buildSitemapXml());
    for (const route of SEO_ROUTES) {
      expect(sitemap).toContain(`<loc>${ROUTE_SEO[route].canonical}</loc>`);
    }
  });
});
