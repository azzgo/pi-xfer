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
