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
 * the picker overlay (see `overlay.ts`) whose picks carry `{sessionId, msgId,
 * excerpt}` coordinates and reach the broker over its WebSocket.
 */
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import { readFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { overlayScript } from "./overlay.ts";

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


const THEME_TWEAK = `<style>
:root { --toolPendingBg: #f8f4ec; --toolSuccessBg: #eef5ef; --toolErrorBg: #faf0ef; }
</style>`;

function mermaidRuntime(): string {
  for (const base of [import.meta.url, pathToFileURL(path.join(process.cwd(), "dist", "x"))]) {
    const candidate = new URL("./vendor/mermaid.min.js", base);
    try {
      return readFileSync(fileURLToPath(candidate), "utf8");
    } catch {
      continue;
    }
  }
  return readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "session-viewer", "vendor", "mermaid.min.js"), "utf8");
}

const MERMAID_PATCH = (runtime: string) => `<script>${runtime}</script>
<script>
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

export function injectPatches(html: string, sessionId: string, brokerPort?: number): string {
  const picker = overlayScript({ sessionId, brokerPort });
  const withPicker = injectAt(html, "</body>", picker, false);
  const headBlock = hasMermaidFence(html)
    ? `${THEME_TWEAK}\n${MERMAID_PATCH(mermaidRuntime())}`
    : THEME_TWEAK;
  return injectAt(withPicker, "</head>", headBlock, true);
}

/** pi renders markdown client-side, so the fence appears as base64 session
 *  data at generate time — decode it and look there, plus the raw html for
 *  documents that already carry rendered fences. */
function hasMermaidFence(html: string): boolean {
  if (/<code[^>]*class="[^"]*mermaid/.test(html)) return true;
  const match = /<script id="session-data"[^>]*>([^<]+)<\/script>/.exec(html);
  if (!match) return false;
  try {
    return Buffer.from(match[1], "base64").toString("utf8").includes("```mermaid");
  } catch {
    return false;
  }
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
