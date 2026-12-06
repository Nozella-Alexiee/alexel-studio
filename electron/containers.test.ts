import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildDockerExecPtyCommand,
  buildWslPtyCommand,
  parseWslDistroList,
  readDevcontainerConfig,
  resolveWslUncPath,
  startDevcontainer,
} from "./containers";
import type { Ctx } from "./util";

const temps: string[] = [];

function makeDir(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(d);
  return d;
}

afterEach(() => {
  while (temps.length) fs.rmSync(temps.pop()!, { recursive: true, force: true });
});

describe("containers (WSL & Devcontainer Lite)", () => {
  it("parses UTF-16LE WSL distro lists and builds safe commands & UNC paths", () => {
    const raw = Buffer.from("Ubuntu-24.04\r\nDebian\r\n", "utf16le").toString("latin1");
    expect(parseWslDistroList(raw)).toEqual(["Ubuntu-24.04", "Debian"]);
    expect(buildWslPtyCommand("Ubuntu-24.04", "/home/alex/proj")).toEqual({
      file: "wsl.exe",
      args: ["-d", "Ubuntu-24.04", "--cd", "/home/alex/proj"],
    });
    expect(() => buildWslPtyCommand("bad;rm")).toThrow();
    expect(resolveWslUncPath("Ubuntu-24.04", "/home/alex/app")).toBe("\\\\wsl$\\Ubuntu-24.04\\home\\alex\\app");
    expect(() => resolveWslUncPath("Ubuntu-24.04", "/home/../etc")).toThrow();
  });

  it("parses JSONC .devcontainer/devcontainer.json and gates execution on workspace trust", async () => {
    const ud = makeDir("alexel-dc-ud-");
    const ws = makeDir("alexel-dc-ws-");
    fs.mkdirSync(path.join(ws, ".devcontainer"), { recursive: true });
    fs.writeFileSync(
      path.join(ws, ".devcontainer", "devcontainer.json"),
      `{\n  // comment\n  "name": "Node Dev",\n  "image": "mcr.microsoft.com/devcontainers/javascript-node:20",\n  "workspaceFolder": "/workspaces/app",\n}\n`,
      "utf8"
    );

    const parsed = readDevcontainerConfig(ws);
    expect(parsed.config?.name).toBe("Node Dev");
    expect(parsed.config?.workspaceFolder).toBe("/workspaces/app");

    const ctx: Ctx = { userData: ud, windowId: 1, emit: () => {}, trash: async () => {}, reveal: () => {} };
    await expect(startDevcontainer(ctx, ws)).rejects.toThrow("Workspace belum dipercaya");

    expect(buildDockerExecPtyCommand("abc123def", "/workspaces/app", "node")).toEqual({
      file: "docker",
      args: ["exec", "-it", "-w", "/workspaces/app", "-u", "node", "abc123def", "/bin/sh"],
    });
    expect(() => buildDockerExecPtyCommand("--evil")).toThrow();
  });
});
