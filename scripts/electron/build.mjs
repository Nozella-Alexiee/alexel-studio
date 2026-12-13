// Bundel main process & preload Electron dengan esbuild ke dist-electron/.
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { build, context } from "esbuild";

const embeddedUpdatePubKey = (process.env.ALEXEL_UPDATE_PUBKEY ?? "").trim();

const shared = {
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  sourcemap: true,
  logLevel: "info",
  define: {
    __ALEXEL_UPDATE_PUBKEY__: JSON.stringify(embeddedUpdatePubKey),
  },
  // Driver database, ws, & bundled-typescript dimuat lazy dari node_modules (termasuk asarUnpack).
  external: ["electron", "node-pty", "@parcel/watcher", "bundled-typescript", "pg", "pg-cursor", "mysql2", "mongodb", "ioredis", "ws"],
};

export const entries = [
  { entryPoints: ["electron/main.ts"], outfile: "dist-electron/main.cjs" },
  { entryPoints: ["electron/preload.ts"], outfile: "dist-electron/preload.cjs" },
  { entryPoints: ["electron/browserPreload.ts"], outfile: "dist-electron/browserPreload.cjs" },
  // Proses extension host (dijalankan sebagai child process oleh main).
  { entryPoints: ["electron/exthost/host.ts"], outfile: "dist-electron/exthost.cjs" },
  // Pengekstrak vsix besar (proses anak).
  { entryPoints: ["electron/extractor.ts"], outfile: "dist-electron/extractor.cjs" },
  // Jembatan stdio untuk worker Node berbasis --stdio di utilityProcess.
  { entryPoints: ["electron/stdioWorker.ts"], outfile: "dist-electron/stdioWorker.cjs" },
  // Worker terisolasi untuk indexing AST + SQLite FTS5 + Hybrid Embeddings.
  { entryPoints: ["electron/codebaseWorker.ts"], outfile: "dist-electron/codebaseWorker.cjs" },
];

export async function buildAll() {
  for (const e of entries) fs.rmSync(`${e.outfile}.map`, { force: true });
  await Promise.all(entries.map((e) => build({ ...shared, ...e, sourcemap: false, minify: true })));
}

export async function watchAll(onRebuild) {
  const ctxs = await Promise.all(
    entries.map((e) =>
      context({
        ...shared,
        ...e,
        plugins: [{ name: "notify", setup: (b) => b.onEnd((r) => !r.errors.length && onRebuild?.()) }],
      })
    )
  );
  await Promise.all(ctxs.map((c) => c.watch()));
  return ctxs;
}

// pathToFileURL: benar di Windows (file:///C:/...) dan untuk path berisi spasi.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await buildAll();
