/**
 * cdp-browser.test.ts — the injection pipeline against an ALREADY-RUNNING
 * browser. A loopback HTTP server answers the CDP JSON endpoints and the repo's
 * own WS server half answers the tab session; nothing is launched, no real
 * browser is touched, and no test leaves 127.0.0.1.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { once } from "node:events";
import * as http from "node:http";
import type { AddressInfo, Socket } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { after, afterEach, before, describe, it } from "node:test";
import { attachWsServer } from "../broker/ws-server.ts";
import {
  buildGmShim,
  buildInjectionSource,
  connectAndInject,
  findOrCreateTab,
  INJECTION_FLAG,
  normalizeCdpEndpoint,
  readPickerSource,
  stripUserScriptHeader,
  validateCdpEndpoint,
  type ConnectAndInjectOptions,
} from "./cdp-browser.ts";

const HEADER = [
  "// ==UserScript==",
  "// @name         Fixture Picker",
  "// @run-at       document-idle",
  "// ==/UserScript==",
  "",
  "(function () { window.__fixturePicker = true; })();",
  "",
].join("\n");

let tmpRoot: string;

before(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "xfer-cdp-browser-"));
});

after(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

interface RecordedCall {
  method: string;
  params: Record<string, unknown>;
}

interface FakeBrowserOptions {
  /** `/json/list` entries; defaults to one page already showing the test URL. */
  targets?: Array<{ id: string; type: string; url: string }>;
  /** `Runtime.evaluate` result value for the injection probe. */
  injected?: boolean;
  /** Answer /json/new with a ready target (default) or a bare object. */
  newTabShape?: "ready" | "bare";
  /** HTTP shape returned by /json/version; anything but "good" is nonsense. */
  versionShape?: "good" | "wrong";
  /** /json/new refuses POST, like Chrome ≥ 111. */
  newTabNeedsPut?: boolean;
}

interface FakeBrowser {
  endpoint: string;
  calls: RecordedCall[];
  http: Array<{ method: string; url: string }>;
  close(): Promise<void>;
}

const liveServers: FakeBrowser[] = [];
const upgraded: Socket[] = [];

afterEach(async () => {
  for (const socket of upgraded.splice(0)) socket.destroy();
  for (const browser of liveServers.splice(0)) await browser.close();
});

/** A loopback stand-in for the browser the chrome-devtools MCP server owns. */
async function startFakeBrowser(options: FakeBrowserOptions = {}): Promise<FakeBrowser> {
  const calls: RecordedCall[] = [];
  const httpCalls: Array<{ method: string; url: string }> = [];
  const wsPath = "/ws";
  let port = 0;
  const wsEndpoint = () => `ws://127.0.0.1:${port}${wsPath}`;
  const targets = () => {
    const list = options.targets ?? [{ id: "TAB-1", type: "page", url: "https://example.test/app?x=1" }];
    return list.map((target) => ({ ...target, webSocketDebuggerUrl: wsEndpoint() }));
  };

  const server = http.createServer((request, response) => {
    const url = request.url ?? "";
    httpCalls.push({ method: request.method ?? "", url });
    const send = (status: number, body: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    if (url.startsWith("/json/version")) {
      if (options.versionShape === "wrong") return send(200, { Browser: "Not Chrome" });
      return send(200, { Browser: "Chrome/Test", webSocketDebuggerUrl: wsEndpoint() });
    }
    if (url.startsWith("/json/list")) return send(200, targets());
    if (url.startsWith("/json/new")) {
      if (options.newTabNeedsPut && request.method !== "PUT") return send(405, { error: "use PUT" });
      const created = decodeURIComponent(url.slice(url.indexOf("?") + 1));
      if (options.newTabShape === "bare") return send(200, { id: "TAB-BARE", type: "page", url: created });
      return send(200, { id: "TAB-NEW", type: "page", url: created, webSocketDebuggerUrl: wsEndpoint() });
    }
    send(404, { error: "not found" });
  });

  attachWsServer(server, {
    onConnection: () => {},
    onMessage: (connection, message) => {
      const frame = message as { id?: number; method?: string; params?: Record<string, unknown> };
      if (typeof frame.id !== "number") return;
      calls.push({ method: frame.method ?? "", params: frame.params ?? {} });
      if (frame.method === "Runtime.evaluate") {
        connection.send({ id: frame.id, result: { result: { value: options.injected ?? true } } });
        return;
      }
      connection.send({ id: frame.id, result: {} });
    },
    pingIntervalMs: 60_000,
  });
  server.on("upgrade", (_request, socket) => {
    upgraded.push(socket);
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  port = (server.address() as AddressInfo).port;

  const browser: FakeBrowser = {
    endpoint: `http://127.0.0.1:${port}`,
    calls,
    http: httpCalls,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
  liveServers.push(browser);
  return browser;
}

function injectOptions(browser: FakeBrowser, overrides: Partial<ConnectAndInjectOptions> = {}): ConnectAndInjectOptions {
  return {
    cdpHttpEndpoint: browser.endpoint,
    url: "https://example.test/app?x=1",
    brokerUrl: "ws://127.0.0.1:4719",
    pickerSource: HEADER,
    sleep: async () => {},
    ...overrides,
  };
}

describe("cdp-browser: userscript header + GM shim", () => {
  it("strips the ==UserScript== block and leaves a headerless source alone", () => {
    const body = stripUserScriptHeader(HEADER);
    assert.ok(!body.includes("==UserScript=="));
    assert.ok(!body.includes("UserScript=="));
    assert.match(body, /__fixturePicker/);
    assert.equal(stripUserScriptHeader("(function(){})();\n"), "(function(){})();\n");
    assert.throws(() => stripUserScriptHeader("// ==UserScript==\n// @name x\n"), /never closed/);
  });

  it("shims the GM_* globals the picker reads, backed by xfer.gm.* keys", () => {
    const shim = buildGmShim({ origin: "https://example.test" });
    for (const global of [
      "GM_getValue",
      "GM_setValue",
      "GM_deleteValue",
      "GM_listValues",
      "GM_addStyle",
      "GM_setClipboard",
      "GM_registerMenuCommand",
      "GM_unregisterMenuCommand",
      "unsafeWindow",
    ]) {
      assert.match(shim, new RegExp(`globalThis\\.${global} =`), `${global} must be shimmed`);
    }
    assert.match(shim, /"xfer\.gm\."/);
    assert.match(shim, /localStorage\.getItem\(PREFIX \+ key\)/);
    assert.match(shim, /localStorage\.setItem\(PREFIX \+ key/);
  });

  it("pre-authorises auto-link for the target origin only", () => {
    const shim = buildGmShim({ origin: "https://example.test", brokerUrl: "ws://127.0.0.1:4719" });
    assert.match(shim, /write\("wp\.autoLink\." \+ "https:\/\/example\.test", true\)/);
    assert.match(shim, /write\("wp\.brokerUrl", "ws:\/\/127\.0\.0\.1:4719"\)/);
    assert.doesNotMatch(shim, /write\("wp\.writeOps/, "write ops must stay user-gated");
    assert.ok(!shim.includes("wp.enabledOrigins"), "injection whitelist stays untouched");
  });

  it("omits the broker URL seed when the caller has none", () => {
    assert.ok(!buildGmShim({ origin: "http://localhost:3000" }).includes("wp.brokerUrl"));
  });

  it("composes shim → userscript body → probe flag", () => {
    const injected = buildInjectionSource(HEADER, { origin: "https://example.test" });
    assert.ok(injected.includes(buildGmShim({ origin: "https://example.test" })));
    assert.match(injected, /__fixturePicker/);
    assert.match(injected, new RegExp(`window\\.${INJECTION_FLAG} = true;$`));
    assert.ok(!injected.includes("==/UserScript=="));
  });
});

describe("cdp-browser: the committed userscript artifact", () => {
  it("reads dist/web-picker.user.js and injects it header-stripped", () => {
    const source = readPickerSource();
    assert.match(source, /==UserScript==/);
    const injected = buildInjectionSource(source, { origin: "https://example.test" });
    assert.ok(!injected.includes("==/UserScript=="));
    assert.match(injected, /__PI_WP_API__/);
    assert.match(injected, /pi\.wp\.picks/);
  });

  it("fails with a build hint when the artifact is missing", () => {
    assert.throws(
      () => readPickerSource({ existsSync: () => false }),
      /Web-picker bundle missing.*npm run build/,
    );
  });
});

describe("cdp-browser: endpoint handling", () => {
  it("normalises an http endpoint and refuses anything else", () => {
    assert.equal(normalizeCdpEndpoint("http://127.0.0.1:9222/"), "http://127.0.0.1:9222");
    assert.equal(normalizeCdpEndpoint("http://127.0.0.1:9222"), "http://127.0.0.1:9222");
    assert.throws(() => normalizeCdpEndpoint("ws://127.0.0.1:9222"), /must be http\(s\)/);
    assert.throws(() => normalizeCdpEndpoint("not a url"), /not a URL/);
  });

  it("validates /json/version and reports what it found", async () => {
    const good = await startFakeBrowser();
    assert.equal(await validateCdpEndpoint(good.endpoint), good.endpoint);

    const wrong = await startFakeBrowser({ versionShape: "wrong" });
    await assert.rejects(validateCdpEndpoint(wrong.endpoint), /did not look like Chrome DevTools/);
  });

  it("finds the matching tab instead of opening one", async () => {
    const browser = await startFakeBrowser();
    const tab = await findOrCreateTab(browser.endpoint, "https://example.test/app?x=1");
    assert.equal(tab.id, "TAB-1");
    assert.ok(!browser.http.some((call) => call.url.startsWith("/json/new")));
  });

  it("opens a tab through /json/new when none matches", async () => {
    const browser = await startFakeBrowser({ targets: [] });
    const tab = await findOrCreateTab(browser.endpoint, "https://example.test/other");
    assert.equal(tab.id, "TAB-NEW");
    assert.ok(browser.http.some((call) => call.url.includes(encodeURIComponent("https://example.test/other"))));
  });

  it("falls back to PUT when /json/new refuses POST", async () => {
    const browser = await startFakeBrowser({ targets: [], newTabNeedsPut: true });
    const tab = await findOrCreateTab(browser.endpoint, "https://example.test/put");
    assert.equal(tab.id, "TAB-NEW");
    assert.deepEqual(
      browser.http.filter((call) => call.url.startsWith("/json/new")).map((call) => call.method),
      ["POST", "PUT"],
    );
  });

  it("rejects a /json/new reply with no websocket url", async () => {
    const browser = await startFakeBrowser({ targets: [], newTabShape: "bare" });
    await assert.rejects(
      findOrCreateTab(browser.endpoint, "https://example.test/bare"),
      /no webSocketDebuggerUrl/,
    );
  });
});

describe("cdp-browser: connectAndInject", () => {
  it("injects into the existing tab and reports the tab, not a process", async () => {
    const browser = await startFakeBrowser();
    const result = await connectAndInject(injectOptions(browser));

    assert.equal(result.injected, true);
    assert.equal(result.targetId, "TAB-1");
    assert.equal(result.cdpHttpEndpoint, browser.endpoint);
    assert.equal(result.wsEndpoint, `ws://127.0.0.1:${new URL(browser.endpoint).port}/ws`);
    assert.ok(!("pid" in result), "the command must not pretend to own a browser process");

    const methods = browser.calls.map((call) => call.method);
    assert.deepEqual(methods.slice(0, 3), [
      "Page.enable",
      "Page.addScriptToEvaluateOnNewDocument",
      "Page.navigate",
    ]);
    assert.ok(methods.includes("Runtime.evaluate"));

    const injectCall = browser.calls.find((call) => call.method === "Page.addScriptToEvaluateOnNewDocument")!;
    const source = String(injectCall.params.source);
    assert.match(source, new RegExp(`window\\.${INJECTION_FLAG} = true;`));
    assert.match(source, /wp\.autoLink\./);
    assert.match(source, /write\("wp\.brokerUrl", "ws:\/\/127\.0\.0\.1:4719"\)/);
    assert.match(source, /__fixturePicker/);
    assert.ok(!source.includes("==/UserScript=="), "the userscript header must be stripped");

    const navigate = browser.calls.find((call) => call.method === "Page.navigate")!;
    assert.equal(navigate.params.url, "https://example.test/app?x=1");
  });

  it("opens a tab when the browser shows none for that url", async () => {
    const browser = await startFakeBrowser({ targets: [] });
    const result = await connectAndInject(injectOptions(browser, { url: "http://localhost:3000/" }));
    assert.equal(result.targetId, "TAB-NEW");
    assert.equal(result.injected, true);
    const navigate = browser.calls.find((call) => call.method === "Page.navigate")!;
    assert.equal(navigate.params.url, "http://localhost:3000/");
  });

  it("reports injected: false when the probe never sees the flag", async () => {
    const browser = await startFakeBrowser({ injected: false });
    const result = await connectAndInject(injectOptions(browser, { injectionTimeoutMs: 200 }));
    assert.equal(result.injected, false);
    assert.ok(browser.calls.some((call) => call.method === "Runtime.evaluate"));
  });

  it("refuses a non-http(s) URL before touching the browser", async () => {
    const browser = await startFakeBrowser();
    await assert.rejects(
      connectAndInject(injectOptions(browser, { url: "file:///etc/passwd" })),
      /takes an http\(s\) URL/,
    );
    assert.deepEqual(browser.http, []);
    assert.deepEqual(browser.calls, []);
  });

  it("refuses an endpoint that is not a CDP browser", async () => {
    const browser = await startFakeBrowser({ versionShape: "wrong" });
    await assert.rejects(connectAndInject(injectOptions(browser)), /did not look like Chrome DevTools/);
    assert.deepEqual(browser.calls, []);
  });

  it("reports an unreachable endpoint with the MCP owner named", async () => {
    const browser = await startFakeBrowser();
    const deadEndpoint = browser.endpoint;
    await browser.close();
    await assert.rejects(
      connectAndInject(injectOptions(browser, { cdpHttpEndpoint: deadEndpoint })),
      /No CDP endpoint answered.*MCP server owns the browser/s,
    );
  });
});
