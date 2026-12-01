/**
 * cdp-browser.ts — `/xfer view picker <url>`: launch the user's own Chrome with
 * the committed web-picker userscript injected over CDP.
 *
 * Why CDP instead of Tampermonkey: the picker needs a page side, and the two
 * install paths differ only in how the script reaches the page. Tampermonkey
 * owns the script lifecycle (install, update, per-origin grants); this module
 * injects the SAME committed artifact (`dist/web-picker.user.js`) into a page it
 * launched itself, so a user who never installed a userscript manager can still
 * pick elements. Nothing here rebuilds the userscript — the dist artifact is
 * canonical (`npm run build` owns it, artifact-freshness.test.ts checks it).
 *
 * Deliberate shape:
 *   - a DEDICATED, persistent user-data-dir (`<XFER_DIR>/cdp-profile`), so the
 *     page's login state survives across invocations (ADR-0007: the "live tab"
 *     philosophy — drive the session the user actually has, don't stand up a
 *     logged-out puppet profile);
 *   - `--remote-debugging-port=0` (ephemeral), because a fixed debugging port is
 *     a magnet for other tools; the real port is read from
 *     `<user-data-dir>/DevToolsActivePort` once Chrome writes it;
 *   - auto-link pre-authorised for the launched origin only, so the picker dials
 *     the broker without a settings visit. Write ops stay untouched: those are
 *     human-gated per origin, and a command line cannot consent to them.
 */
import { spawn as nodeSpawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { XFER_DIR } from "../core/constants.ts";
import { connectCdp, type CdpClient } from "./cdp-ws.ts";

/** How long Chrome gets to write DevToolsActivePort after spawning. */
export const CHROME_READY_TIMEOUT_MS = 10_000;
/** How long the injected script gets to report itself running. */
export const INJECTION_TIMEOUT_MS = 10_000;
/** Poll cadence for both readiness waits. */
const POLL_INTERVAL_MS = 100;
/** The committed userscript bundle — what `npm run build` emits. */
export const PICKER_DIST_PATH = path.join(import.meta.dirname, "..", "..", "dist", "web-picker.user.js");
/** localStorage namespace of the GM shim (mirrors nothing in the userscript). */
const GM_STORAGE_PREFIX = "xfer.gm.";
/** Set by the injected wrapper, read back as the injection probe. */
export const INJECTION_FLAG = "__xferPickerInjected";

export interface CdpLaunchResult {
  pid: number;
  cdpPort: number;
  wsEndpoint: string;
  profileDir: string;
  targetId: string;
  /** False when Chrome came up but the injected script never reported itself. */
  injected: boolean;
}

interface LaunchedChild {
  pid?: number;
  once(event: "error", listener: (error: Error) => void): unknown;
  once(event: "spawn", listener: () => void): unknown;
  unref?(): void;
}

export interface CdpBrowserDeps {
  /** Child-process factory seam (tests never spawn a browser). */
  spawn?: (command: string, args: string[], options: { detached: boolean; stdio: "ignore" }) => LaunchedChild;
  /** CDP client factory seam. */
  connect?: (endpoint: string) => Promise<CdpClient>;
  existsSync?: (target: string) => boolean;
  mkdirSync?: (target: string, options: { recursive: true }) => unknown;
  readFileSync?: (target: string, encoding: "utf-8") => string;
  sleep?: (ms: number) => Promise<void>;
  hostPlatform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
}

export interface LaunchWithPickerOptions extends CdpBrowserDeps {
  executablePath?: string;
  /** CDP port; 0 (the default) asks Chrome to pick a free one. */
  port?: number;
  /** Overrides the default `<xferDir>/cdp-profile`. */
  profileDir?: string;
  /** Defaults to XFER_DIR; kept injectable so tests stay off the real state dir. */
  xferDir?: string;
  /** Broker websocket URL seeded into GM `wp.brokerUrl` when the port was not 4719. */
  brokerUrl?: string;
  readyTimeoutMs?: number;
  injectionTimeoutMs?: number;
  /** Inject a specific userscript source instead of reading the dist artifact. */
  pickerSource?: string;
}

const sleepDefault = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Chrome/Chromium locations probed for this platform, env override first. */
export function chromeCandidates(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const candidates: string[] = [];
  if (env.XFER_CHROME) candidates.push(env.XFER_CHROME);
  if (platform === "darwin") {
    candidates.push(
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
      "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
    );
  } else if (platform === "win32") {
    const roots = [
      env.PROGRAMFILES,
      env["PROGRAMFILES(X86)"],
      env.LOCALAPPDATA,
    ].filter((root): root is string => typeof root === "string" && root !== "");
    for (const root of roots) {
      candidates.push(
        path.join(root, "Google", "Chrome", "Application", "chrome.exe"),
        path.join(root, "Chromium", "Application", "chrome.exe"),
      );
    }
  } else {
    candidates.push("google-chrome-stable", "google-chrome", "chromium", "chromium-browser");
  }
  return candidates;
}

/** Look `name` up on PATH; absolute candidates are checked directly. */
function isRunnable(
  candidate: string,
  pathEnv: string,
  platform: NodeJS.Platform,
  exists: (target: string) => boolean,
): boolean {
  if (path.isAbsolute(candidate)) return exists(candidate);
  const names = platform === "win32" && !candidate.endsWith(".exe") ? [candidate, `${candidate}.exe`] : [candidate];
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    for (const name of names) if (exists(path.join(dir, name))) return true;
  }
  return false;
}

/** Resolve the Chrome binary to launch, or throw with everything that was probed. */
export function resolveChromeBinary(options: {
  executablePath?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  existsSync?: (target: string) => boolean;
} = {}): string {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const exists = options.existsSync ?? ((target: string) => fs.existsSync(target));
  if (options.executablePath) {
    // An explicit path is a user decision — trust it and let spawn() report a
    // bad path, rather than second-guessing with a different binary.
    return options.executablePath;
  }
  const candidates = chromeCandidates(platform, env);
  const pathEnv = env.PATH ?? env.Path ?? "";
  for (const candidate of candidates) {
    if (isRunnable(candidate, pathEnv, platform, exists)) return candidate;
  }
  const probed = candidates.length > 0 ? candidates.map((c) => `  ${c}`).join("\n") : "  (nothing on this platform)";
  throw new Error(
    `No Chrome/Chromium binary found for /xfer view picker — probed:\n${probed}\n` +
      "Install Google Chrome, or point XFER_CHROME at your browser binary.",
  );
}

/** Parse `<user-data-dir>/DevToolsActivePort` (first line port, second line WS path). */
export function parseDevToolsActivePort(
  contents: string,
  host = "127.0.0.1",
): { port: number; wsPath: string; wsEndpoint: string } {
  const lines = contents.split("\n").map((line) => line.trim()).filter((line) => line !== "");
  const port = Number.parseInt(lines[0] ?? "", 10);
  const wsPath = lines[1] ?? "";
  if (!Number.isInteger(port) || port <= 0 || !wsPath.startsWith("/")) {
    throw new Error(`Unreadable DevToolsActivePort contents: ${JSON.stringify(contents)}`);
  }
  return { port, wsPath, wsEndpoint: `ws://${host}:${port}${wsPath}` };
}

/** Drop the `// ==UserScript==` header block so only the script body is injected. */
export function stripUserScriptHeader(source: string): string {
  if (!source.startsWith("// ==UserScript==")) return source;
  const endMarker = "// ==/UserScript==";
  const end = source.indexOf(endMarker);
  if (end < 0) throw new Error("userscript header opened but never closed (missing // ==/UserScript==)");
  const afterMarker = end + endMarker.length;
  const newline = source.indexOf("\n", afterMarker);
  return newline < 0 ? "" : source.slice(newline + 1);
}

/**
 * GM shim prepended to the injected userscript. Tampermonkey normally supplies
 * these globals; over CDP there is no manager, so the shim stands in with
 * localStorage (`xfer.gm.*`, JSON-encoded so booleans and arrays round-trip) and
 * records menu commands in an array instead of building a browser menu.
 */
export function buildGmShim(seed: { origin: string; brokerUrl?: string }): string {
  const seedLines = [
    `  write("wp.autoLink." + ${JSON.stringify(seed.origin)}, true);`,
    seed.brokerUrl ? `  write("wp.brokerUrl", ${JSON.stringify(seed.brokerUrl)});` : "",
  ].filter(Boolean);
  return [
    "(function () {",
    '  "use strict";',
    `  var PREFIX = ${JSON.stringify(GM_STORAGE_PREFIX)};`,
    "  function read(key) {",
    "    try {",
    "      var raw = localStorage.getItem(PREFIX + key);",
    "      return raw === null ? undefined : JSON.parse(raw);",
    "    } catch (e) { return undefined; }",
    "  }",
    "  function write(key, value) {",
    "    try { localStorage.setItem(PREFIX + key, JSON.stringify(value)); } catch (e) {}",
    "  }",
    "  globalThis.GM_getValue = function (key, fallback) {",
    "    var value = read(key);",
    "    return value === undefined ? fallback : value;",
    "  };",
    "  globalThis.GM_setValue = function (key, value) { write(key, value); };",
    "  globalThis.GM_deleteValue = function (key) {",
    "    try { localStorage.removeItem(PREFIX + key); } catch (e) {}",
    "  };",
    "  globalThis.GM_listValues = function () {",
    "    var keys = [];",
    "    try {",
    "      for (var i = 0; i < localStorage.length; i++) {",
    "        var key = localStorage.key(i);",
    "        if (key && key.indexOf(PREFIX) === 0) keys.push(key.slice(PREFIX.length));",
    "      }",
    "    } catch (e) {}",
    "    return keys;",
    "  };",
    "  globalThis.GM_addStyle = function (css) {",
    '    var el = document.createElement("style");',
    "    el.textContent = String(css);",
    "    var append = function () {",
    "      var root = document.head || document.documentElement;",
    "      if (root) root.appendChild(el);",
    '      else document.addEventListener("DOMContentLoaded", append, { once: true });',
    "    };",
    "    append();",
    "    return el;",
    "  };",
    "  globalThis.GM_setClipboard = function (text) {",
    "    var value = String(text);",
    "    try {",
    "      if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(value);",
    "    } catch (e) {}",
    "    try {",
    '      var area = document.createElement("textarea");',
    "      area.value = value;",
    '      area.setAttribute("readonly", "");',
    '      area.style.position = "fixed";',
    '      area.style.opacity = "0";',
    "      document.body.appendChild(area);",
    "      area.select();",
    '      document.execCommand("copy");',
    "      document.body.removeChild(area);",
    "      return Promise.resolve();",
    "    } catch (e) { return Promise.reject(e); }",
    "  };",
    "  var menuCommands = [];",
    "  globalThis.GM_registerMenuCommand = function (label, handler) {",
    "    menuCommands.push({ label: String(label), handler: handler });",
    "    return String(menuCommands.length - 1);",
    "  };",
    "  globalThis.GM_unregisterMenuCommand = function (id) {",
    "    var index = Number(id);",
    "    if (index >= 0 && index < menuCommands.length) menuCommands[index] = null;",
    "  };",
    "  globalThis.__XFER_CDP_MENU__ = menuCommands;",
    "  globalThis.unsafeWindow = window;",
    "  // Seeded for the launched origin only; write ops (`wp.writeOps.*`) stay user-gated.",
    ...seedLines,
    "})();",
  ].join("\n");
}

/** Shim + userscript body + the probe flag the injection wait looks for. */
export function buildInjectionSource(
  pickerSource: string,
  seed: { origin: string; brokerUrl?: string },
): string {
  return [
    "// xfer CDP injection: GM shim → committed userscript → probe flag",
    buildGmShim(seed),
    stripUserScriptHeader(pickerSource),
    `window.${INJECTION_FLAG} = true;`,
  ].join("\n");
}

/** Read the committed userscript bundle; fail loudly when the build is missing. */
export function readPickerSource(deps: CdpBrowserDeps = {}): string {
  const readFile = deps.readFileSync ?? ((target: string, encoding: "utf-8") => fs.readFileSync(target, encoding));
  const exists = deps.existsSync ?? ((target: string) => fs.existsSync(target));
  if (!exists(PICKER_DIST_PATH)) {
    throw new Error(
      `Web-picker bundle missing at ${PICKER_DIST_PATH} — run \`npm run build\` in the pi-xfer checkout.`,
    );
  }
  const source = readFile(PICKER_DIST_PATH, "utf-8");
  if (source.trim() === "") throw new Error(`Web-picker bundle is empty: ${PICKER_DIST_PATH}`);
  return source;
}

/** Wait for Chrome to publish its debugging port. */
async function awaitDevToolsActivePort(
  profileDir: string,
  attempts: number,
  deps: Required<Pick<CdpBrowserDeps, "existsSync" | "readFileSync" | "sleep">>,
): Promise<{ port: number; wsPath: string; wsEndpoint: string }> {
  const portFile = path.join(profileDir, "DevToolsActivePort");
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (deps.existsSync(portFile)) {
      try {
        return parseDevToolsActivePort(deps.readFileSync(portFile, "utf-8"));
      } catch {
        // Chrome writes the file before the port line is complete — retry.
      }
    }
    await deps.sleep(POLL_INTERVAL_MS);
  }
  throw new Error(
    `Chrome did not publish a debugging port within ${attempts * POLL_INTERVAL_MS}ms ` +
      `(expected ${portFile}). Is another Chrome already using this profile?`,
  );
}

/** First `page` target Chrome opened for itself, so the picker reuses that tab. */
async function firstPageTarget(client: CdpClient): Promise<string | undefined> {
  const reply = (await client.request("Target.getTargets")) as {
    targetInfos?: Array<{ targetId: string; type: string }>;
  };
  return reply?.targetInfos?.find((info) => info.type === "page")?.targetId;
}

/**
 * Attach to a page target, install the picker for every document it loads, then
 * navigate to `url` and wait for the injected wrapper to report itself.
 */
export async function injectPicker(
  client: CdpClient,
  url: string,
  source: string,
  options: { timeoutMs?: number; sleep?: (ms: number) => Promise<void>; attempts?: number } = {},
): Promise<{ targetId: string; injected: boolean }> {
  const sleep = options.sleep ?? sleepDefault;
  const targetId =
    (await firstPageTarget(client)) ??
    (((await client.request("Target.createTarget", { url: "about:blank" })) as { targetId: string }).targetId);
  const attached = (await client.request("Target.attachToTarget", { targetId, flatten: true })) as {
    sessionId: string;
  };
  const sessionId = attached.sessionId;
  if (!sessionId) throw new Error("CDP attachToTarget returned no sessionId (flatten: true expected)");
  await client.request("Page.addScriptToEvaluateOnNewDocument", { source }, sessionId);
  await client.request("Page.navigate", { url }, sessionId);

  const attempts = options.attempts ?? Math.max(1, Math.ceil((options.timeoutMs ?? INJECTION_TIMEOUT_MS) / POLL_INTERVAL_MS));
  for (let attempt = 0; attempt < attempts; attempt++) {
    await sleep(POLL_INTERVAL_MS);
    try {
      const probe = (await client.request(
        "Runtime.evaluate",
        { expression: `window.${INJECTION_FLAG} === true`, returnByValue: true },
        sessionId,
      )) as { result?: { value?: unknown } };
      if (probe?.result?.value === true) return { targetId, injected: true };
    } catch {
      // The execution context is destroyed by the navigation in flight — retry.
    }
  }
  return { targetId, injected: false };
}

/**
 * Launch Chrome with the picker injected into `url`. Resolves once the injected
 * script reports itself (or the injection timeout expires — the browser stays
 * open either way, `injected` says which happened).
 */
export async function launchWithPicker(
  url: string,
  options: LaunchWithPickerOptions = {},
): Promise<CdpLaunchResult> {
  const parsed = new URL(url);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`/xfer view picker takes an http(s) URL, got ${parsed.protocol}`);
  }
  const existsSync = options.existsSync ?? ((target: string) => fs.existsSync(target));
  const readFileSync =
    options.readFileSync ?? ((target: string, encoding: "utf-8") => fs.readFileSync(target, encoding));
  const sleep = options.sleep ?? sleepDefault;
  const spawn = options.spawn ?? (nodeSpawn as unknown as NonNullable<CdpBrowserDeps["spawn"]>);
  const connect = options.connect ?? ((endpoint: string) => connectCdp(endpoint));
  const mkdir = options.mkdirSync ?? ((target: string, opts: { recursive: true }) => fs.mkdirSync(target, opts));

  const executablePath = resolveChromeBinary({
    executablePath: options.executablePath,
    platform: options.hostPlatform,
    env: options.env,
    existsSync,
  });

  const profileDir = options.profileDir ?? path.join(options.xferDir ?? XFER_DIR, "cdp-profile");
  mkdir(profileDir, { recursive: true });
  // A stale port file from the previous run would send us to a closed port.
  const portFile = path.join(profileDir, "DevToolsActivePort");
  try {
    fs.rmSync(portFile, { force: true });
  } catch {
    // Not being able to clear it just means the wait may read a stale line.
  }

  const cdpPort = options.port ?? 0;
  const source = buildInjectionSource(options.pickerSource ?? readPickerSource(options), {
    origin: parsed.origin,
    brokerUrl: options.brokerUrl,
  });

  const child = spawn(
    executablePath,
    [
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${profileDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "about:blank",
    ],
    { detached: true, stdio: "ignore" },
  );
  child.unref?.();
  const pid = child.pid;
  if (typeof pid !== "number") throw new Error(`Chrome failed to start (${executablePath}) reported no pid`);

  const attempts = Math.max(
    1,
    Math.ceil((options.readyTimeoutMs ?? CHROME_READY_TIMEOUT_MS) / POLL_INTERVAL_MS),
  );
  const endpoint = await awaitDevToolsActivePort(profileDir, attempts, { existsSync, readFileSync, sleep });

  const client = await connect(endpoint.wsEndpoint);
  try {
    const { targetId, injected } = await injectPicker(client, parsed.href, source, {
      timeoutMs: options.injectionTimeoutMs,
      sleep,
    });
    return {
      pid,
      cdpPort: endpoint.port,
      wsEndpoint: endpoint.wsEndpoint,
      profileDir,
      targetId,
      injected,
    };
  } finally {
    client.close();
  }
}
