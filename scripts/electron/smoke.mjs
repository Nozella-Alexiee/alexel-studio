// Jalankan Electron (mode dev) dengan skrip uji di renderer. Pemakaian:
//   node scripts/electron/smoke.mjs <skrip.js> [screenshot.png]
import { spawn } from "node:child_process";
import path from "node:path";
import electronPath from "electron";
import { createServer } from "vite";
import { buildAll } from "./build.mjs";

const [script, shot] = process.argv.slice(2);
await buildAll();
// Port terpisah dari `npm run dev` (1420) supaya uji bisa jalan saat server dev aktif.
const port = Number(process.env.ALEXEL_SMOKE_PORT) || 1421;
const server = await createServer({ server: { port, strictPort: true }, logLevel: "error" });
await server.listen();
const child = spawn(electronPath, ["."], {
  stdio: ["ignore", "pipe", "pipe"],
  env: { ...process.env, VITE_DEV_SERVER_URL: `http://localhost:${port}`, ALEXEL_SMOKE: path.resolve(script), ALEXEL_SMOKE_SHOT: shot ? path.resolve(shot) : "" },
});
let stdoutBuf = "";
let maxListenersWarned = false;
let footprintLogged = false;
const inspectSmokeLine = (line) => {
  if (line.startsWith("SMOKE_CONSOLE ") && /MaxListenersExceededWarning/.test(line)) {
    maxListenersWarned = true;
  }
  if (line.startsWith("SMOKE_RESULT ") && !footprintLogged) {
    try {
      const parsed = JSON.parse(line.slice("SMOKE_RESULT ".length));
      const fp =
        parsed && typeof parsed === "object"
          ? parsed.system_footprint ?? parsed.footprint ?? (typeof parsed.core_mb === "number" ? parsed : null)
          : null;
      if (fp && typeof fp.core_mb === "number") {
        footprintLogged = true;
        process.stdout.write(
          `SMOKE_FOOTPRINT core_mb=${fp.core_mb} processes=${fp.processes ?? "?"} uptime_s=${fp.uptime_s ?? "?"} cpu_percent=${fp.cpu_percent ?? "?"}\n`
        );
      }
    } catch {
      /* ignore non-JSON smoke result */
    }
  }
};
child.stdout.on("data", (d) => {
  process.stdout.write(d);
  stdoutBuf += d.toString("utf8");
  let nl;
  while ((nl = stdoutBuf.indexOf("\n")) >= 0) {
    inspectSmokeLine(stdoutBuf.slice(0, nl));
    stdoutBuf = stdoutBuf.slice(nl + 1);
  }
});
child.stderr.on("data", (d) => {
  const s = d.toString();
  if (/MaxListenersExceededWarning/.test(s)) maxListenersWarned = true;
  if (!/Autofill|DevTools|GPU process|ERROR:CONSOLE/.test(s)) process.stderr.write(s);
});
const timer = setTimeout(() => child.kill("SIGKILL"), Number(process.env.ALEXEL_SMOKE_TIMEOUT) || 120000);
child.on("exit", async (code) => {
  clearTimeout(timer);
  if (stdoutBuf.trim()) inspectSmokeLine(stdoutBuf.trim());
  await server.close();
  if (maxListenersWarned) {
    process.stderr.write("SMOKE_FAIL MaxListenersExceededWarning detected in SMOKE_CONSOLE output.\n");
    process.exit(1);
  }
  process.exit(code ?? 1);
});
