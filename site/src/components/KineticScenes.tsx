import { useEffect, useState } from "react";
import type { KineticFeature } from "./KineticEditorGrid";

const PEEK_FILES = [
  {
    id: "auth",
    loc: "auth.ts:42",
    lines: [
      { n: 41, t: "export function verifyToken(raw: string) {" },
      { n: 42, t: "  const claims = decodeJwt(raw);", active: true },
      { n: 43, t: "  return claims.exp > Date.now() / 1000;" },
      { n: 44, t: "}" },
    ],
  },
  {
    id: "session",
    loc: "session.ts:18",
    lines: [
      { n: 17, t: "export async function loadSession(id: string) {" },
      { n: 18, t: "  return verifyToken(await store.get(id));", active: true },
      { n: 19, t: "}" },
    ],
  },
] as const;

const DEBUG_STEPS = [
  { line: 0, total: "0", tax: "—", status: "paused" },
  { line: 1, total: "48.00", tax: "5.28", status: "stepping" },
  { line: 2, total: "53.28", tax: "5.28", status: "returned" },
] as const;

const DB_ROWS = [
  { id: "ord_104", plan: "local", ms: "1.1ms", state: "ready" },
  { id: "ord_105", plan: "team", ms: "1.8ms", state: "synced" },
  { id: "ord_106", plan: "local", ms: "0.9ms", state: "ready" },
] as const;

const REMOTE_MODES = [
  { id: "SSH", host: "dev@prod-01", ports: [":3000", ":5432"], cmd: "alexel-daemon --mux" },
  { id: "WSL2", host: "ubuntu-24.04", ports: [":5173", ":8000"], cmd: "watcher attach ~/app" },
  { id: "Docker", host: "api-container", ports: [":8080", ":6379"], cmd: "exec -it /workspace" },
] as const;

/**
 * Bespoke live-DOM interactive scenes rendered inside expanded #more cards.
 * Pure React state + CSS keyframes (zero eval, zero inline style attributes, CSP-strict).
 */
export function KineticScene({ id }: { id: KineticFeature["id"] }) {
  const [peekIdx, setPeekIdx] = useState(0);
  const [dbgStep, setDbgStep] = useState(0);
  const [dbRun, setDbRun] = useState(1);
  const [httpRun, setHttpRun] = useState(1);
  const [remoteIdx, setRemoteIdx] = useState(0);
  const [locked, setLocked] = useState(true);

  useEffect(() => {
    if (id === "debug") {
      const t = window.setInterval(() => setDbgStep((s) => (s + 1) % DEBUG_STEPS.length), 1500);
      return () => window.clearInterval(t);
    }
    if (id === "tags") return;
    if (id === "http") {
      const t = window.setInterval(() => setHttpRun((n) => n + 1), 2900);
      return () => window.clearInterval(t);
    }
    if (id === "db") {
      const t = window.setInterval(() => setDbRun((n) => n + 1), 3200);
      return () => window.clearInterval(t);
    }
    if (id === "lock") {
      const t = window.setInterval(() => setLocked((v) => !v), 2400);
      return () => window.clearInterval(t);
    }
    return undefined;
  }, [id]);

  const stop = (e: React.MouseEvent) => e.stopPropagation();

  switch (id) {
    case "sticky":
      return (
        <div className="ks-frame ks-sticky" onClick={stop}>
          <div className="ks-bar">
            <span className="ks-dot" />
            <span className="ks-file">orderService.ts</span>
            <span className="ks-chip">AST Pinned</span>
          </div>
          <div className="ks-pinned">
            <div className="ks-pin-row"><span className="ks-ln">01</span><span><span className="ks-kw">export class</span> <span className="ks-fn">OrderService</span> &#123;</span></div>
            <div className="ks-pin-row ks-pin-sub"><span className="ks-ln">14</span><span><span className="ks-kw">async</span> <span className="ks-fn">checkout</span>(cart: Item[]) &#123;</span></div>
          </div>
          <div className="ks-scroll-mask">
            <div className="ks-scroll-track">
              <div className="ks-code-ln"><span className="ks-ln">41</span>const subtotal = sumItems(cart);</div>
              <div className="ks-code-ln"><span className="ks-ln">42</span>const tax = round(subtotal * 0.11);</div>
              <div className="ks-code-ln"><span className="ks-ln">43</span>await this.ledger.reserve(cart);</div>
              <div className="ks-code-ln"><span className="ks-ln">44</span>const receipt = signPayload(tax);</div>
              <div className="ks-code-ln"><span className="ks-ln">45</span>emit(&quot;order:settled&quot;, receipt.id);</div>
              <div className="ks-code-ln"><span className="ks-ln">46</span>return &#123; total: subtotal + tax &#125;;</div>
              <div className="ks-code-ln"><span className="ks-ln">41</span>const subtotal = sumItems(cart);</div>
              <div className="ks-code-ln"><span className="ks-ln">42</span>const tax = round(subtotal * 0.11);</div>
            </div>
          </div>
        </div>
      );

    case "tags":
      return (
        <div className="ks-frame ks-tags" onClick={stop}>
          <div className="ks-bar">
            <span className="ks-dot" />
            <span className="ks-file">Hero.tsx</span>
            <span className="ks-chip">Synced Pair</span>
          </div>
          <div className="ks-code-body">
            <div className="ks-code-ln">
              <span className="ks-ln">12</span>
              <span>&lt;</span>
              <span className="ks-tag-sync">
                <span className="ks-tag-a">section</span>
                <span className="ks-tag-b">article</span>
              </span>
              <span className="ks-caret" />
              <span className="ks-dim"> className=&quot;card&quot;&gt;</span>
            </div>
            <div className="ks-code-ln ks-indent"><span className="ks-ln">13</span><span className="ks-dim">&lt;h2&gt;Local-first workspace&lt;/h2&gt;</span></div>
            <div className="ks-code-ln ks-indent"><span className="ks-ln">14</span><span className="ks-dim">&lt;p&gt;Atomic rename in one edit.&lt;/p&gt;</span></div>
            <div className="ks-code-ln">
              <span className="ks-ln">15</span>
              <span>&lt;/</span>
              <span className="ks-tag-sync">
                <span className="ks-tag-a">section</span>
                <span className="ks-tag-b">article</span>
              </span>
              <span className="ks-caret" />
              <span>&gt;</span>
            </div>
          </div>
        </div>
      );

    case "peek": {
      const current = PEEK_FILES[peekIdx];
      return (
        <div className="ks-frame ks-peek" onClick={stop}>
          <div className="ks-bar">
            <span className="ks-dot" />
            <span className="ks-file">middleware.ts</span>
            <span className="ks-chip">Alt+F12</span>
          </div>
          <div className="ks-peek-host">
            <div className="ks-code-ln"><span className="ks-ln">09</span><span>const ok = <span className="ks-sym">verifyToken</span>(header);</span></div>
            <div className="ks-peek-box">
              <div className="ks-peek-tabs">
                {PEEK_FILES.map((f, i) => (
                  <button
                    key={f.id}
                    type="button"
                    className={i === peekIdx ? "ks-ptab on" : "ks-ptab"}
                    onClick={() => setPeekIdx(i)}
                  >
                    {f.loc}
                  </button>
                ))}
              </div>
              <div className="ks-peek-code" key={current.id}>
                {current.lines.map((ln) => (
                  <div
                    key={ln.n}
                    className={"active" in ln && ln.active ? "ks-code-ln ks-hi" : "ks-code-ln"}
                  >
                    <span className="ks-ln">{ln.n}</span>
                    <span>{ln.t}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      );
    }

    case "debug": {
      const cur = DEBUG_STEPS[dbgStep];
      return (
        <div className="ks-frame ks-debug" onClick={stop}>
          <div className="ks-bar">
            <span className="ks-dot ks-dot-live" />
            <span className="ks-file">cart.ts</span>
            <button
              type="button"
              className="ks-act-btn"
              onClick={() => setDbgStep((s) => (s + 1) % DEBUG_STEPS.length)}
            >
              Step ↵
            </button>
          </div>
          <div className="ks-dbg-split">
            <div className="ks-dbg-lines">
              {["const sum = 48.00;", "const tax = sum * 0.11;", "return sum + tax;"].map((code, i) => (
                <div key={code} className={cur.line === i ? "ks-dbg-row on" : "ks-dbg-row"}>
                  <span className={i === 1 ? "ks-bp on" : "ks-bp"} />
                  <span className="ks-ln">{21 + i}</span>
                  <span>{code}</span>
                </div>
              ))}
            </div>
            <div className="ks-watch">
              <div className="ks-watch-h">WATCH</div>
              <div><span>total</span><strong>{cur.total}</strong></div>
              <div><span>tax</span><strong>{cur.tax}</strong></div>
              <div><span>state</span><strong>{cur.status}</strong></div>
            </div>
          </div>
        </div>
      );
    }

    case "db":
      return (
        <div className="ks-frame ks-db" onClick={stop}>
          <div className="ks-bar">
            <span className="ks-dot" />
            <span className="ks-file">postgres · app_prod</span>
            <button type="button" className="ks-act-btn" onClick={() => setDbRun((n) => n + 1)}>
              Run
            </button>
          </div>
          <div className="ks-sql">SELECT id, plan, state FROM orders LIMIT 3;</div>
          <div className="ks-tbl" key={dbRun}>
            <div className="ks-tr ks-th"><span>id</span><span>plan</span><span>time</span><span>state</span></div>
            {DB_ROWS.map((row, idx) => (
              <div key={row.id} className="ks-tr ks-row-anim" data-i={String(idx)}>
                <span>{row.id}</span>
                <span>{row.plan}</span>
                <span className="ks-blue">{row.ms}</span>
                <span>{row.state}</span>
              </div>
            ))}
          </div>
        </div>
      );

    case "http":
      return (
        <div className="ks-frame ks-http" onClick={stop}>
          <div className="ks-bar">
            <span className="ks-method">POST</span>
            <span className="ks-file">/v1/checkout</span>
            <button type="button" className="ks-act-btn" onClick={() => setHttpRun((n) => n + 1)}>
              Send
            </button>
          </div>
          <div className="ks-http-body" key={httpRun}>
            <div className="ks-http-status">
              <span className="ks-ok">200 OK</span>
              <span className="ks-dim">18 ms · application/json</span>
            </div>
            <pre className="ks-json">{`{\n  "id": "ord_106",\n  "status": "settled",\n  "diff": "+1 field verified"\n}`}</pre>
          </div>
        </div>
      );

    case "mcp":
      return (
        <div className="ks-frame ks-mcp" onClick={stop}>
          <div className="ks-bar">
            <span className="ks-dot ks-dot-live" />
            <span className="ks-file">mcp.json</span>
            <span className="ks-chip">3 Connected</span>
          </div>
          <div className="ks-mcp-stage">
            <div className="ks-mcp-col">
              <div className="ks-node">stdio</div>
              <div className="ks-node">http</div>
            </div>
            <div className="ks-mcp-wires">
              <span className="ks-wire"><i className="ks-pkt" /></span>
              <span className="ks-wire ks-wire-b"><i className="ks-pkt ks-pkt-d" /></span>
            </div>
            <div className="ks-mcp-hub">MCP</div>
            <div className="ks-mcp-wires">
              <span className="ks-wire"><i className="ks-pkt ks-pkt-d" /></span>
            </div>
            <div className="ks-mcp-col">
              <div className="ks-node ks-node-b">Antigravity</div>
              <div className="ks-node">Claude</div>
              <div className="ks-node">Codex</div>
            </div>
          </div>
        </div>
      );

    case "remote": {
      const mode = REMOTE_MODES[remoteIdx];
      return (
        <div className="ks-frame ks-remote" onClick={stop}>
          <div className="ks-bar">
            <div className="ks-peek-tabs">
              {REMOTE_MODES.map((m, i) => (
                <button
                  key={m.id}
                  type="button"
                  className={i === remoteIdx ? "ks-ptab on" : "ks-ptab"}
                  onClick={() => setRemoteIdx(i)}
                >
                  {m.id}
                </button>
              ))}
            </div>
            <span className="ks-chip">Live Mux</span>
          </div>
          <div className="ks-rem-body" key={mode.id}>
            <div className="ks-rem-line"><span className="ks-blue">$</span> {mode.cmd}</div>
            <div className="ks-rem-line ks-dim">connected → {mode.host}</div>
            <div className="ks-rem-track">
              <span className="ks-rem-end">local</span>
              <span className="ks-wire ks-wire-long"><i className="ks-pkt" /></span>
              <span className="ks-rem-end">{mode.id}</span>
            </div>
            <div className="ks-rem-ports">
              {mode.ports.map((p) => (
                <span key={p} className="ks-chip">{p} fwd</span>
              ))}
            </div>
          </div>
        </div>
      );
    }

    case "lock":
      return (
        <div className="ks-frame ks-lock" onClick={stop}>
          <div className="ks-bar">
            <span className="ks-dot" />
            <span className="ks-file">safeStorage · ExtHost</span>
            <button type="button" className="ks-act-btn" onClick={() => setLocked((v) => !v)}>
              {locked ? "Peek" : "Lock"}
            </button>
          </div>
          <div className="ks-lock-rows">
            <div className="ks-sec-row">
              <span>API_KEY</span>
              <span className="ks-mono">{locked ? "••••••••••••••••" : "sk_local_9f2a…4c"}</span>
            </div>
            <div className="ks-sec-row">
              <span>ExtHost</span>
              <span className="ks-blue">Sandboxed</span>
            </div>
            <div className="ks-sec-row">
              <span>Telemetry</span>
              <span className="ks-ok">0 events</span>
            </div>
          </div>
        </div>
      );
  }
}
