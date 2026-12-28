import Module from "node:module";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

interface FakePty {
  pid: number;
  kill: ReturnType<typeof vi.fn>;
  write: ReturnType<typeof vi.fn>;
  resize: ReturnType<typeof vi.fn>;
  onData: ReturnType<typeof vi.fn>;
  onExit: ReturnType<typeof vi.fn>;
}

const mockPtys: FakePty[] = [];
let nextPid = 40000;

const origLoad = (Module as unknown as { _load: (request: string, parent: unknown, isMain: boolean) => unknown })._load;
(Module as unknown as { _load: (request: string, parent: unknown, isMain: boolean) => unknown })._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === "node-pty") {
    return {
      spawn: () => {
        const pid = ++nextPid;
        let exitCb: ((e: { exitCode: number }) => void) | null = null;
        const p: FakePty = {
          pid,
          write: vi.fn(),
          resize: vi.fn(),
          kill: vi.fn(() => exitCb?.({ exitCode: 0 })),
          onData: vi.fn(),
          onExit: vi.fn((cb: (e: { exitCode: number }) => void) => {
            exitCb = cb;
          }),
        };
        mockPtys.push(p);
        return p;
      },
    };
  }
  return origLoad.call(this, request, parent, isMain);
};

vi.mock("./util", () => ({
  childEnv: () => ({}),
  findExecutable: () => null,
  isWin: false,
  posixShell: () => "/bin/sh",
  refreshPath: () => {},
}));

vi.mock("./exthost/manager", () => ({
  applyExtensionEnvCollections: (_winId: number, env: Record<string, string>) => env,
}));

const buildDockerExecPtyCommand = vi.fn((containerId: string, workdir?: string, user?: string) => ({
  file: "docker",
  args: ["exec", "-it", ...(user ? ["-u", user] : []), ...(workdir ? ["-w", workdir] : []), containerId, "/bin/sh"],
}));
const buildWslPtyCommand = vi.fn((distro: string, cwd?: string) => ({
  file: "wsl.exe",
  args: [...(distro ? ["-d", distro] : []), ...(cwd ? ["--cd", cwd] : [])],
}));

vi.mock("./containers", () => ({
  buildDockerExecPtyCommand,
  buildWslPtyCommand,
}));

const { killAllPtys, ptyKill, ptyKillWindow, ptySpawn } = await import("./pty");

describe("pty lifecycle and ownership cleanup", () => {
  afterEach(() => {
    vi.spyOn(process, "kill").mockImplementation(() => true);
    killAllPtys();
    mockPtys.length = 0;
    vi.restoreAllMocks();
  });

  afterAll(() => {
    (Module as unknown as { _load: (request: string, parent: unknown, isMain: boolean) => unknown })._load = origLoad;
  });

  const makeCtx = (windowId: number) => ({
    windowId,
    userData: "/tmp",
    emit: vi.fn(),
    isDev: false,
  });

  it("ptyKill rejects cross-window kills while allowing owning window", () => {
    const killSpy = vi.spyOn(process, "kill").mockImplementation(() => true);
    const id = ptySpawn(makeCtx(1) as never, "/tmp", 80, 24);
    const p = mockPtys[0];

    ptyKill(id, 2);
    expect(killSpy).not.toHaveBeenCalled();
    expect(p.kill).not.toHaveBeenCalled();

    ptyKill(id, 1);
    expect(killSpy).toHaveBeenCalledWith(-p.pid, "SIGHUP");
  });

  it("ptyKillWindow kills only sessions owned by that window", () => {
    const killSpy = vi.spyOn(process, "kill").mockImplementation(() => true);
    ptySpawn(makeCtx(1) as never, "/tmp", 80, 24);
    ptySpawn(makeCtx(2) as never, "/tmp", 80, 24);
    const [p1, p2] = mockPtys;

    ptyKillWindow(1);
    expect(killSpy).toHaveBeenCalledWith(-p1.pid, "SIGHUP");
    expect(killSpy).not.toHaveBeenCalledWith(-p2.pid, "SIGHUP");
  });

  it("killAllPtys kills all window-owned sessions", () => {
    const killSpy = vi.spyOn(process, "kill").mockImplementation(() => true);
    ptySpawn(makeCtx(1) as never, "/tmp", 80, 24);
    ptySpawn(makeCtx(2) as never, "/tmp", 80, 24);
    const [p1, p2] = mockPtys;

    killAllPtys();
    expect(killSpy).toHaveBeenCalledWith(-p1.pid, "SIGTERM");
    expect(killSpy).toHaveBeenCalledWith(-p1.pid, "SIGKILL");
    expect(killSpy).toHaveBeenCalledWith(-p2.pid, "SIGTERM");
    expect(killSpy).toHaveBeenCalledWith(-p2.pid, "SIGKILL");
  });

  it("supports devcontainer target with workdir fallback and optional empty WSL distro", () => {
    vi.spyOn(process, "kill").mockImplementation(() => true);
    buildDockerExecPtyCommand.mockClear();
    buildWslPtyCommand.mockClear();

    ptySpawn(makeCtx(1) as never, "/tmp", 80, 24, undefined, undefined, {
      kind: "devcontainer",
      containerId: "ctr123",
      workdir: "/workspaces/app",
    });
    expect(buildDockerExecPtyCommand).toHaveBeenCalledWith("ctr123", "/workspaces/app", undefined, undefined);

    ptySpawn(makeCtx(1) as never, "/tmp", 80, 24, undefined, undefined, {
      kind: "wsl",
      cwd: "/home/dev",
    });
    expect(buildWslPtyCommand).toHaveBeenCalledWith("", "/home/dev", undefined);
  });
});
