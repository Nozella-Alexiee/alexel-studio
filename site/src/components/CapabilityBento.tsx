import {
  Bug,
  Container,
  Database,
  FileCode2,
  GitMerge,
  Layers,
  Plug,
} from "lucide-react";
import { useApp } from "../lib/appContext";

export function CapabilityBento() {
  const { t } = useApp();

  return (
    <section className="band" id="sec-bento">
      <div className="container">
        <span className="eyebrow rv">{t("bento.eyebrow")}</span>
        <h2 className="h2 rv">{t("bento.h2")}</h2>
        <p className="lead rv">{t("bento.lead")}</p>

        <div className="bento">
          {/* Row 1: 7 + 5 */}
          <div className="bcard c7 rv">
            <div className="bcard-icon">
              <Layers size={17} aria-hidden="true" />
            </div>
            <div>
              <h3>Beyond-Monaco CodeMirror 6</h3>
              <p>
                AST sticky scroll keeps enclosing scopes pinned while you navigate large modules,
                paired with a virtual-scroll minimap, column rulers, and off-thread FTS5 symbol
                search.
              </p>
            </div>
            <div className="mini-ui minimap-row">
              <div>
                <div className="minimap-title">export class IndexingWorker {"{"}</div>
                <div>&nbsp;&nbsp;indexBatch(files: string[]) {"{"}</div>
                <div className="tok-faint">
                  &nbsp;&nbsp;&nbsp;&nbsp;return fts5.write(files, 250);
                  <span className="bento-caret" aria-hidden="true" />
                </div>
                <div>&nbsp;&nbsp;{"}"}</div>
              </div>
              <div className="minimap-bars">
                <i className="hi w90" />
                <i className="w72" />
                <i className="w84" />
                <i className="hi w65" />
                <i className="w52" />
                <i className="w78" />
              </div>
            </div>
          </div>

          <div className="bcard c5 rv rv-d1">
            <div className="bcard-icon">
              <GitMerge size={17} aria-hidden="true" />
            </div>
            <div>
              <h3>3-Way Git Merge</h3>
              <p>
                Resolve conflicts side-by-side inside the editor — accept current, incoming, or both
                hunks without switching apps.
              </p>
            </div>
            <div className="mini-ui flush">
              <div className="d-del">- const timeout = 1200; // HEAD</div>
              <div className="d-add">+ const timeout = 4500; // main</div>
              <div className="d-ctx">[Current] &nbsp;[Incoming] &nbsp;[Both]</div>
            </div>
          </div>

          {/* Row 2: 4 + 4 + 4 */}
          <div className="bcard c4 rv">
            <div className="bcard-icon">
              <Database size={17} aria-hidden="true" />
            </div>
            <div>
              <h3>5 Database Engines</h3>
              <p>
                PostgreSQL, MySQL, SQLite, Redis, and MongoDB with transactional edits, ER diagrams,
                and Keychain credentials.
              </p>
            </div>
          </div>

          <div className="bcard c4 rv rv-d1">
            <div className="bcard-icon">
              <Container size={17} aria-hidden="true" />
            </div>
            <div>
              <h3>Docker &amp; Localhost Tab</h3>
              <p>
                Inspect containers, stream logs, and preview active dev servers right beside your
                code — zero extra windows.
              </p>
            </div>
          </div>

          <div className="bcard c4 rv rv-d2">
            <div className="bcard-icon">
              <FileCode2 size={17} aria-hidden="true" />
            </div>
            <div>
              <h3>Local Jupyter Notebooks</h3>
              <p>
                Execute <code>.ipynb</code> cells directly against your local virtualenv with inline
                outputs and zero cloud accounts.
              </p>
            </div>
          </div>

          {/* Row 3: 5 + 7 */}
          <div className="bcard c5 rv">
            <div className="bcard-icon">
              <Bug size={17} aria-hidden="true" />
            </div>
            <div>
              <h3>DAP Debugger</h3>
              <p>
                Set breakpoints, inspect watches, and step through Node, Python, Go, or Rust with
                Smart Run presets.
              </p>
            </div>
            <div className="mini-ui">
              <div className="tok-rose">&#9679; pricing.ts:18 &middot; paused</div>
              <div>
                taxRate: <span className="tok-ok">0.11</span> &nbsp; subtotal:{" "}
                <span className="tok-cyan">118000</span>
              </div>
            </div>
          </div>

          <div className="bcard c7 rv rv-d1">
            <div className="bcard-icon">
              <Plug size={17} aria-hidden="true" />
            </div>
            <div>
              <h3>Live MCP Registry &amp; Tool Playground</h3>
              <p>
                Manage global and project <code>.alexel/mcp.json</code> servers, authenticate via
                OAuth 2.1, browse Resources &amp; Prompts, and test JSON-RPC tool schemas visually.
              </p>
            </div>
            <div className="mini-ui mcp-flex">
              <span>
                <span className="tok-sapphire">POST</span> 127.0.0.1/mcp &middot;{" "}
                <span className="tok-bright">GetDiagnostics</span>
              </span>
              <span className="tok-ok">200 OK &middot; 3.2 ms</span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
