/**
 * cdp-browser.test.ts — binary discovery, DevToolsActivePort parsing, shim
 * generation and the launch pipeline, all with injected seams. No Chrome is
 * spawned, no socket is opened, and nothing here touches `~/.pi/xfer`: every
 * path is a mkdtemp profile under the OS tmpdir.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";
import {
  buildGmShim,
  buildInjectionSource,
  chromeCandidates,
  injectPicker,
  launchWithPicker,
  readPickerSource,
  resolveChromeBinary,
  stripUserScriptHeader,
  parseDevToolsActivePort,
  type CdpLaunchResult,
  type LaunchWithPickerOptions,
} from "./cdp-browser.ts";
import type { CdpClient } from "./cdp-ws.ts";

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
  sessionId?: string;
}

/** A CDP client that answers like a fresh Chrome with one blank page target. */
function fakeClient(options: { injected?: boolean; pageTargets?: boolean } = {}): CdpClient & {
  calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  return {
    calls,
    async request(method, params = {}, sessionId) {
      calls.push({ method, params, sessionId });
      if (method === "Target.getTargets") {
        return {
          targetInfos:
            options.pageTargets === false ? [] : [{ targetId: "TARGET-1", type: "page" }],
        };
      }
      if (method === "Target.createTarget") return { targetId: "TARGET-2" };
      if (method === "Target.attachToTarget") return { sessionId: "SESSION-1" };
      if (method === "Runtime.evaluate") return { result: { value: options.injected ?? true } };
      return {};
    },
    close() {
      calls.push({ method: "close", params: {} });
    },
  };
}

/** A spawn that behaves like Chrome: it publishes DevToolsActivePort immediately. */
function fakeSpawn(port = 55_555): {
  spawn: NonNullable<LaunchWithPickerOptions["spawn"]>;
  calls: Array<{ command: string; args: string[]; options: { detached: boolean; stdio: "ignore" } }>;
} {
  const calls: Array<{ command: string; args: string[]; options: { detached: boolean; stdio: "ignore" } }> = [];
  return {
    calls,
    spawn: (command, args, spawnOptions) => {
      calls.push({ command, args, options: spawnOptions });
      const profileArg = args.find((arg) => arg.startsWith("--user-data-dir="));
      assert.ok(profileArg, "launch must pass a dedicated --user-data-dir");
      const dir = profileArg.slice("--user-data-dir=".length);
      fs.writeFileSync(path.join(dir, "DevToolsActivePort"), `${port}\n/devtools/browser/BROWSER-1\n`);
      return { pid: 4_242, once: () => {}, unref: () => {} };
    },
  };
}

function launchOptions(overrides: LaunchWithPickerOptions = {}): LaunchWithPickerOptions {
  return {
    executablePath: "/usr/bin/fake-chrome",
    spawn: fakeSpawn().spawn,
    profileDir: fs.mkdtempSync(path.join(tmpRoot, "profile-")),
    pickerSource: HEADER,
    sleep: async () => {},
    connect: async () => fakeClient(),
    ...overrides,
  };
}

describe("cdp-browser: chrome binary discovery", () => {
  it("probes XFER_CHROME first, then the platform defaults", () => {
    assert.deepEqual(chromeCandidates("linux", { XFER_CHROME: "/opt/chrome" }), [
      "/opt/chrome",
      "google-chrome-stable",
      "google-chrome",
      "chromium",
      "chromium-browser",
    ]);
    assert.ok(chromeCandidates("darwin", {}).includes("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"));
    assert.ok(
      chromeCandidates("win32", { LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local" }).some((c) =>
        c.startsWith("C:\\Users\\a\\AppData\\Local"),
      ),
    );
  });

  it("trusts an explicit executablePath without probing", () => {
    const resolved = resolveChromeBinary({
      executablePath: "/custom/chrome",
      existsSync: () => {
        throw new Error("probing should not happen for an explicit path");
      },
    });
    assert.equal(resolved, "/custom/chrome");
  });

  it("finds a name on PATH", () => {
    const resolved = resolveChromeBinary({
      platform: "linux",
      env: { PATH: ["/usr/local/bin", "/usr/bin"].join(path.delimiter) },
      existsSync: (target) => target === path.join("/usr/bin", "chromium"),
    });
    assert.equal(resolved, "chromium");
  });

  it("fails with every probed location and the env override in the message", () => {
    assert.throws(
      () => resolveChromeBinary({ platform: "linux", env: { PATH: "/nowhere" }, existsSync: () => false }),
      (error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        assert.match(message, /No Chrome\/Chromium binary found/);
        for (const name of ["google-chrome-stable", "google-chrome", "chromium", "chromium-browser"]) {
          assert.match(message, new RegExp(name));
        }
        assert.match(message, /XFER_CHROME/);
        return true;
      },
    );
  });
});

describe("cdp-browser: DevToolsActivePort", () => {
  it("reads the port from line 1 and the browser path from line 2", () => {
    const parsed = parseDevToolsActivePort("51234\n/devtools/browser/abc-123\n");
    assert.equal(parsed.port, 51_234);
    assert.equal(parsed.wsPath, "/devtools/browser/abc-123");
    assert.equal(parsed.wsEndpoint, "ws://127.0.0.1:51234/devtools/browser/abc-123");
  });

  it("rejects a half-written or non-numeric file", () => {
    assert.throws(() => parseDevToolsActivePort(""), /Unreadable DevToolsActivePort/);
    assert.throws(() => parseDevToolsActivePort("not-a-port\n/devtools/browser/x\n"), /Unreadable/);
    assert.throws(() => parseDevToolsActivePort("9222\n"), /Unreadable/);
  });
});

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

  it("pre-authorises auto-link for the launched origin only", () => {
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
    assert.match(injected, /window\.__xferPickerInjected = true;$/);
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

describe("cdp-browser: launchWithPicker", () => {
  it("launches with a dedicated profile, ephemeral port and the injection flags", async () => {
    const spawner = fakeSpawn();
    const client = fakeClient();
    const result = await launchWithPicker(
      "https://example.test/app?x=1",
      launchOptions({ spawn: spawner.spawn, connect: async () => client }),
    );

    assert.equal(result.pid, 4_242);
    assert.equal(result.cdpPort, 55_555);
    assert.equal(result.wsEndpoint, "ws://127.0.0.1:55555/devtools/browser/BROWSER-1");
    assert.equal(result.injected, true);
    assert.equal(result.targetId, "TARGET-1");

    const [{ command, args, options }] = spawner.calls;
    assert.equal(command, "/usr/bin/fake-chrome");
    assert.ok(args.includes("--remote-debugging-port=0"));
    assert.ok(args.some((arg) => arg.startsWith("--user-data-dir=")));
    assert.ok(args.includes("--no-first-run"));
    assert.ok(args.includes("--no-default-browser-check"));
    assert.equal(options.detached, true);
    assert.equal(options.stdio, "ignore");

    const methods = client.calls.map((call) => call.method);
    assert.deepEqual(methods, [
      "Target.getTargets",
      "Target.attachToTarget",
      "Page.addScriptToEvaluateOnNewDocument",
      "Page.navigate",
      "Runtime.evaluate",
      "close",
    ]);
    const injectCall = client.calls.find((call) => call.method === "Page.addScriptToEvaluateOnNewDocument")!;
    assert.equal(injectCall.sessionId, "SESSION-1");
    assert.match(String(injectCall.params.source), /window\.__xferPickerInjected = true;/);
    assert.match(String(injectCall.params.source), /wp\.autoLink\./);
    const navigate = client.calls.find((call) => call.method === "Page.navigate")!;
    assert.equal(navigate.params.url, "https://example.test/app?x=1");
  });

  it("creates a target when Chrome offers no page of its own", async () => {
    const client = fakeClient({ pageTargets: false });
    const result = await launchWithPicker("http://localhost:3000/", launchOptions({ connect: async () => client }));
    assert.equal(result.targetId, "TARGET-2");
    assert.ok(client.calls.some((call) => call.method === "Target.createTarget"));
  });

  it("reports injected: false when the probe never sees the flag, keeping the browser", async () => {
    const client = fakeClient({ injected: false });
    const result = await launchWithPicker(
      "https://example.test/",
      launchOptions({ connect: async () => client, injectionTimeoutMs: 200 }),
    );
    assert.equal(result.injected, false);
    assert.equal(result.pid, 4_242);
    assert.ok(client.calls.some((call) => call.method === "Runtime.evaluate"));
  });

  it("times out with the profile path when Chrome never publishes a port", async () => {
    await assert.rejects(
      launchWithPicker(
        "https://example.test/",
        launchOptions({
          spawn: () => ({ pid: 4_242, once: () => {}, unref: () => {} }),
          readyTimeoutMs: 200,
        }),
      ),
      /did not publish a debugging port.*DevToolsActivePort/s,
    );
  });

  it("refuses a non-http(s) URL before spawning anything", async () => {
    let spawned = false;
    await assert.rejects(
      launchWithPicker(
        "file:///etc/passwd",
        launchOptions({
          spawn: () => {
            spawned = true;
            return { pid: 1, once: () => {}, unref: () => {} };
          },
        }),
      ),
      /takes an http\(s\) URL/,
    );
    assert.equal(spawned, false);
  });
});

describe("cdp-browser: injectPicker", () => {
  it("retries while the navigation destroys the execution context", async () => {
    let evaluations = 0;
    const client: CdpClient = {
      async request(method) {
        if (method === "Target.getTargets") return { targetInfos: [{ targetId: "T", type: "page" }] };
        if (method === "Target.attachToTarget") return { sessionId: "S" };
        if (method === "Runtime.evaluate") {
          evaluations += 1;
          if (evaluations < 3) throw new Error("Execution context was destroyed");
          return { result: { value: true } };
        }
        return {};
      },
      close() {},
    };
    const outcome = await injectPicker(client, "https://example.test/", "window.x = 1;", {
      attempts: 5,
      sleep: async () => {},
    });
    assert.deepEqual(outcome, { targetId: "T", injected: true });
    assert.equal(evaluations, 3);
  });

  it("requires a flattened session id", async () => {
    const client: CdpClient = {
      async request(method) {
        if (method === "Target.getTargets") return { targetInfos: [{ targetId: "T", type: "page" }] };
        if (method === "Target.attachToTarget") return {};
        return {};
      },
      close() {},
    };
    await assert.rejects(
      injectPicker(client, "https://example.test/", "x", { sleep: async () => {} }),
      /no sessionId/,
    );
  });
});

/** Shape guard: the launch result is what the command tier prints. */
export const LAUNCH_FIELDS: Array<keyof CdpLaunchResult> = [
  "pid",
  "cdpPort",
  "wsEndpoint",
  "profileDir",
  "targetId",
  "injected",
];
