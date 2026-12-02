import * as fs from "node:fs";
import * as path from "node:path";
import { connectCdp, type CdpClient } from "./cdp-ws.ts";

export const INJECTION_TIMEOUT_MS = 10_000;

const POLL_INTERVAL_MS = 100;

export const PICKER_DIST_PATH = path.join(import.meta.dirname, "..", "..", "dist", "web-picker.user.js");

const GM_STORAGE_PREFIX = "xfer.gm.";

export const INJECTION_FLAG = "__xferPickerInjected";

export interface FetchLike {
  (url: string, init?: { method?: string }): Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;
}

export interface CdpTargetInfo {
  id?: string;
  type?: string;
  url?: string;
  webSocketDebuggerUrl?: string;
}

export interface InjectDeps {
  fetch?: FetchLike;
  connect?: (endpoint: string) => Promise<CdpClient>;
  existsSync?: (target: string) => boolean;
  readFileSync?: (target: string, encoding: "utf-8") => string;
  sleep?: (ms: number) => Promise<void>;
}

export interface ConnectAndInjectOptions extends InjectDeps {
  
  cdpHttpEndpoint: string;
  url: string;
  
  brokerUrl?: string;
  injectionTimeoutMs?: number;
  
  pickerSource?: string;
}

export interface ConnectAndInjectResult {
  
  injected: boolean;
  targetId: string;
  
  wsEndpoint: string;
  cdpHttpEndpoint: string;
}

const sleepDefault = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export function stripUserScriptHeader(source: string): string {
  if (!source.startsWith("// ==UserScript==")) return source;
  const endMarker = "// ==/UserScript==";
  const end = source.indexOf(endMarker);
  if (end < 0) throw new Error("userscript header opened but never closed (missing // ==/UserScript==)");
  const afterMarker = end + endMarker.length;
  const newline = source.indexOf("\n", afterMarker);
  return newline < 0 ? "" : source.slice(newline + 1);
}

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
    "  // Seeded for the target origin only; write ops (`wp.writeOps.*`) stay user-gated.",
    ...seedLines,
    "})();",
  ].join("\n");
}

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

export function readPickerSource(deps: InjectDeps = {}): string {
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

export function normalizeCdpEndpoint(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`CDP endpoint is not a URL: ${raw} (expected something like http://127.0.0.1:9222)`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`CDP endpoint must be http(s), got ${parsed.protocol} (${raw})`);
  }
  const pathname = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.origin}${pathname}`;
}

async function fetchJson(
  fetchImpl: FetchLike,
  url: string,
  init?: { method?: string },
): Promise<unknown> {
  let response: Awaited<ReturnType<FetchLike>>;
  try {
    response = await fetchImpl(url, init);
  } catch (error) {
    throw new Error(
      `No CDP endpoint answered at ${url} — ${error instanceof Error ? error.message : String(error)}\n` +
        "   The chrome-devtools MCP server owns the browser; make sure it is running.",
    );
  }
  if (!response.ok) throw new Error(`CDP ${url} answered HTTP ${response.status}`);
  return response.json();
}

export async function validateCdpEndpoint(endpoint: string, deps: InjectDeps = {}): Promise<string> {
  const fetchImpl = deps.fetch ?? (fetch as FetchLike);
  const version = (await fetchJson(fetchImpl, `${endpoint}/json/version`)) as {
    webSocketDebuggerUrl?: unknown;
    Browser?: unknown;
  };
  if (typeof version?.webSocketDebuggerUrl !== "string") {
    throw new Error(
      `${endpoint}/json/version did not look like Chrome DevTools ` +
        `(no webSocketDebuggerUrl) — the chrome-devtools MCP server must be running with a browser attached.`,
    );
  }
  return endpoint;
}

export async function findOrCreateTab(
  endpoint: string,
  url: string,
  deps: InjectDeps = {},
): Promise<CdpTargetInfo & { webSocketDebuggerUrl: string }> {
  const fetchImpl = deps.fetch ?? (fetch as FetchLike);
  const listed = (await fetchJson(fetchImpl, `${endpoint}/json/list`)) as unknown;
  if (!Array.isArray(listed)) throw new Error(`${endpoint}/json/list did not return a JSON array`);
  const existing = (listed as CdpTargetInfo[]).find(
    (target) => target?.type === "page" && target?.url === url && typeof target?.webSocketDebuggerUrl === "string",
  );
  if (existing) return existing as CdpTargetInfo & { webSocketDebuggerUrl: string };

  // Chrome ≥ 111 wants PUT here; older builds and some wrappers only take POST.
  const newUrl = `${endpoint}/json/new?${encodeURIComponent(url)}`;
  let created: unknown;
  try {
    created = await fetchJson(fetchImpl, newUrl, { method: "POST" });
  } catch {
    created = await fetchJson(fetchImpl, newUrl, { method: "PUT" });
  }
  const target = created as CdpTargetInfo | undefined;
  if (typeof target?.webSocketDebuggerUrl !== "string") {
    throw new Error(`${endpoint}/json/new returned no webSocketDebuggerUrl for ${url}`);
  }
  return target as CdpTargetInfo & { webSocketDebuggerUrl: string };
}

async function awaitInjectionFlag(
  client: CdpClient,
  options: { attempts?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<boolean> {
  const sleep = options.sleep ?? sleepDefault;
  const attempts = options.attempts ?? Math.max(1, Math.ceil(INJECTION_TIMEOUT_MS / POLL_INTERVAL_MS));
  for (let attempt = 0; attempt < attempts; attempt++) {
    await sleep(POLL_INTERVAL_MS);
    try {
      const probe = (await client.request("Runtime.evaluate", {
        expression: `window.${INJECTION_FLAG} === true`,
        returnByValue: true,
      })) as { result?: { value?: unknown } };
      if (probe?.result?.value === true) return true;
    } catch {
      // The execution context is destroyed by the navigation in flight — retry.
    }
  }
  return false;
}

export async function connectAndInject(options: ConnectAndInjectOptions): Promise<ConnectAndInjectResult> {
  const parsed = new URL(options.url);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`/xfer view picker takes an http(s) URL, got ${parsed.protocol}`);
  }
  const endpoint = normalizeCdpEndpoint(options.cdpHttpEndpoint);
  await validateCdpEndpoint(endpoint, options);

  const source = buildInjectionSource(options.pickerSource ?? readPickerSource(options), {
    origin: parsed.origin,
    brokerUrl: options.brokerUrl,
  });

  const tab = await findOrCreateTab(endpoint, parsed.href, options);
  const connect = options.connect ?? ((target: string) => connectCdp(target));
  const client = await connect(tab.webSocketDebuggerUrl);
  try {
    await client.request("Page.enable");
    await client.request("Page.addScriptToEvaluateOnNewDocument", { source });
    await client.request("Page.navigate", { url: parsed.href });
    const attempts =
      options.injectionTimeoutMs === undefined
        ? undefined
        : Math.max(1, Math.ceil(options.injectionTimeoutMs / POLL_INTERVAL_MS));
    const injected = await awaitInjectionFlag(client, { attempts, sleep: options.sleep });
    return {
      injected,
      targetId: tab.id ?? "",
      wsEndpoint: tab.webSocketDebuggerUrl,
      cdpHttpEndpoint: endpoint,
    };
  } finally {
    client.close();
  }
}
