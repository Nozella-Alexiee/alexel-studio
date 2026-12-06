// Jembatan stdin/stdout untuk menjalankan skrip Node berbasis --stdio (LSP, Gemini ACP)
// di dalam Electron.utilityProcess (yang tidak memiliki pipe stdin bawaan).
// Dipanggil sebagai: stdioWorker.cjs <targetScript> [...args]

import Module from "node:module";
import path from "node:path";
import { PassThrough } from "node:stream";
import { pathToFileURL } from "node:url";

const target = process.argv[2];
if (!target) {
  process.stderr.write("stdioWorker: missing target script path\n");
  process.exit(1);
}

const targetArgs = process.argv.slice(3);
process.argv = [process.execPath, target, ...targetArgs];

const virtualStdin = new PassThrough();
try {
  Object.defineProperty(process, "stdin", {
    value: virtualStdin,
    configurable: true,
    enumerable: true,
  });
} catch {
  // Jika properti tidak dapat dikonfigurasi, biarkan stdin apa adanya.
}

type StdinMsg = { t?: string; data?: string | Uint8Array };

function handleMsg(raw: unknown) {
  if (!raw || typeof raw !== "object") return;
  const msg = raw as StdinMsg;
  if (msg.t === "stdin" && msg.data !== undefined) {
    const buf = typeof msg.data === "string" ? Buffer.from(msg.data, "utf8") : Buffer.from(msg.data);
    virtualStdin.write(buf);
  } else if (msg.t === "eof") {
    virtualStdin.end();
    if (!parentPort && process.connected && typeof process.disconnect === "function") {
      process.disconnect();
    }
  }
}

const parentPort = (process as NodeJS.Process & {
  parentPort?: { on: (e: string, cb: (ev: { data: unknown }) => void) => void; start?: () => void };
}).parentPort;

if (parentPort) {
  parentPort.on("message", (ev) => handleMsg(ev?.data));
  parentPort.start?.();
} else if (typeof process.on === "function") {
  process.on("message", (m) => handleMsg(m));
}

async function runTarget() {
  const abs = path.resolve(target);
  if (/\.(mjs|mts)$/i.test(abs)) {
    await import(pathToFileURL(abs).href);
    return;
  }
  const req = Module.createRequire(abs);
  try {
    req(abs);
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === "ERR_REQUIRE_ESM") {
      await import(pathToFileURL(abs).href);
      return;
    }
    throw e;
  }
}

runTarget().catch((e) => {
  process.stderr.write(`${e instanceof Error ? e.stack || e.message : String(e)}\n`);
  process.exit(1);
});
