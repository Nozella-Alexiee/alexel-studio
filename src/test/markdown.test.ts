import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { sanitizeRemoteNode } from "../lib/markdown";

function mockNode(tagName: string, attrs: Record<string, string>) {
  const map = new Map(Object.entries(attrs));
  let replacedWith: { tagName: string; textContent: string | null } | null = null;
  let removed = false;
  const node = {
    tagName,
    getAttribute: (k: string) => map.get(k) ?? null,
    setAttribute: (k: string, v: string) => map.set(k, v),
    ownerDocument: {
      createElement: (t: string) => ({ tagName: t.toUpperCase(), textContent: null as string | null }),
    },
    replaceWith: (n: { tagName: string; textContent: string | null }) => {
      replacedWith = n;
    },
    remove: () => {
      removed = true;
    },
  };
  return {
    node: node as unknown as Element,
    attrs: map,
    getReplaced: () => replacedWith,
    isRemoved: () => removed,
  };
}

describe("renderRemoteMarkdown DOM hook hardening (ALEXEL-03)", () => {
  it("mengganti gambar http/tak aman dengan <em> ter-escape lewat textContent (bukan HTML mentah)", () => {
    const m = mockNode("IMG", { src: "http://evil.test/x.png", alt: "<img src=x onerror=alert(1)>" });
    sanitizeRemoteNode(m.node);
    const em = m.getReplaced();
    expect(em?.tagName).toBe("EM");
    expect(em?.textContent).toBe("<img src=x onerror=alert(1)>");
    expect(m.isRemoved()).toBe(false);
  });

  it("menghapus gambar skema javascript: tanpa alt", () => {
    const m = mockNode("IMG", { src: "javascript:alert(1)" });
    sanitizeRemoteNode(m.node);
    expect(m.getReplaced()).toBeNull();
    expect(m.isRemoved()).toBe(true);
  });

  it("menyelesaikan path relatif terhadap imageBase https dan menambahkan lazy + no-referrer", () => {
    const m = mockNode("IMG", { src: "./img/logo.png", alt: "Logo" });
    sanitizeRemoteNode(m.node, "https://open-vsx.org/api/a/b/1.0/file/");
    expect(m.attrs.get("src")).toBe("https://open-vsx.org/api/a/b/1.0/file/img/logo.png");
    expect(m.attrs.get("loading")).toBe("lazy");
    expect(m.attrs.get("referrerpolicy")).toBe("no-referrer");
  });

  it("menambahkan rel='noopener noreferrer' pada elemen <a>", () => {
    const m = mockNode("A", { href: "https://example.com" });
    sanitizeRemoteNode(m.node);
    expect(m.attrs.get("rel")).toBe("noopener noreferrer");
  });

  it("src/lib/markdown.ts tidak lagi memakai regex post-DOMPurify untuk tag <img", () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), "src/lib/markdown.ts"), "utf8");
    expect(src).not.toMatch(/\.replace\(\s*\/<img/);
  });
});
