import { describe, expect, it } from "vitest";
import { resolveSetiIcon } from "../components/setiIcons";

describe("bundled MIT VS Code Seti file icons", () => {
  it("resolves core project files to official Seti glyphs and colors", () => {
    expect(resolveSetiIcon("index.tsx", false).color).toBe("#519aba");
    expect(resolveSetiIcon("vite.config.ts", false).color).toBe("#cbcb41");
    expect(resolveSetiIcon("docker-compose.yml", false).color).toBe("#f55385");
    expect(resolveSetiIcon("docker-compose.named-tunnel.yml", false).color).toBe("#f55385");
    expect(resolveSetiIcon("package.json", false).color).toBe("#cbcb41");
    expect(resolveSetiIcon("analyze.py", false).color).toBe("#519aba");
    expect(resolveSetiIcon("index.html", false).color).toBe("#e37933");
    expect(resolveSetiIcon("style.css", false).color).toBe("#519aba");
    expect(resolveSetiIcon("README.md", false).color).toBe("#519aba");
    expect(resolveSetiIcon(".env.example", false).color).toBe("#6d8086");
    expect(resolveSetiIcon(".gitignore", false).color).toBe("#41535b");
    expect(resolveSetiIcon("Cargo.toml", false).color).toBe("#6d8086");
  });

  it("supports light scheme variants and compound extensions", () => {
    const darkTsx = resolveSetiIcon("app.spec.tsx", false);
    const lightTsx = resolveSetiIcon("app.spec.tsx", true);
    expect(darkTsx.color).toBe("#e37933");
    expect(lightTsx.color).toBe("#cc6d2e");
    expect(resolveSetiIcon("unknown.zzzz", false).char.length).toBe(1);
  });
});
