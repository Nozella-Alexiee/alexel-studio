---
name: exthost-compat-prober
description: >-
  Static and live compatibility prober for Alexel Studio Extension Host against installed VS Code AI extensions (Claude Code, Codex, Cline, ESLint).
---

# exthost-compat-prober (Forged Capability)

Auto-forged by **ALEXEL-VERSE** and verified via isolated smoke test.

## Execution

Invoke immediately using the `alexel-verse` MCP tool `tool_run`:

```json
{
  "name": "exthost-compat-prober",
  "args": {
  "repoDir": "/Users/mac/Project-Alex/alexel-studio",
  "runLiveProbe": false
}
}
```

## Runtime & Dependencies
- **Runtime:** `bun-ts`
- **Dependencies:** None (standard library)

## Input Schema
```json
{
  "properties": null,
  "required": [
    "repoDir"
  ],
  "type": "object"
}
```

## Usage Guidance

Run with runLiveProbe=true after modifying electron/exthost/* or rebuilding dist-electron/exthost.cjs to verify real installed AI extensions (Anthropic.claude-code, openai.chatgpt, saoudrizwan.claude-dev, dbaeumer.vscode-eslint) activate and resolve their webview views without sandbox or Proxy invariant crashes.
