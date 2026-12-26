---
name: ui-surface-auditor
description: >-
  Audits opaque menu/popover surfaces, backdrop-filter modal trapping (createPortal), native select option styling, webview default body backgrounds, and site dropdown/drawer visibility.
---

# ui-surface-auditor (Forged Capability)

Auto-forged by **ALEXEL-VERSE** and verified via isolated smoke test.

## Execution

Invoke immediately using the `alexel-verse` MCP tool `tool_run`:

```json
{
  "name": "ui-surface-auditor",
  "args": {
  "repoDir": "/Users/mac/Project-Alex/alexel-studio"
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

Run this tool whenever editing IDE styles, sidebars, modals, Extension Host webviews, or site navigation menus to catch transparent popovers, backdrop-filter modal trapping, unstyled native selects, and invisible tab-focusable drawers.
