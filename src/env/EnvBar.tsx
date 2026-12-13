// Bilah di atas berkas .env: jumlah kunci, peringatan .gitignore & kunci hilang, buka tabel.

import { AlertTriangle, Table2 } from "lucide-react";
import { useEffect, useState } from "react";
import * as docs from "../editor/documents";
import { toastOnError, useStore } from "../state/store";
import { tl } from "../i18n";
import { addToGitignore, envStatus, openEnvTab, writeExample, type EnvStatus } from "./EnvTab";
import { envKeys, parseEnvLines } from "./parse";

export function EnvBar({ path }: { path: string }) {
  const dirty = useStore((s) => s.tabs[path]?.dirty);
  const [keys, setKeys] = useState<string[]>([]);
  const [st, setSt] = useState<EnvStatus | null>(null);
  const [rev, setRev] = useState(0);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const bump = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => setRev((n) => n + 1), 150);
    };
    const offText = docs.onDocTextChange((p) => {
      if (p === path) bump();
    });
    const offDoc = docs.onDocEvent((ev) => {
      if (
        (ev.type === "open" && ev.doc.path === path) ||
        ((ev.type === "change" || ev.type === "replace" || ev.type === "save") && ev.path === path)
      ) {
        bump();
      }
    });
    return () => {
      if (timer) clearTimeout(timer);
      offText();
      offDoc();
    };
  }, [path]);

  useEffect(() => {
    let alive = true;
    const k = envKeys(parseEnvLines(docs.currentText(path) ?? ""));
    setKeys(k);
    void envStatus(path, k)
      .then((next) => {
        if (alive) setSt(next);
      })
      .catch((e) => console.warn("Status .env", path, e));
    return () => {
      alive = false;
    };
  }, [path, dirty, rev]);
  return (
    <div className="db-sqlbar">
      <span className="hint">{tl("{n} kunci", { n: keys.length })}</span>
      {st?.ignored === false && (
        <button className="btn btn-sm env-bar-warn" onClick={() =>
            void toastOnError(addToGitignore(path).then(() => envStatus(path, keys).then(setSt)), (error) => tl("Gagal menambahkan ke .gitignore: {error}", { error }))
          } title={tl("Tambahkan ke .gitignore")}>
          <AlertTriangle size={11} /> {tl("Tidak di .gitignore")}
        </button>
      )}
      {st && st.missing.length > 0 && <span className="tone-warning-fg" title={st.missing.join(", ")}>{tl("{n} kunci dari .env.example belum diisi", { n: st.missing.length })}</span>}
      <span className="spacer" />
      {!st?.example && (
        <button className="btn btn-sm" onClick={() =>
            void toastOnError(
              writeExample(path, parseEnvLines(docs.currentText(path) ?? "")).then(() => setRev((n) => n + 1)),
              (error) => tl("Gagal membuat .env.example: {error}", { error })
            )
          }>
          {tl("Buat .env.example")}
        </button>
      )}
      <button className="btn btn-sm" onClick={() => openEnvTab(path)}>
        <Table2 size={11} /> {tl("Edit sebagai tabel")}
      </button>
    </div>
  );
}
