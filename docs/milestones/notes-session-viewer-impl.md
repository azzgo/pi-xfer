# session-viewer implementation notes (living doc)

Interface contract between the two implementation tiers:

```ts
// src/session-viewer/generate.ts — the only function the command tier calls
export interface GenerateOptions {
  sessionFile: string;      // input jsonl
  outputPath: string;       // html target
  themeName?: string;       // pi theme name, default "light"
}
export declare function generateSnapshot(opts: GenerateOptions): Promise<{ outputPath: string }>;

// src/session-viewer/open.ts
export declare function openInBrowser(path: string): Promise<void>;  // xdg-open/open/start, fire-and-forget
```

- /xfer session-view: ctx.sessionManager.getSessionFile() → temp path
  `<TMPDIR>/xfer-session-<ts>-<rand6>.html` → generateSnapshot → openInBrowser.
  Sweep >24h-old `xfer-session-*.html` in TMPDIR before generating.
- CLI (dist/session-viewer.cjs): arg = session file (optional; interactive
  pick from ~/.pi/agent/sessions when absent+TTY; refuse without TTY unless -o).
- Committed build product: `npm run build` must emit dist/session-viewer.cjs;
  npm test enforces byte-freshness of committed artifacts.

## Command tier (settled)

- `/xfer session-view` takes no arguments; the session file comes from
  `ctx.sessionManager.getSessionFile()`. A sweep failure is swallowed, a
  generate/open failure is reported as an error notification.
- Tests stub the tier through `XferCommandOptions.sessionViewer`
  (`generateSnapshot` / `openInBrowser` / `tempSnapshotPath` /
  `sweepOldSnapshots`); nothing injects real rendering.
- `src/session-viewer/cli.ts` injects the same four functions plus
  `listSessions` / `sessionsDir` / `isTty` / `prompt` / `stdout` / `stderr`
  through `CliDeps`, so `cli.test.ts` never prompts, never opens a browser and
  never reads the real `~/.pi/agent`.
- The menu dir is `$PI_AGENT_DIR/sessions` when that env var is set, else
  `~/.pi/agent/sessions`; up to 10 newest `.jsonl` by mtime.
- The CLI renders and prints `wrote <path>`; it never opens a browser, so it
  stays scriptable. Use `-o` for a stable path, otherwise the temp snapshot.
