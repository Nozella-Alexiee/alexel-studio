import { renderToString } from "react-dom/server";
import { App } from "./App";
import type { RoutePath } from "./lib/router";
import { buildJsonLd, buildSitemapXml, ROUTE_SEO, SEO_ROUTES } from "./data/seo";

export { buildJsonLd, buildSitemapXml, ROUTE_SEO, SEO_ROUTES };

export function render(route: RoutePath): string {
  return renderToString(<App initialRoute={route} />);
}
