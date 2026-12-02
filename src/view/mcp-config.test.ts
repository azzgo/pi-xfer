/**
 * mcp-config.test.ts — how `/xfer view picker` locates the browser the
 * chrome-devtools MCP server owns: the server's --browser-url, else
 * XFER_CDP_ENDPOINT, else the default mode's DevToolsActivePort, else an
 * actionable refusal. Pure config/file parsing; nothing here reads the
 * developer's real .pi/mcp.json, home cache, or opens a socket.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";
import {
  findChromeDevtoolsServer,
  mcpConfigPath,
  parseBrowserUrlArg,
  resolveMcpBrowserEndpoint,
} from "./mcp-config.ts";

let tmpRoot: string;

before(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "xfer-mcp-config-"));
});

after(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

/** Write a config file under the tmp root and return its path. */
function writeConfig(relative: string, body: unknown): string {
  const target = path.join(tmpRoot, relative);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, JSON.stringify(body, null, 2));
  return target;
}

function serverConfig(args: string[]): unknown {
  return { mcpServers: { "chrome-devtools": { command: "npx", args } } };
}

describe("mcp-config: --browser-url parsing", () => {
  it("accepts both flag spellings and ignores other args", () => {
    assert.equal(parseBrowserUrlArg(["-y", "chrome-devtools-mcp@latest", "--browser-url", "http://127.0.0.1:9222"]), "http://127.0.0.1:9222");
    assert.equal(parseBrowserUrlArg(["--browser-url=http://127.0.0.1:9333"]), "http://127.0.0.1:9333");
    assert.equal(parseBrowserUrlArg(["-y", "chrome-devtools-mcp@latest"]), undefined);
    assert.equal(parseBrowserUrlArg(undefined), undefined);
    assert.equal(parseBrowserUrlArg("--browser-url http://x"), undefined);
  });

  it("finds the chrome-devtools server entry, exact name first", () => {
    assert.equal(findChromeDevtoolsServer(serverConfig([]))?.name, "chrome-devtools");
    assert.equal(
      findChromeDevtoolsServer({ mcpServers: { "chrome-devtools-2": { args: [] } } })?.name,
      "chrome-devtools-2",
    );
    assert.equal(findChromeDevtoolsServer({ mcpServers: { other: { args: [] } } }), undefined);
    assert.equal(findChromeDevtoolsServer({}), undefined);
  });
});

describe("mcp-config: endpoint resolution", () => {
  it("uses the server's --browser-url when the config carries one", () => {
    const configPath = writeConfig("with-url/.pi/mcp.json", serverConfig([
      "-y",
      "chrome-devtools-mcp@latest",
      "--browser-url",
      "http://127.0.0.1:9222",
    ]));
    const resolved = resolveMcpBrowserEndpoint({ mcpConfigPath: configPath, env: {} });
    assert.deepEqual(resolved, {
      endpoint: "http://127.0.0.1:9222",
      source: "mcp-config",
      serverName: "chrome-devtools",
      configPath,
    });
  });

  it("defaults to <cwd>/.pi/mcp.json", () => {
    const cwd = path.join(tmpRoot, "cwd-default");
    writeConfig("cwd-default/.pi/mcp.json", serverConfig(["--browser-url=http://127.0.0.1:9444"]));
    assert.equal(mcpConfigPath({ cwd }), path.join(cwd, ".pi", "mcp.json"));
    const resolved = resolveMcpBrowserEndpoint({ cwd, env: {} });
    assert.equal(resolved.endpoint, "http://127.0.0.1:9444");
    assert.equal(resolved.source, "mcp-config");
  });

  it("falls back to XFER_CDP_ENDPOINT when the server passes no --browser-url", () => {
    const configPath = writeConfig("no-url/.pi/mcp.json", serverConfig(["-y", "chrome-devtools-mcp@latest"]));
    const resolved = resolveMcpBrowserEndpoint({
      mcpConfigPath: configPath,
      env: { XFER_CDP_ENDPOINT: "http://127.0.0.1:9555" },
    });
    assert.equal(resolved.endpoint, "http://127.0.0.1:9555");
    assert.equal(resolved.source, "env");
    assert.equal(resolved.configPath, configPath);
  });

  it("uses XFER_CDP_ENDPOINT when there is no config at all", () => {
    const resolved = resolveMcpBrowserEndpoint({
      mcpConfigPath: path.join(tmpRoot, "missing/.pi/mcp.json"),
      env: { XFER_CDP_ENDPOINT: "http://127.0.0.1:9666" },
    });
    assert.equal(resolved.endpoint, "http://127.0.0.1:9666");
    assert.equal(resolved.source, "env");
    assert.equal(resolved.configPath, undefined);
  });

  it("guides the user when the MCP server has not launched a browser yet", () => {
    const configPath = writeConfig("refuse/.pi/mcp.json", serverConfig(["-y", "chrome-devtools-mcp@latest"]));
    assert.throws(
      () =>
        resolveMcpBrowserEndpoint({
          mcpConfigPath: configPath,
          env: {},
          homedir: path.join(tmpRoot, "empty-home"),
        }),
      (error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        assert.match(message, /chrome-devtools MCP has not started a browser yet/);
        assert.match(message, /the browser is launched lazily/);
        assert.match(message, /--browser-url on the server \/ XFER_CDP_ENDPOINT/);
        assert.match(message, /probed:/);
        assert.match(message, new RegExp(configPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
        return true;
      },
    );
  });

  it("refuses when the config has no chrome-devtools entry", () => {
    const configPath = writeConfig("no-entry/.pi/mcp.json", { mcpServers: { other: { args: [] } } });
    assert.throws(
      () => resolveMcpBrowserEndpoint({ mcpConfigPath: configPath, env: {} }),
      /no "chrome-devtools" server entry/,
    );
  });

  it("refuses a malformed config, a non-http browser-url, and a non-http env override", () => {
    const broken = path.join(tmpRoot, "broken/.pi/mcp.json");
    fs.mkdirSync(path.dirname(broken), { recursive: true });
    fs.writeFileSync(broken, "{ not json");
    assert.throws(() => resolveMcpBrowserEndpoint({ mcpConfigPath: broken, env: {} }), /could not be parsed/);

    const badFlag = writeConfig("bad-flag/.pi/mcp.json", serverConfig(["--browser-url", "9222"]));
    assert.throws(
      () => resolveMcpBrowserEndpoint({
        mcpConfigPath: badFlag,
        env: {},
        homedir: path.join(tmpRoot, "empty-home"),
      }),
      /is not an http\(s\) URL: 9222/,
    );

    assert.throws(
      () => resolveMcpBrowserEndpoint({ mcpConfigPath: broken, env: { XFER_CDP_ENDPOINT: "ws://x" } }),
      /XFER_CDP_ENDPOINT is not an http\(s\) URL/,
    );
  });
});

describe("mcp-config: chrome-devtools default mode (DevToolsActivePort)", () => {
  /** Create `<home>/.cache/chrome-devtools-mcp/<profile>/DevToolsActivePort`. */
  function writeActivePort(home: string, profile: string, body: string): string {
    const dir = path.join(home, ".cache", "chrome-devtools-mcp", profile);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "DevToolsActivePort"), body);
    return dir;
  }

  it("parses the port from line 1 of the default profile's DevToolsActivePort", () => {
    const home = path.join(tmpRoot, "home-default");
    writeActivePort(home, "chrome-profile", "9333\n/devtools/browser/abc-123\n");
    const configPath = writeConfig("default-mode/.pi/mcp.json", serverConfig(["-y", "chrome-devtools-mcp@latest"]));
    assert.deepEqual(resolveMcpBrowserEndpoint({ mcpConfigPath: configPath, env: {}, homedir: home }), {
      endpoint: "http://127.0.0.1:9333",
      source: "devtools-active-port",
      serverName: "chrome-devtools",
      configPath,
    });
  });

  it("honors --userDataDir and --user-data-dir from the server args", () => {
    const home = path.join(tmpRoot, "home-unused");
    const profile = path.join(tmpRoot, "custom-profile");
    fs.mkdirSync(profile, { recursive: true });
    fs.writeFileSync(path.join(profile, "DevToolsActivePort"), "9444\n/devtools/browser/custom\n");

    for (const flag of ["--userDataDir", "--user-data-dir"]) {
      const configPath = writeConfig(
        `user-data-dir-${flag.replace(/^-+/, "")}/.pi/mcp.json`,
        serverConfig(["-y", "chrome-devtools-mcp@latest", flag, profile]),
      );
      const resolved = resolveMcpBrowserEndpoint({ mcpConfigPath: configPath, env: {}, homedir: home });
      assert.equal(resolved.endpoint, "http://127.0.0.1:9444");
      assert.equal(resolved.source, "devtools-active-port");
    }
  });

  it("uses the existing chrome-profile-<channel> dir for a non-stable channel", () => {
    const home = path.join(tmpRoot, "home-canary");
    writeActivePort(home, "chrome-profile-canary", "9555\n/devtools/browser/canary\n");
    const configPath = writeConfig(
      "canary/.pi/mcp.json",
      serverConfig(["-y", "chrome-devtools-mcp@latest", "--channel", "canary"]),
    );
    const resolved = resolveMcpBrowserEndpoint({ mcpConfigPath: configPath, env: {}, homedir: home });
    assert.equal(resolved.endpoint, "http://127.0.0.1:9555");
    assert.equal(resolved.source, "devtools-active-port");
  });

  it("names what it probed when no channel profile exists on disk", () => {
    const home = path.join(tmpRoot, "home-beta-missing");
    const configPath = writeConfig(
      "beta-missing/.pi/mcp.json",
      serverConfig(["-y", "chrome-devtools-mcp@latest", "--channel", "beta"]),
    );
    const cacheDir = path.join(home, ".cache", "chrome-devtools-mcp");
    assert.throws(
      () => resolveMcpBrowserEndpoint({ mcpConfigPath: configPath, env: {}, homedir: home }),
      new RegExp(`probed ${path.join(cacheDir, "chrome-profile-beta").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`),
    );
  });
});
