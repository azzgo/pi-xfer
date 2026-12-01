# Roadmap

Deferred, real-need-gated items. Nothing here has a date; each entry names the
trigger that would move it into a milestone.

## pnpm workspace for bundling targets

When the picker-UI sharing surface grows — a third host wanting pick + note +
submit, or the cross-directory imports from `session-viewer.src/` into
`web-picker.src/ui/` start fighting every build — split the bundling targets
(`web-picker.src/`, `mesh-runtime.src/`, `adapterd.src/`, `daemon/`, the then
existing `session-viewer.src/`) into workspace packages under pnpm.

Why deferred (2026-11, session-viewer discussion): the immediate need was
sharing the picker subset between the userscript and the session snapshot
viewer. Source-level imports plus one esbuild bundle per target solve that
without touching the repo foundation — scripts, `npm test` discovery,
AGENTS.md build-product conventions, and every doc that says `npm run build`
stay as they are. npm has no pain point here (dependency list is tiny), so the
migration would be pure cost today. The trigger above is the third consumer,
not the second.
