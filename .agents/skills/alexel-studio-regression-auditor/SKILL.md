---
name: alexel-studio-regression-auditor
description: >-
  Static regression auditor for Alexel Studio checking unstyled popover/card/diff classes, undefined CSS vars, menu/TERMINAL_SAFE/IPC parity, literal HTML5 JSX entities, and stale v5.5 copy.
---

# alexel-studio-regression-auditor (Forged Capability)

Auto-forged by **ALEXEL-VERSE** and verified via isolated smoke test.

## Execution

Invoke immediately using the `alexel-verse` MCP tool `tool_run`:

```json
{
  "name": "alexel-studio-regression-auditor",
  "args": {
  "repoDir": "/Users/mac/Project-Alex/alexel-studio",
  "reportPath": "/tmp/alexel-smoke-regression.json"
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

Run this tool before and after major refactors or releases in alexel-studio to verify zero missing CSS classes (.cz-pop, .ag-*, .chat-diff*, .link-btn), zero undefined CSS variables, full menu/IPC wiring parity, zero raw HTML5 entities (&nearr;) in JSX, and zero stale deprecated copy.
