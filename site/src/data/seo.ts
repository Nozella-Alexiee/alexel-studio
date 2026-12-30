import { RELEASE_VERSION, REPO_URL } from "./releases";

export type SeoRoutePath = "/" | "/download" | "/ecosystem" | "/changelog" | "/docs" | "/help";

export const SITE_URL = "https://alexelstudio.my.id";
export const SITE_NAME = "Alexel Studio";
export const SITE_OG_IMAGE = `${SITE_URL}/img/og-ax.png`;
export const RELEASE_DATE_ISO = "2026-12-30";

export interface RouteSeoMeta {
  readonly path: SeoRoutePath;
  readonly label: string;
  readonly title: string;
  readonly description: string;
  readonly canonical: string;
  readonly changefreq: "weekly" | "monthly";
  readonly priority: string;
}

export const HOME_FAQS: ReadonlyArray<readonly [string, string]> = [
  [
    "Is Alexel Studio really free and open source?",
    "Yes. Released 100% under the MIT license with zero paid tiers, zero telemetry, and zero account walls.",
  ],
  [
    "Does it work without an internet connection?",
    "Yes. Editor, terminal, 3-way Git merge, local databases, Jupyter notebooks, Docker, and offline .vsix extensions all run locally.",
  ],
  [
    "Why were custom built-in AI agents removed in v5.6.0?",
    "To keep the core IDE fast, lean, and unbiased. Install official Open VSX / .vsix extensions or connect external tools via the decoupled loopback MCP Server and ~/.claude/ide WebSocket bridge.",
  ],
  [
    "Why does macOS flag unsigned builds?",
    "Community builds currently ship without a paid Apple Developer ID certificate. Verify the SHA-256 digest, then run xattr -cr once.",
  ],
  [
    "Are VS Code extensions supported?",
    "Yes. Install themes, grammars, and compatible extensions from Open VSX or offline .vsix inside the Node capability sandbox with native vscode.diff, window.terminals, and ExtContainerTabs.",
  ],
];

export const SEO_ROUTES: readonly SeoRoutePath[] = [
  "/",
  "/download",
  "/ecosystem",
  "/docs",
  "/changelog",
  "/help",
];

export const ROUTE_SEO: Record<SeoRoutePath, RouteSeoMeta> = {
  "/": {
    path: "/",
    label: "Overview",
    title: "Alexel Studio — Free Local-First Open-Source Code Editor & IDE",
    description:
      "Alexel Studio is a free, MIT open-source local-first desktop code editor and IDE for macOS, Windows, and Linux with Monaco Editor 0.58.0, Electron 45.8.2, real PTY terminal, 3-way Git merge, 5 database engines, API client, Open VSX / .vsix sandbox, and decoupled MCP Hub.",
    canonical: `${SITE_URL}/`,
    changefreq: "weekly",
    priority: "1.0",
  },
  "/download": {
    path: "/download",
    label: "Download",
    title: `Download Alexel Studio ${RELEASE_VERSION} · macOS, Windows & Linux`,
    description: `Download Alexel Studio ${RELEASE_VERSION} installers for macOS (.dmg ARM64/x64), Windows (.exe x64/ARM64), and Linux (.deb, .AppImage, .rpm) with SHA-256 checksums. Free, local-first, MIT open-source desktop IDE.`,
    canonical: `${SITE_URL}/download`,
    changefreq: "weekly",
    priority: "0.9",
  },
  "/ecosystem": {
    path: "/ecosystem",
    label: "Ecosystem",
    title: "Ecosystem · Open VSX, .vsix & MCP Hub · Alexel Studio",
    description:
      "Extend Alexel Studio with capability-sandboxed Open VSX and offline .vsix extensions, built-in IDE MCP Server, Live Tool Playground, ~/.claude/ide WebSocket bridge, and 8 WCAG AA themes.",
    canonical: `${SITE_URL}/ecosystem`,
    changefreq: "monthly",
    priority: "0.8",
  },
  "/docs": {
    path: "/docs",
    label: "Docs",
    title: "Documentation · Alexel Studio",
    description:
      "Official Alexel Studio guides covering quickstart installation, Monaco Editor 0.58.0 workflows, 3-way Git merge, database & HTTP clients, Open VSX / .vsix extensions, MCP Hub, and Remote Server v4.",
    canonical: `${SITE_URL}/docs`,
    changefreq: "weekly",
    priority: "0.8",
  },
  "/changelog": {
    path: "/changelog",
    label: "Changelog",
    title: "Changelog · Alexel Studio",
    description: `Release notes and history for Alexel Studio, including ${RELEASE_VERSION} Monaco Editor 0.58.0, Electron 45.8.2, Dark Modern UI, Seti icons, and security hardening.`,
    canonical: `${SITE_URL}/changelog`,
    changefreq: "weekly",
    priority: "0.7",
  },
  "/help": {
    path: "/help",
    label: "Help",
    title: "Help & Support · Alexel Studio",
    description:
      "Troubleshooting guides and bug report support for Alexel Studio on macOS, Windows, and Linux — unsigned macOS quarantine fix, Open VSX extensions, MCP setup, and SHA-256 verification.",
    canonical: `${SITE_URL}/help`,
    changefreq: "monthly",
    priority: "0.7",
  },
};

export function buildJsonLd(route: SeoRoutePath): Record<string, unknown> {
  const meta = ROUTE_SEO[route];
  const graph: Array<Record<string, unknown>> = [
    {
      "@type": "WebSite",
      "@id": `${SITE_URL}/#website`,
      name: SITE_NAME,
      alternateName: ["Alexel Studio IDE", "alexel-studio"],
      url: `${SITE_URL}/`,
      description: ROUTE_SEO["/"].description,
      inLanguage: ["en", "id"],
    },
    {
      "@type": "SoftwareApplication",
      "@id": `${SITE_URL}/#software`,
      name: SITE_NAME,
      url: `${SITE_URL}/`,
      downloadUrl: `${SITE_URL}/download`,
      softwareVersion: RELEASE_VERSION.replace(/^v/, ""),
      dateModified: RELEASE_DATE_ISO,
      operatingSystem: "macOS, Windows, Linux",
      applicationCategory: "DeveloperApplication",
      applicationSubCategory: "Code editor (IDE)",
      license: "https://opensource.org/licenses/MIT",
      isAccessibleForFree: true,
      inLanguage: ["en", "id"],
      image: SITE_OG_IMAGE,
      description: ROUTE_SEO["/"].description,
      offers: {
        "@type": "Offer",
        price: "0",
        priceCurrency: "USD",
      },
      author: {
        "@type": "Person",
        name: "Alexander",
        url: "https://nozel.my.id",
      },
      sameAs: [REPO_URL, "https://nozel.my.id"],
    },
  ];

  if (route === "/" || route === "/download") {
    graph.push({
      "@type": "FAQPage",
      "@id": `${meta.canonical}#faq`,
      mainEntity: HOME_FAQS.map(([question, answer]) => ({
        "@type": "Question",
        name: question,
        acceptedAnswer: {
          "@type": "Answer",
          text: answer,
        },
      })),
    });
  }

  if (route !== "/") {
    graph.push({
      "@type": "BreadcrumbList",
      itemListElement: [
        {
          "@type": "ListItem",
          position: 1,
          name: SITE_NAME,
          item: `${SITE_URL}/`,
        },
        {
          "@type": "ListItem",
          position: 2,
          name: meta.label,
          item: meta.canonical,
        },
      ],
    });
  }

  return {
    "@context": "https://schema.org",
    "@graph": graph,
  };
}

export function buildSitemapXml(): string {
  const entries = SEO_ROUTES.map((route) => {
    const meta = ROUTE_SEO[route];
    return [
      "  <url>",
      `    <loc>${meta.canonical}</loc>`,
      `    <lastmod>${RELEASE_DATE_ISO}</lastmod>`,
      `    <changefreq>${meta.changefreq}</changefreq>`,
      `    <priority>${meta.priority}</priority>`,
      "  </url>",
    ].join("\n");
  });

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...entries,
    "</urlset>",
    "",
  ].join("\n");
}
