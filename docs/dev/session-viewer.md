# Session viewer — validated rendering base (from prototype)

[简体中文](session-viewer.zh.md)

Prototype branch: `prototype/session-viewer` (commit 3066ec5). Validated in a
real browser on a 620-message session with mermaid fences and tool blocks.

## Verdict

Rendering base = **pi's `export-html` module imported directly**, with
`themeName` passed in — not the `pi --export` CLI.

```
import { exportFromFile } from "<pi>/dist/core/export-html/index.js";
await exportFromFile(sessionJsonl, { outputPath, themeName: "light" });
// then string-inject two patches before </head> / </body>
```

Why not the CLI: `pi --theme <light.json> --export` does not wire the theme
into `exportFromFile` (`dist/main.js:566` passes only the input/output path),
so CLI output is always the hardcoded dark palette. Confirmed on 1.7.0; worth
reporting upstream. Own-renderer variants (pi-web bubbles / agentsview
replica) were prototyped and rejected: pi's template already ships tree
navigation, fork/leaf deep-links, thinking collapse, tool blocks, hljs,
marked — the injection surface is strictly smaller.

## Injection layers (the only things we add)

1. **Theme** — `themeName` (any pi theme incl. user themes) flows through
   `generateThemeVars` into the template's `{{THEME_VARS}}`; no hand-maintained
   token map. Prototype needed only a 3-line tweak of
   `--toolPendingBg/--toolSuccessBg/--toolErrorBg`.
2. **Mermaid** — `mermaid@11` ESM, poll-scan `pre code[class*="mermaid"]`,
   render to SVG, replace the `<pre>`; failures surface as red text.
3. **Picker overlay** (`overlay.ts`, one self-contained injected script) —
   web-picker-style draggable FAB (pick count) + expandable panel with a
   target `<select>`, clear, ✕, note input and `SEND`. Interaction copies the
   web picker's pick mode: the page opens in plain browsing mode, a FAB click
   enters pick mode (crosshair cursor, a hint chip at the top center, dashes on
   hover), and Esc leaves it — Esc closes the note card or the panel first if
   either is up. In pick mode a click on an `[id^="entry-"]` picks it (a
   non-collapsed selection inside the entry becomes the excerpt, the entry text
   otherwise, 200 chars); a second click on an already-picked entry opens that
   pick's note card instead of unpicking, and the card's `remove`, its ✕, or
   the panel's `remove` drops the msgId. Picked entries carry a 2px accent
   outline. The panel opens from the FAB's right-click or from the two rows its
   hover fan-out reveals (`panel`, `picks <count>`) and never enters pick mode
   itself. Clicks that land on the page's own affordances (links,
   buttons, the inline-onclick expanders) are left to the page, so expanding a
   tool block still works. Send is the broker contract from `src/core/wire.ts` —
   `hello` → `targets.list` → `annotation.submit` → `ack{handoff_id}` — with
   the outcome (or `broker not reachable (is it running?)`) in the panel's
   status line, never a modal. Picks stay `{sessionId, msgId, excerpt}` Pick
   coordinates (see CONTEXT.md "Session Snapshot Viewer").

## Stability risk (adapter required)

`exportFromFile` lives under pi's `dist/` — not a documented API. The
implementation must isolate the import behind an adapter that:

- resolves the pi install path (derive from `import.meta` / pi's own paths)
- probes for `exportFromFile`; on absence or signature change, falls back to
  the `pi --export` CLI **plus** a dark→light token remap table (the
  prototype's deleted table is recoverable from the prototype branch)

## Non-goals carried over from the design round

Mesh delivery, live tail, page-tool forensics, target-session binding —
see the design-round decision table in the session history; terms in
CONTEXT.md ("Session Snapshot Viewer").
