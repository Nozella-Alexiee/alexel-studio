import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const siteRoot = path.resolve(__dirname, "..");
const distDir = path.join(siteRoot, "dist");
const ssrDir = path.join(siteRoot, ".ssr");

function escapeHtmlAttr(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function escapeHtmlText(value) {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function injectHeadAndBody(template, meta, jsonLd, appHtml) {
  const safeTitle = escapeHtmlText(meta.title);
  const safeTitleAttr = escapeHtmlAttr(meta.title);
  const safeDescAttr = escapeHtmlAttr(meta.description);
  const safeCanonical = escapeHtmlAttr(meta.canonical);
  const jsonLdString = JSON.stringify(jsonLd).replaceAll("<", "\\u003c");

  let html = template;
  html = html.replace(/<title>[\s\S]*?<\/title>/, `<title>${safeTitle}</title>`);
  html = html.replace(
    /<meta\s+name="description"\s+content="[^"]*"\s*\/?>/,
    `<meta name="description" content="${safeDescAttr}" />`
  );
  html = html.replace(
    /<link\s+rel="canonical"\s+href="[^"]*"\s*\/?>/,
    `<link rel="canonical" href="${safeCanonical}" />`
  );
  html = html.replace(
    /<meta\s+property="og:url"\s+content="[^"]*"\s*\/?>/,
    `<meta property="og:url" content="${safeCanonical}" />`
  );
  html = html.replace(
    /<meta\s+property="og:title"\s+content="[^"]*"\s*\/?>/,
    `<meta property="og:title" content="${safeTitleAttr}" />`
  );
  html = html.replace(
    /<meta\s+property="og:description"\s+content="[^"]*"\s*\/?>/,
    `<meta property="og:description" content="${safeDescAttr}" />`
  );
  html = html.replace(
    /<meta\s+name="twitter:title"\s+content="[^"]*"\s*\/?>/,
    `<meta name="twitter:title" content="${safeTitleAttr}" />`
  );
  html = html.replace(
    /<meta\s+name="twitter:description"\s+content="[^"]*"\s*\/?>/,
    `<meta name="twitter:description" content="${safeDescAttr}" />`
  );
  html = html.replace(
    /<script type="application\/ld\+json" id="ld-json">[\s\S]*?<\/script>/,
    `<script type="application/ld+json" id="ld-json">${jsonLdString}</script>`
  );
  html = html.replace('<div id="root"></div>', `<div id="root">${appHtml}</div>`);
  return html;
}

async function main() {
  const templatePath = path.join(distDir, "index.html");
  if (!fs.existsSync(templatePath)) {
    throw new Error(`Missing built template: ${templatePath}`);
  }
  const template = fs.readFileSync(templatePath, "utf8");
  const entryPath = path.join(ssrDir, "entry-server.js");
  if (!fs.existsSync(entryPath)) {
    throw new Error(`Missing SSR bundle: ${entryPath}`);
  }

  const ssr = await import(pathToFileURL(entryPath).href);
  const { render, buildJsonLd, buildSitemapXml, ROUTE_SEO, SEO_ROUTES } = ssr;

  for (const route of SEO_ROUTES) {
    const meta = ROUTE_SEO[route];
    const appHtml = render(route);
    const jsonLd = buildJsonLd(route);
    const finalHtml = injectHeadAndBody(template, meta, jsonLd, appHtml);

    const outPath =
      route === "/"
        ? path.join(distDir, "index.html")
        : path.join(distDir, route.replace(/^\//, ""), "index.html");
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, finalHtml, "utf8");
    console.log(`[prerender] ${route} -> ${path.relative(siteRoot, outPath)} (${finalHtml.length} bytes)`);
  }

  const sitemapPath = path.join(distDir, "sitemap.xml");
  fs.writeFileSync(sitemapPath, buildSitemapXml(), "utf8");
  console.log(`[prerender] sitemap -> ${path.relative(siteRoot, sitemapPath)}`);

  fs.rmSync(ssrDir, { recursive: true, force: true });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
