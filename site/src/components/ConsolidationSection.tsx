import { useState } from "react";
import { useApp } from "../lib/appContext";

const TOOLS = [
  {
    old: "Editor + 18 plugins",
    name: "Full Monaco Editor 0.58.0",
    target: 0,
    note: "Bundled MIT TextMate grammars, sticky scroll, minimap, Peek Definition, Seti icons, and off-thread SQLite FTS5 search.",
  },
  {
    old: "Postman / Insomnia",
    name: "Native .http + Keychain",
    target: 1,
    note: "Version-controlled .http collections pull {{$secret}} directly from OS safeStorage — zero plaintext tokens.",
  },
  {
    old: "TablePlus / DBeaver",
    name: "5-Engine SQL & Redis Client",
    target: 1,
    note: "PostgreSQL, MySQL, SQLite, Redis, and MongoDB with transactional edits and encrypted Keychain profiles.",
  },
  {
    old: "Proprietary extension walls",
    name: "Open VSX & .vsix Extension Host",
    target: 5,
    note: "Official marketplace and offline .vsix packages run with vscode.diff, window.terminals, and un-hidden ExtContainerTabs inside a Node capability sandbox.",
  },
  {
    old: "Ad-hoc IDE context scripts",
    name: "Live MCP Bridge",
    target: 2,
    note: "Decoupled loopback JSON-RPC 2.0 MCP Server, Live Tool Playground, and optional ~/.claude/ide WebSocket bridge — zero bundled LLM runtime.",
  },
  {
    old: "Docker Desktop & external merge GUI",
    name: "Zero-Leak PTY & 3-Way Merge",
    target: 4,
    note: "Multiplexed SSH/WSL/Docker shells with strict teardown (killAllPtys), localhost Browser Tab, and inline 3-way Git conflict resolution.",
  },
] as const;

const CORE_NODES = [
  { t: "Monaco 0.58.0 + FTS5", s: "TextMate grammars & AST symbols" },
  { t: "OS Keychain safeStorage", s: "Encrypted DB, HTTP & Git secrets" },
  { t: "Live MCP Bridge", s: "127.0.0.1 JSON-RPC + ~/.claude/ide" },
  { t: "Zero-Leak PTY Manager", s: "Clean shell & Docker teardown" },
  { t: "3-Way Git Merge", s: "Inline conflict resolution + guard" },
  { t: "Open VSX & .vsix Host", s: "Hardened Node capability sandbox" },
] as const;

export function ConsolidationSection() {
  const { t } = useApp();
  const [curTool, setCurTool] = useState(0);
  const active = TOOLS[curTool];

  return (
    <section className="band" id="sec-consol">
      <div className="container">
        <div className="band-inner">
          <span className="xhair tl">+</span>
          <span className="xhair tr">+</span>
          <span className="eyebrow rv">{t("consol.eyebrow")}</span>
          <h2 className="h2 rv">{t("consol.h2")}</h2>
          <p className="lead rv">{t("consol.lead")}</p>

          <div className="consol-grid rv">
            <div className="tool-list">
              {TOOLS.map((tool, idx) => (
                <button
                  key={tool.name}
                  type="button"
                  className={idx === curTool ? "tool-row on" : "tool-row"}
                  onClick={() => setCurTool(idx)}
                >
                  <div>
                    <span className="old">{tool.old}</span>
                    <strong>{tool.name}</strong>
                  </div>
                  <span className="tool-arrow">&rarr;</span>
                </button>
              ))}
            </div>

            <div className="core-panel">
              <div className="core-panel-head">
                <span className="core-panel-title">Alexel Studio Local Core</span>
                <span className="mono core-panel-badge">0 external telemetry</span>
              </div>
              <div className="core-grid">
                {CORE_NODES.map((node, idx) => (
                  <div
                    key={node.t}
                    className={idx === active.target ? "core-node on" : "core-node"}
                  >
                    <b>{node.t}</b>
                    <span>{node.s}</span>
                  </div>
                ))}
              </div>
              <p className="core-summary">
                <strong>Replaces {active.old}:</strong> {active.note}
              </p>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
