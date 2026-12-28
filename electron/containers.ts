// Dukungan Devcontainer Lite & WSL Workspace (Windows):
// - WSL: deteksi distro (`wsl.exe -l -q`), konversi path UNC `\\wsl$\...`, dan command PTY `wsl.exe -d <distro>`
// - Devcontainer Lite: baca `.devcontainer/devcontainer.json` (JSONC), start/attach container via Docker CLI
//   (trust-gated), dan command PTY `docker exec -it <containerId> /bin/sh`.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { stripJsonc } from "./jsonc";
import { findExecutable, isRealPathWithin, isTrustedWorkspace, runCapture, type Ctx } from "./util";

export interface DevcontainerConfig {
  name?: string;
  image?: string;
  dockerComposeFile?: string | string[];
  service?: string;
  workspaceFolder?: string;
  forwardPorts?: number[];
  remoteUser?: string;
  postCreateCommand?: string | string[];
}

export interface DevcontainerStatus {
  found: boolean;
  configPath: string | null;
  config: DevcontainerConfig | null;
  runningContainerId: string | null;
}

const DISTRO_RE = /^[A-Za-z0-9._-]{1,64}$/;
const CONTAINER_ID_RE = /^(?!-)[\w.-]{1,128}$/;

export function parseWslDistroList(raw: string): string[] {
  // Output `wsl.exe -l -q` di Windows sering ber-encoding UTF-16LE (mengandung null byte `\0`).
  const cleaned = raw.replace(/\0/g, "");
  return cleaned
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && DISTRO_RE.test(l));
}

export async function detectWslDistros(): Promise<string[]> {
  if (process.platform !== "win32") return [];
  const r = await runCapture("wsl.exe", ["-l", "-q"], { timeoutMs: 8_000 }).catch(() => null);
  if (!r?.success) return [];
  return parseWslDistroList(r.stdout);
}

export function buildWslPtyCommand(distro?: string, linuxPath?: string, command?: string | null): { file: string; args: string[] } {
  const d = (distro ?? "").trim();
  const args: string[] = [];
  if (d) {
    if (!DISTRO_RE.test(d)) throw new Error("Nama distro WSL tidak valid.");
    args.push("-d", d);
  }
  if (linuxPath?.trim()) {
    const p = linuxPath.trim();
    if (/[\r\n\0]/.test(p) || p.startsWith("-")) throw new Error("Path WSL tidak valid.");
    args.push("--cd", p);
  }
  if (command?.trim()) {
    args.push("--", "sh", "-lc", command);
  }
  return { file: "wsl.exe", args };
}

export function resolveWslUncPath(distro: string, linuxPath: string): string {
  const d = distro.trim();
  if (!DISTRO_RE.test(d)) throw new Error("Nama distro WSL tidak valid.");
  const raw = linuxPath.trim();
  if (!raw.startsWith("/") || raw.split("/").includes("..")) {
    throw new Error("Path Linux WSL tidak valid (harus absolut dan tanpa '..').");
  }
  const norm = path.posix.normalize(raw);
  const parts = norm.slice(1).split("/").filter(Boolean);
  return `\\\\wsl$\\${d}${parts.length ? "\\" + parts.join("\\") : ""}`;
}

export function readDevcontainerConfig(root: string): { configPath: string | null; config: DevcontainerConfig | null } {
  if (!root || !fs.existsSync(root)) return { configPath: null, config: null };
  const candidates = [
    path.join(root, ".devcontainer", "devcontainer.json"),
    path.join(root, ".devcontainer.json"),
  ];
  for (const p of candidates) {
    if (!fs.existsSync(p)) continue;
    try {
      const st = fs.lstatSync(p);
      if (st.isSymbolicLink() || !st.isFile() || !isRealPathWithin(root, p)) continue;
      const raw = fs.readFileSync(p, "utf8");
      const parsed = JSON.parse(stripJsonc(raw)) as DevcontainerConfig;
      return { configPath: p, config: parsed };
    } catch {
      return { configPath: p, config: null };
    }
  }
  return { configPath: null, config: null };
}

function devcontainerLabel(root: string): string {
  return `alexel-devc-${createHash("sha1").update(path.resolve(root)).digest("hex").slice(0, 12)}`;
}

export async function detectDevcontainer(root: string): Promise<DevcontainerStatus> {
  const { configPath, config } = readDevcontainerConfig(root);
  if (!configPath || !config) return { found: false, configPath, config, runningContainerId: null };
  const docker = findExecutable("docker");
  let runningContainerId: string | null = null;
  if (docker) {
    const label = devcontainerLabel(root);
    const r = await runCapture(docker, ["ps", "-q", "--filter", `name=^/${label}$`], { timeoutMs: 8_000 }).catch(() => null);
    const id = r?.stdout.trim().split(/\r?\n/)[0] ?? "";
    if (id && CONTAINER_ID_RE.test(id)) runningContainerId = id;
  }
  return { found: true, configPath, config, runningContainerId };
}

export async function startDevcontainer(
  ctx: Ctx,
  root: string
): Promise<{ containerId: string; name: string; workspaceFolder: string }> {
  if (!root || !isTrustedWorkspace(ctx, root)) {
    throw new Error("Workspace belum dipercaya. Percayai folder terlebih dahulu untuk menjalankan Devcontainer.");
  }
  const { config } = readDevcontainerConfig(root);
  if (!config) throw new Error("Konfigurasi .devcontainer/devcontainer.json tidak ditemukan.");
  const docker = findExecutable("docker");
  if (!docker) throw new Error("Docker CLI belum terpasang atau tidak ada di PATH.");

  const containerName = devcontainerLabel(root);
  const workspaceFolder = (config.workspaceFolder || "/workspace").trim();
  if (!workspaceFolder || workspaceFolder.startsWith("-") || /[\r\n\0]/.test(workspaceFolder)) {
    throw new Error("workspaceFolder Devcontainer tidak valid.");
  }

  const existing = await runCapture(docker, ["ps", "-aq", "--filter", `name=^/${containerName}$`], { timeoutMs: 8_000 });
  const existingId = existing.stdout.trim().split(/\r?\n/)[0] ?? "";
  if (existingId && CONTAINER_ID_RE.test(existingId)) {
    const st = await runCapture(docker, ["start", existingId], { timeoutMs: 20_000 });
    if (!st.success) throw new Error(st.stderr.trim() || "Gagal menyalakan Devcontainer.");
    return { containerId: existingId, name: config.name || containerName, workspaceFolder };
  }

  const image = config.image?.trim();
  if (!image || image.startsWith("-")) {
    throw new Error("Devcontainer Lite memerlukan field `image` yang valid di devcontainer.json.");
  }
  const runArgs = [
    "run",
    "-d",
    "--name",
    containerName,
    "-v",
    `${path.resolve(root)}:${workspaceFolder}`,
    "-w",
    workspaceFolder,
    "--",
    image,
    "sleep",
    "infinity",
  ];
  const started = await runCapture(docker, runArgs, { timeoutMs: 120_000 });
  if (!started.success) throw new Error(started.stderr.trim() || "Gagal membuat Devcontainer.");
  const containerId = started.stdout.trim().slice(0, 64);
  return { containerId, name: config.name || containerName, workspaceFolder };
}

export async function stopDevcontainer(containerId: string): Promise<boolean> {
  if (!CONTAINER_ID_RE.test(containerId.trim())) throw new Error("ID container tidak valid.");
  const docker = findExecutable("docker");
  if (!docker) throw new Error("Docker CLI tidak ditemukan.");
  const r = await runCapture(docker, ["stop", containerId.trim()], { timeoutMs: 20_000 });
  return r.success;
}

export function buildDockerExecPtyCommand(
  containerId: string,
  workspaceFolder?: string,
  user?: string,
  command?: string | null
): { file: string; args: string[] } {
  const id = containerId.trim();
  if (!CONTAINER_ID_RE.test(id)) throw new Error("ID container tidak valid.");
  const args = ["exec", "-it"];
  const wf = workspaceFolder?.trim();
  if (wf) {
    if (wf.startsWith("-") || /[\r\n\0]/.test(wf)) throw new Error("workspaceFolder container tidak valid.");
    args.push("-w", wf);
  }
  const u = user?.trim();
  if (u) {
    if (u.startsWith("-") || !/^[A-Za-z0-9_.-]{1,64}$/.test(u)) throw new Error("Nama user container tidak valid.");
    args.push("-u", u);
  }
  if (command?.trim()) {
    args.push(id, "/bin/sh", "-lc", command);
  } else {
    args.push(id, "/bin/sh");
  }
  return { file: "docker", args };
}
