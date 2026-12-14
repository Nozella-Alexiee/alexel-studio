// Sisi renderer untuk multi-registry ekstensi (Open VSX & self-hosted): pencarian, kecocokan, detail, pembaruan.

import { call } from "../lib/ipc";

export type RegistryKind = "openvsx" | "openvsx-selfhosted";

export interface ExtRegistryConfig {
  id: string;
  name: string;
  kind: RegistryKind;
  apiBaseUrl: string;
  enabled: boolean;
  priority: number;
  trustLevel: "public" | "private-verified";
  requireSha256: boolean;
  authSecretKey?: string;
  federateUpstream?: boolean;
}

export interface Result {
  id: string;
  namespace: string;
  name: string;
  version: string;
  displayName: string;
  description: string;
  downloads: number;
  icon: string | null;
  verified: boolean;
  rating: number | null;
  reviews: number;
  manifestUrl: string | null;
  registryId?: string;
  registryName?: string;
}

export type SortBy = "relevance" | "downloadCount" | "averageRating" | "timestamp";

export interface SearchPage {
  items: Result[];
  total: number;
  offset: number;
}

export type CompatLevel = "full" | "partial" | "host" | "host-supported" | "host-partial" | "none";

export interface Compat {
  level: CompatLevel;
  data: string[];
  code: boolean;
  needs: string[];
  alt: string | null;
  server: string | null;
  unsupported?: string[];
  proprietary?: boolean;
}

export interface Details {
  id: string;
  displayName: string;
  description: string;
  version: string;
  versions: string[];
  rating: number | null;
  reviews: number;
  downloads: number;
  verified: boolean;
  license: string | null;
  homepage: string | null;
  repository: string | null;
  categories: string[];
  tags: string[];
  publisher: string;
  readme: string;
  changelog: string;
  compat: Compat;
  icon: string | null;
  contributes: Record<string, any> | null; // eslint-disable-line @typescript-eslint/no-explicit-any
  registryId?: string;
  registryName?: string;
  assetBaseUrl?: string | null;
}

export interface Update {
  id: string;
  installed: string;
  latest: string;
  registryId?: string;
}

export const searchExtensions = (o: {
  query: string;
  category?: string | null;
  sortBy?: SortBy;
  offset?: number;
  size?: number;
  registryId?: string | null;
}) => call<SearchPage>("ext_search", o);

/** Kategori/penelusuran siap pakai di panel. `query` ditambahkan di depan pencarian pemakai. */
export interface Chip {
  id: string;
  category?: string;
  query?: string;
  /** Urutan bawaan saat tanpa kata kunci. */
  sort: SortBy;
}

export const CHIPS: Chip[] = [
  { id: "all", sort: "downloadCount" },
  { id: "themes", category: "Themes", sort: "downloadCount" },
  { id: "icons", category: "Themes", query: "icon theme", sort: "downloadCount" },
  { id: "langs", category: "Programming Languages", sort: "downloadCount" },
  { id: "snippets", category: "Snippets", sort: "downloadCount" },
  { id: "formatters", category: "Formatters", sort: "downloadCount" },
  { id: "linters", category: "Linters", sort: "downloadCount" },
  { id: "keymaps", category: "Keymaps", sort: "downloadCount" },
];

// Kecocokan dicek lewat package.json kecil per ekstensi; dibatasi 4 permintaan bersamaan.
const compatCache = new Map<string, Promise<Compat>>();
let active = 0;
const waiting: (() => void)[] = [];

function slot(): Promise<void> {
  if (active < 4) {
    active++;
    return Promise.resolve();
  }
  return new Promise((r) => waiting.push(() => { active++; r(); }));
}

export function inspectExtension(r: Pick<Result, "namespace" | "name" | "manifestUrl" | "registryId">): Promise<Compat> {
  const url = r.manifestUrl;
  if (!url) return Promise.reject(new Error("no manifest"));
  const cacheKey = `${r.registryId ?? ""}::${url}`;
  let p = compatCache.get(cacheKey);
  if (!p) {
    p = slot()
      .then(() =>
        call<Compat>("ext_inspect", {
          namespace: r.namespace,
          name: r.name,
          manifestUrl: url,
          ...(r.registryId ? { registryId: r.registryId } : {}),
        })
      )
      .finally(() => {
        active--;
        waiting.shift()?.();
      });
    p.catch(() => compatCache.delete(cacheKey));
    compatCache.set(cacheKey, p);
  }
  return p;
}

export const lookupExtensions = (ids: string[], registryId?: string | null) =>
  call<Result[]>("ext_lookup", registryId ? { ids, registryId } : { ids });

export const fetchDetails = (namespace: string, name: string, registryId?: string | null) =>
  call<Details>("ext_details", registryId ? { namespace, name, registryId } : { namespace, name });

export const checkUpdates = () => call<Update[]>("ext_updates");

export const fmtDl = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} jt` : n >= 1e3 ? `${Math.round(n / 1e3)} rb` : String(n));
