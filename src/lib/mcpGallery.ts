// Katalog MCP server populer siap pasang 1-klik dengan skema env/secret terpandu.

export interface McpGalleryEnvField {
  key: string;
  label: string;
  placeholder?: string;
  secret?: boolean;
  required?: boolean;
}

export interface McpGalleryItem {
  id: string;
  name: string;
  description: string;
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  url?: string;
  envFields: McpGalleryEnvField[];
  docsUrl: string;
}

export const MCP_GALLERY: McpGalleryItem[] = [
  {
    id: "filesystem",
    name: "Filesystem",
    description: "Akses baca/tulis direktori lokal secara aman dengan batas folder.",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-filesystem", "."],
    envFields: [],
    docsUrl: "https://github.com/modelcontextprotocol/servers",
  },
  {
    id: "github",
    name: "GitHub",
    description: "Kelola repository, issues, pull request, dan pencarian kode GitHub.",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-github"],
    envFields: [{ key: "GITHUB_PERSONAL_ACCESS_TOKEN", label: "GitHub PAT", placeholder: "ghp_...", secret: true, required: true }],
    docsUrl: "https://github.com/modelcontextprotocol/servers",
  },
  {
    id: "postgres",
    name: "PostgreSQL",
    description: "Inspeksi skema dan query read-only ke database PostgreSQL.",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-postgres"],
    envFields: [{ key: "POSTGRES_URL", label: "Connection String", placeholder: "postgresql://user:pass@localhost:5432/db", secret: true, required: true }],
    docsUrl: "https://github.com/modelcontextprotocol/servers",
  },
  {
    id: "playwright",
    name: "Playwright",
    description: "Otomasi browser, inspeksi DOM, dan screenshot web untuk agen AI.",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@playwright/mcp@latest"],
    envFields: [],
    docsUrl: "https://github.com/microsoft/playwright-mcp",
  },
  {
    id: "context7",
    name: "Context7 Docs",
    description: "Ambil dokumentasi library/framework terbaru langsung ke konteks agen.",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@upstash/context7-mcp"],
    envFields: [],
    docsUrl: "https://github.com/upstash/context7",
  },
  {
    id: "fetch",
    name: "Fetch",
    description: "Ambil dan konversi konten halaman web menjadi Markdown untuk agen.",
    transport: "stdio",
    command: "uvx",
    args: ["mcp-server-fetch"],
    envFields: [],
    docsUrl: "https://github.com/modelcontextprotocol/servers",
  },
  {
    id: "sqlite",
    name: "SQLite",
    description: "Analisis & query database SQLite lokal.",
    transport: "stdio",
    command: "uvx",
    args: ["mcp-server-sqlite", "--db-path", "./data.db"],
    envFields: [],
    docsUrl: "https://github.com/modelcontextprotocol/servers",
  },
  {
    id: "brave-search",
    name: "Brave Search",
    description: "Pencarian web langsung dari agen AI menggunakan Brave Search API.",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-brave-search"],
    envFields: [{ key: "BRAVE_API_KEY", label: "Brave API Key", placeholder: "BSA...", secret: true, required: true }],
    docsUrl: "https://github.com/modelcontextprotocol/servers",
  },
  {
    id: "memory",
    name: "Knowledge Graph Memory",
    description: "Memori graf pengetahuan lokal lintas percakapan agen.",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-memory"],
    envFields: [],
    docsUrl: "https://github.com/modelcontextprotocol/servers",
  },
];
