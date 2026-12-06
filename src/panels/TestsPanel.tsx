// Test Explorer: pohon test dari ekstensi (vscode.tests), jalankan per item / semua, lihat hasil.

import { CheckCircle2, ChevronDown, ChevronRight, CircleSlash, Circle, FlaskConical, Play, RefreshCw, Sparkles, Square, XCircle } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import * as A from "../app/actions";
import { Empty, IconButton, Spinner } from "../components/ui";
import { uriToPath } from "../editor/lsp";
import { setLayout, toast, useStore } from "../state/store";
import { api, errMsg } from "../lib/ipc";
import { setTabDraft, useAgentSessions } from "../claude/claude";
import { aggregate, cancelTests, refreshTests, resolveTests, runTests, useTests, type TestCtl, type TestNode, type TestState } from "../exthost/tests";
import { tl } from "../i18n";

function StateIcon({ state }: { state?: TestState }) {
  if (state === "running" || state === "queued") return <Spinner size={12} />;
  if (state === "passed") return <CheckCircle2 size={13} className="tone-success-fg" aria-label={tl("Lulus")} />;
  if (state === "failed" || state === "errored") return <XCircle size={13} className="tone-danger-fg" aria-label={tl("Gagal")} />;
  if (state === "skipped") return <CircleSlash size={13} className="hint" aria-label={tl("Dilewati")} />;
  return <Circle size={12} className="hint" aria-hidden />;
}

const run = (ctl: string, keys: string[]) => void runTests(ctl, keys).catch((e) => toast(errMsg(e), "error"));

function Node({ ctl, node, depth }: { ctl: string; node: TestNode; depth: number }) {
  const results = useTests((s) => s.results);
  const [open, setOpen] = useState(depth < 1);
  const expandable = node.children.length > 0 || node.canResolveChildren;
  const state = aggregate(node, results);
  const res = results[node.key];
  const toggle = () => {
    if (!open && node.canResolveChildren && !node.children.length) void resolveTests(node.key);
    setOpen((o) => !o);
  };
  const reveal = () => {
    if (!node.uri) return;
    void A.openFile(uriToPath(node.uri), node.range ? { line: node.range.s.l + 1, col: node.range.s.c + 1 } : {});
  };
  return (
    <>
      <div className={`tree-row test-row ${state ? `is-${state}` : ""}`} style={{ paddingLeft: 8 + depth * 12 }} title={res?.message ?? node.error ?? node.label}>
        <button className="tree-chev" onClick={toggle} aria-label={open ? tl("Ciutkan") : tl("Bentangkan")} disabled={!expandable}>
          {expandable ? open ? <ChevronDown size={12} /> : <ChevronRight size={12} /> : null}
        </button>
        <StateIcon state={node.busy ? "running" : state} />
        <button className="test-label" onClick={reveal} onDoubleClick={() => run(ctl, [node.key])}>
          {node.label}
          {node.description && <span className="ext-tree-desc">{node.description}</span>}
          {res?.duration !== undefined && <span className="ext-tree-desc">{Math.round(res.duration)} ms</span>}
        </button>
        <IconButton label={tl("Jalankan {name}", { name: node.label })} onClick={() => run(ctl, [node.key])}>
          <Play size={12} />
        </IconButton>
      </div>
      {open && node.children.map((c) => <Node key={c.key} ctl={ctl} node={c} depth={depth + 1} />)}
      {(open || !expandable) && res?.message && (state === "failed" || state === "errored") && <pre className="test-message" style={{ marginLeft: 28 + depth * 12 }}>{res.message}</pre>}
    </>
  );
}

function Controller({ c }: { c: TestCtl }) {
  return (
    <section>
      <div className="git-section-head">
        <span>{c.label}</span>
        <span className="spacer" />
        <IconButton label={tl("Muat ulang test")} onClick={() => void refreshTests(c.id)}>
          <RefreshCw size={12} />
        </IconButton>
        <IconButton label={tl("Jalankan semua")} onClick={() => run(c.id, [])} disabled={!c.profiles.length}>
          <Play size={12} />
        </IconButton>
      </div>
      {c.items.length ? c.items.map((n) => <Node key={n.key} ctl={c.id} node={n} depth={0} />) : <div className="hint pad-x">{tl("Belum ada test yang ditemukan.")}</div>}
    </section>
  );
}

export default function TestsPanel() {
  const root = useStore((s) => s.root);
  const controllers = useTests((s) => s.controllers);
  const runs = useTests((s) => s.runs);
  const results = useTests((s) => s.results);
  const [frameworks, setFrameworks] = useState<{ framework: string; label: string; configPath?: string }[]>([]);
  const [selectedFw, setSelectedFw] = useState<string>("");
  const [nativeRunning, setNativeRunning] = useState(false);
  const [nativeResult, setNativeResult] = useState<{
    framework: string;
    passed: number;
    failed: number;
    skipped: number;
    durationMs: number;
    cases: { name: string; file?: string; line?: number; status: "passed" | "failed" | "skipped"; durationMs?: number; error?: string; stack?: string }[];
  } | null>(null);

  const refreshDetect = useCallback(async () => {
    if (!root) return setFrameworks([]);
    try {
      const detected = await api.testDetect(root);
      setFrameworks(detected);
      setSelectedFw((cur) => (detected.some((d) => d.framework === cur) ? cur : detected[0]?.framework ?? ""));
    } catch {
      setFrameworks([]);
    }
  }, [root]);

  useEffect(() => {
    void resolveTests(null);
    void refreshDetect();
  }, [refreshDetect]);

  const runNative = async (fw?: string) => {
    if (!root) return toast(tl("Buka folder project terlebih dahulu."), "info");
    setNativeRunning(true);
    try {
      const targetFw = fw || selectedFw || frameworks[0]?.framework;
      const res = await api.testRun(root, targetFw ? { framework: targetFw } : undefined);
      setNativeResult(res);
      toast(tl("{p} lulus · {f} gagal", { p: res.passed, f: res.failed }), res.failed > 0 ? "error" : "success");
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setNativeRunning(false);
    }
  };

  const fixWithAi = () => {
    const tabKey = useAgentSessions.getState().activeTabKey;
    setTabDraft(tabKey, { draftText: tl("Tolong perbaiki test yang gagal berikut: @test-fail") });
    setLayout({ right: true, rightView: "claude" });
  };

  const vals = Object.values(results);
  const passed = (nativeResult?.passed ?? 0) + vals.filter((r) => r.state === "passed").length;
  const failed = (nativeResult?.failed ?? 0) + vals.filter((r) => r.state === "failed" || r.state === "errored").length;

  if (!controllers.length && !frameworks.length) {
    return (
      <Empty icon={<FlaskConical size={24} />} title={tl("Tests")}>
        {tl("Belum ada framework test terdeteksi (Vitest, Jest, Pytest, Go, Cargo) atau ekstensi test.")}
      </Empty>
    );
  }
  return (
    <div className="tests-panel">
      <div className="side-head">
        <span className="side-title">{tl("Tests")}</span>
        <span className="hint">{passed || failed ? tl("{p} lulus · {f} gagal", { p: passed, f: failed }) : ""}</span>
        <span className="spacer" />
        <IconButton label={tl("Deteksi ulang")} onClick={() => void refreshDetect()}>
          <RefreshCw size={12} />
        </IconButton>
        {runs > 0 || nativeRunning ? (
          <IconButton
            label={tl("Hentikan test")}
            tone="danger"
            onClick={() => {
              cancelTests();
              if (root) void api.testCancel(root);
            }}
          >
            <Square size={12} />
          </IconButton>
        ) : (
          <IconButton
            label={tl("Jalankan semua test")}
            onClick={() => {
              if (frameworks.length) void runNative(selectedFw || frameworks[0].framework);
              controllers.forEach((c) => c.profiles.length && run(c.id, []));
            }}
          >
            <Play size={13} />
          </IconButton>
        )}
      </div>
      <div className="side-scroll">
        {frameworks.length > 0 && (
          <section>
            <div className="git-section-head">
              {frameworks.length > 1 ? (
                <select
                  className="input select"
                  aria-label={tl("Pilih framework test")}
                  value={selectedFw || frameworks[0].framework}
                  onChange={(e) => setSelectedFw(e.target.value)}
                >
                  {frameworks.map((f) => (
                    <option key={f.framework} value={f.framework}>{f.label}</option>
                  ))}
                </select>
              ) : (
                <span>{frameworks[0].label}</span>
              )}
              <span className="spacer" />
              {nativeResult && nativeResult.failed > 0 && (
                <button type="button" className="btn btn-xs btn-claude" onClick={fixWithAi}>
                  <Sparkles size={11} aria-hidden /> {tl("Perbaiki (@test-fail)")}
                </button>
              )}
              <IconButton label={tl("Jalankan test bawaan")} onClick={() => void runNative(selectedFw || frameworks[0].framework)}>
                <Play size={12} />
              </IconButton>
            </div>
            {nativeRunning && <div className="hint pad-x">{tl("Menjalankan test…")}</div>}
            {nativeResult?.cases.map((c, idx) => (
              <div key={`${c.name}-${idx}`}>
                <div className={`tree-row test-row is-${c.status}`} style={{ paddingLeft: 10 }}>
                  <StateIcon state={c.status} />
                  <button
                    className="test-label"
                    onClick={() => c.file && void A.openFile(c.file, c.line ? { line: c.line, col: 1 } : {})}
                  >
                    {c.name}
                    {c.durationMs !== undefined && <span className="ext-tree-desc">{Math.round(c.durationMs)} ms</span>}
                  </button>
                </div>
                {c.status === "failed" && (c.stack || c.error) && (
                  <pre className="test-message" style={{ marginLeft: 24 }}>{c.stack || c.error}</pre>
                )}
              </div>
            ))}
          </section>
        )}
        {controllers.map((c) => (
          <Controller key={c.id} c={c} />
        ))}
      </div>
    </div>
  );
}
