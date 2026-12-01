/**
 * Session snapshot generation.
 *
 * The rendering base is pi's own `export-html` module (`exportFromFile`), which
 * takes a `themeName` — the `pi --export` CLI does not wire the theme through,
 * so its output is always the hardcoded dark palette. `exportFromFile` lives
 * under pi's `dist/`, which is not a documented API: it is resolved defensively
 * and, when absent or throwing, the CLI takes over as a dark-themed fallback.
 *
 * After rendering, two patches are injected as strings: a mermaid renderer and
 * the picker overlay that emits `{sessionId, msgId, excerpt}` pick coordinates.
 */
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const PI_PACKAGE = "@earendil-works/pi-coding-agent";
const EXPORT_MODULE = "dist/core/export-html/index.js";
const DEFAULT_THEME = "light";

export interface GenerateOptions {
  sessionFile: string;
  outputPath: string;
  themeName?: string;
}

export interface ExporterOptions {
  outputPath: string;
  themeName: string;
}

export type SessionExporter = (sessionFile: string, options: ExporterOptions) => Promise<unknown>;

export interface GenerateDeps {
  resolveExporter?: () => Promise<SessionExporter | undefined>;
  exportViaCli?: (sessionFile: string, outputPath: string) => Promise<void>;
}

const SESSION_ID_TOKEN = "__XFS_SESSION_ID__";

const THEME_TWEAK = `<style>
:root { --toolPendingBg: #f8f4ec; --toolSuccessBg: #eef5ef; --toolErrorBg: #faf0ef; }
</style>`;

const MERMAID_PATCH = `<script type="module">
  import mermaid from 'https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs';
  mermaid.initialize({ startOnLoad: false, theme: 'neutral' });
  const renderAll = async () => {
    for (const code of document.querySelectorAll('pre code[class*="mermaid"]')) {
      const host = document.createElement('div');
      try {
        const { svg } = await mermaid.render('mmd-' + Math.random().toString(36).slice(2), code.textContent);
        host.innerHTML = svg;
      } catch (error) {
        host.textContent = 'mermaid render failed: ' + error.message;
        host.style.color = '#b91c1c';
      }
      const pre = code.closest('pre');
      if (pre) pre.replaceWith(host);
    }
  };
  let tries = 0;
  const timer = setInterval(() => {
    renderAll();
    if (++tries > 10 || !document.querySelector('pre code[class*="mermaid"]')) clearInterval(timer);
  }, 500);
</script>
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.css">`;

const PICKER_PATCH = `<script>
(function () {
  const sessionId = __XFS_SESSION_ID__;
  const picks = [];
  const fab = document.createElement('div');
  fab.textContent = '0';
  fab.title = 'xfer pick (drag to move)';
  fab.style.cssText = 'position:fixed;bottom:24px;left:24px;z-index:99999;width:44px;height:44px;border-radius:50%;background:#7c3aed;color:#fff;font:600 15px system-ui;display:flex;align-items:center;justify-content:center;cursor:grab;box-shadow:0 4px 14px rgba(0,0,0,.25);user-select:none;touch-action:none';
  const panel = document.createElement('div');
  panel.style.cssText = 'position:fixed;z-index:99998;width:340px;max-height:300px;background:#ffffff;border:1px solid #e2e8f0;border-radius:10px;box-shadow:0 8px 30px rgba(0,0,0,.18);font:13px system-ui;color:#0f172a;display:none;flex-direction:column;overflow:hidden';
  const head = document.createElement('div');
  head.style.cssText = 'display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid #e2e8f0;font-weight:600';
  const toggle = document.createElement('button');
  toggle.textContent = 'pick: OFF';
  toggle.style.cssText = 'padding:4px 10px;border:1px solid #94a3b8;background:#ffffff;color:#0f172a;border-radius:6px;cursor:pointer;font-weight:600';
  const clear = document.createElement('button');
  clear.textContent = 'clear';
  clear.style.cssText = 'padding:4px 10px;border:1px solid #94a3b8;background:#ffffff;color:#0f172a;border-radius:6px;cursor:pointer';
  const spacer = document.createElement('span');
  spacer.style.cssText = 'flex:1';
  const close = document.createElement('span');
  close.textContent = '✕';
  close.style.cssText = 'cursor:pointer;color:#64748b;padding:0 4px';
  const list = document.createElement('div');
  list.style.cssText = 'flex:1;overflow:auto;padding:6px 12px;font-size:12px;color:#475569';
  const note = document.createElement('input');
  note.placeholder = 'note (optional)';
  note.style.cssText = 'margin:8px 12px 0;padding:8px;border:1px solid #cbd5e1;border-radius:8px;font:13px system-ui';
  const send = document.createElement('button');
  send.textContent = 'SEND';
  send.style.cssText = 'margin:8px 12px;padding:8px;background:#7c3aed;color:#fff;border:0;border-radius:8px;cursor:pointer;font-weight:600';
  head.append(toggle, clear, spacer, close);
  panel.append(head, list, note, send);
  document.body.append(fab, panel);

  let open = false;
  const place = () => {
    const box = fab.getBoundingClientRect();
    panel.style.left = Math.min(box.left, innerWidth - 356) + 'px';
    panel.style.bottom = (innerHeight - box.top + 10) + 'px';
    panel.style.top = 'auto';
  };
  fab.onclick = () => {
    if (fab.dataset.dragged) { fab.dataset.dragged = ''; return; }
    open = !open;
    panel.style.display = open ? 'flex' : 'none';
    if (open) place();
  };
  close.onclick = () => { open = false; panel.style.display = 'none'; };

  fab.onpointerdown = (event) => {
    const startX = event.clientX, startY = event.clientY, start = fab.getBoundingClientRect();
    const move = (next) => {
      const dx = next.clientX - startX, dy = next.clientY - startY;
      if (Math.abs(dx) + Math.abs(dy) > 4) fab.dataset.dragged = '1';
      fab.style.left = Math.max(4, Math.min(innerWidth - 48, start.left + dx)) + 'px';
      fab.style.top = Math.max(4, Math.min(innerHeight - 48, start.top + dy)) + 'px';
      fab.style.bottom = 'auto';
    };
    const up = () => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      if (open) place();
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
  };

  let picking = false;
  toggle.onclick = () => {
    picking = !picking;
    toggle.textContent = 'pick: ' + (picking ? 'ON' : 'OFF');
    toggle.style.background = picking ? '#fef3c7' : '#ffffff';
    toggle.style.borderColor = picking ? '#d97706' : '#94a3b8';
  };
  clear.onclick = () => {
    picks.length = 0;
    for (const el of document.querySelectorAll('[data-xfer-picked]')) {
      el.style.outline = '';
      delete el.dataset.xferPicked;
    }
    render();
  };
  send.onclick = () => {
    const payload = { type: 'xfer-session-view-submit', sessionId: sessionId, note: note.value, picks: picks.slice() };
    console.log('xfer session-view submit (stub)', JSON.stringify(payload));
    window.postMessage(payload, '*');
  };

  document.addEventListener('click', (event) => {
    if (!picking) return;
    const el = event.target.closest('[id^="entry-"]');
    if (!el) return;
    event.preventDefault();
    event.stopPropagation();
    const msgId = el.id.slice('entry-'.length);
    const selection = getSelection();
    const excerpt = selection && !selection.isCollapsed && el.contains(selection.anchorNode)
      ? selection.toString().slice(0, 200)
      : (el.textContent || '').trim().slice(0, 200);
    if (!picks.some((pick) => pick.msgId === msgId && pick.excerpt === excerpt)) {
      picks.push({ sessionId: sessionId, msgId: msgId, excerpt: excerpt });
      el.style.outline = '2px solid #d97706';
      el.dataset.xferPicked = msgId + '|' + excerpt;
    }
    render();
  }, true);

  function render() {
    fab.textContent = String(picks.length);
    fab.style.background = picks.length ? '#d97706' : '#7c3aed';
    if (!picks.length) {
      list.innerHTML = '<div style="color:#94a3b8;padding:8px 0">turn pick ON, then click messages</div>';
      return;
    }
    list.innerHTML = picks.map((pick, index) => {
      const preview = pick.excerpt.slice(0, 80).replace(/</g, '&lt;');
      return '<div style="padding:4px 0;border-bottom:1px solid #f1f5f9"><b>#' + (index + 1) + ' ' + pick.msgId + '</b>'
        + '<div style="color:#94a3b8;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + preview + '</div></div>';
    }).join('');
  }
  render();
})();
</script>`;

export function sessionIdFromJsonl(source: string): string {
  for (const line of source.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const row = JSON.parse(trimmed) as { type?: unknown; id?: unknown };
      if (row.type === "session" && typeof row.id === "string" && row.id) return row.id;
    } catch {
      continue;
    }
  }
  return "";
}

export function injectPatches(html: string, sessionId: string): string {
  const picker = PICKER_PATCH.replace(SESSION_ID_TOKEN, JSON.stringify(sessionId));
  const withPicker = injectAt(html, "</body>", picker, false);
  return injectAt(withPicker, "</head>", `${THEME_TWEAK}\n${MERMAID_PATCH}`, true);
}

function injectAt(html: string, marker: string, block: string, prependFallback: boolean): string {
  const index = html.indexOf(marker);
  if (index === -1) return prependFallback ? `${block}\n${html}` : `${html}\n${block}`;
  return `${html.slice(0, index)}${block}\n${html.slice(index)}`;
}

function packageRootOf(moduleFile: string): string | undefined {
  let dir = path.dirname(moduleFile);
  for (let depth = 0; depth < 8; depth += 1) {
    if (fs.existsSync(path.join(dir, "package.json"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
  return undefined;
}

export function piExportModulePath(): string | undefined {
  try {
    const root = packageRootOf(fileURLToPath(import.meta.resolve(PI_PACKAGE)));
    const candidate = root ? path.join(root, EXPORT_MODULE) : undefined;
    if (candidate && fs.existsSync(candidate)) return candidate;
  } catch {
    void 0;
  }
  return modulePathFromNodeModules();
}

function modulePathFromNodeModules(): string | undefined {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (;;) {
    const candidate = path.join(dir, "node_modules", PI_PACKAGE, EXPORT_MODULE);
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

export async function resolveExporter(): Promise<SessionExporter | undefined> {
  const modulePath = piExportModulePath();
  if (!modulePath) return undefined;
  try {
    const module = (await import(pathToFileURL(modulePath).href)) as { exportFromFile?: unknown };
    if (typeof module.exportFromFile !== "function") return undefined;
    return module.exportFromFile as SessionExporter;
  } catch {
    return undefined;
  }
}

export async function exportViaCli(sessionFile: string, outputPath: string): Promise<void> {
  await promisify(execFile)("pi", ["--export", sessionFile, outputPath]);
}

export async function generateSnapshot(opts: GenerateOptions, deps: GenerateDeps = {}): Promise<{ outputPath: string }> {
  const themeName = opts.themeName ?? DEFAULT_THEME;
  const source = await readFile(opts.sessionFile, "utf8");
  const exporter = await (deps.resolveExporter ?? resolveExporter)();
  const cliExport = deps.exportViaCli ?? exportViaCli;
  let rendered = false;
  if (exporter) {
    try {
      await exporter(opts.sessionFile, { outputPath: opts.outputPath, themeName });
      rendered = true;
    } catch {
      rendered = false;
    }
  }
  if (!rendered) await cliExport(opts.sessionFile, opts.outputPath);
  const html = await readFile(opts.outputPath, "utf8");
  await writeFile(opts.outputPath, injectPatches(html, sessionIdFromJsonl(source)), "utf8");
  return { outputPath: opts.outputPath };
}
