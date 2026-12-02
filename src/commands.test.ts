/**
 * Run via `npm test` in this directory (same resolve-hook setup as settings.test.ts —
 * see the header there). The `/xfer` command is exercised through a stubbed ExtensionAPI:
 * `registerXferCommand` captures the command definition, tests invoke its handler and
 * completions with a fake `ctx.ui`.
 *
 * commands.ts value-imports `copyToClipboard` from the pi runtime package. At real runtime
 * pi aliases that specifier to its own bundle (jiti aliases in the extension loader), so
 * plain Node resolution can't see it; `before()` registers a resolve hook mapping it to a
 * minimal stub, then imports commands.ts. Each `node --test` file runs in its own process,
 * so the hook never leaks into other test files.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import { after, before, describe, it } from "node:test";
import { spawnSync } from "node:child_process";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { AutocompleteItem } from "@earendil-works/pi-tui";
import { XferController } from "./session/controller.ts";
import type { AdminManager } from "./admin/admin-manager.ts";
import { BrokerManager, type BrokerInfo } from "./broker/broker-manager.ts";
import { XferState } from "./session/state.ts";
import type { Identity } from "./core/types.ts";

let registerXferCommand: typeof import("./commands.ts").registerXferCommand;
interface CapturedCommand {
  description?: string;
  getArgumentCompletions?: (prefix: string) => AutocompleteItem[] | null;
  handler: (args: string, ctx: never) => Promise<void>;
}

interface SentMessage {
  content: string;
  options?: { deliverAs?: string; triggerTurn?: boolean };
}

interface Notification {
  message: string;
  type?: string;
}

let tmpDir: string;

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "xfer-commands-test-"));

  const stubPath = path.join(tmpDir, "pi-runtime-stub.mjs");
  fs.writeFileSync(stubPath, "export async function copyToClipboard() {}\n");
  const stubUrl = pathToFileURL(stubPath).href;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "@earendil-works/pi-coding-agent") return { url: stubUrl, shortCircuit: true };
      return nextResolve(specifier, context);
    },
  });

  ({ registerXferCommand } = await import("./commands.ts"));
});

after(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function makeIdentity(): Identity {
  return {
    name: "test-agent",
    cwd: tmpDir,
    endpoint: path.join(tmpDir, "test-agent.sock"),
    metadata: path.join(tmpDir, "test-agent.json"),
    server: null,
    startedAt: Date.now(),
  };
}

/** Register against stubs; return the captured definition plus invoke helpers. */
function harness(options: {
  brokerManager?: BrokerManager;
  brokerXferDir?: string;
  xferDir?: string;
  boardDir?: string;
  adminManager?: AdminManager;
  meshConfigPath?: string;
  mesh?: any;
  sshLink?: import("./commands.ts").SshLinkOperations;
  sessionViewer?: import("./commands.ts").SessionViewerOperations;
  viewPicker?: import("./commands.ts").ViewPickerOperations;
  sessionFile?: string;
} = {}): {
  description: string | undefined;
  handler: (args: string) => Promise<void>;
  completions: (prefix: string) => AutocompleteItem[] | null;
  sent: SentMessage[];
  notifications: Notification[];
} {
  const sent: SentMessage[] = [];
  const notifications: Notification[] = [];
  let def: CapturedCommand | undefined;
  const pi = {
    registerCommand: (_name: string, command: CapturedCommand) => { def = command; },
    sendUserMessage: (content: string, options?: SentMessage["options"]) => { sent.push({ content, options }); },
    on: () => {},
  } as unknown as ExtensionAPI;
  const controller = {
    state: {
      identity: makeIdentity(),
      sessionName: () => undefined,
      description: undefined,
      writeMetadata: () => {},
    },
  } as unknown as XferController;

  registerXferCommand(pi, controller, {
    brokerManager: options.brokerManager,
    brokerXferDir: options.brokerXferDir,
    xferDir: options.xferDir ?? tmpDir,
    boardDir: options.boardDir,
    adminManager: options.adminManager ?? stubAdminManager(),
    meshConfigPath: options.meshConfigPath ?? path.join(tmpDir, "mesh.config.json"),
    mesh: options.mesh,
    sshLink: options.sshLink,
    sessionViewer: options.sessionViewer,
    viewPicker: options.viewPicker,
  });
  assert.ok(def, "registerCommand was not captured");
  const ctx = {
    ui: { notify: (message: string, type?: string) => notifications.push({ message, type }) },
    sessionManager: { getSessionFile: () => options.sessionFile },
  };
  return {
    description: def.description,
    handler: (args: string) => def!.handler(args, ctx as never),
    completions: (prefix: string) => def!.getArgumentCompletions?.(prefix) ?? null,
    sent,
    notifications,
  };
}

/** BrokerManager stub for command smoke tests — records calls, returns canned strings. */
function stubBrokerManager(
  overrides: Partial<Record<"start" | "stop" | "status", () => Promise<string>>> & {
    probe?: () => Promise<BrokerInfo | null>;
  } = {},
): BrokerManager & { calls: string[] } {
  const calls: string[] = [];
  const make = (name: "start" | "stop" | "status", fallback: string) =>
    async (...args: number[]): Promise<string> => {
      // Record the port arg so tests can assert start(portOverride) plumbing.
      const port = args[0];
      calls.push(typeof port === "number" ? `${name} ${port}` : name);
      const fn = overrides[name];
      return fn ? fn() : fallback;
    };
  return {
    start: make("start", "broker started (pid 4242, port 4719)"),
    stop: make("stop", "broker stopped (pid 4242)"),
    status: make("status", "broker: alive\n  port: 4719\n  pid: 4242"),
    probe: overrides.probe ?? (async () => { calls.push("probe"); return { port: 4719, pid: 4242, startedAt: "", version: installedVersion() }; }),
    calls,
  } as unknown as BrokerManager & { calls: string[] };
}

/** The version this checkout installs as — doctor's drift check compares against it. */
function installedVersion(): string {
  const pkg = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "..", "package.json"), "utf-8")) as { version: string };
  return pkg.version;
}

/** AdminManager stub whose probe() never sees the developer's real ~/.pi/xfer. */
function stubAdminManager(info: { port: number; pid: number } | null = null): AdminManager {
  return { probe: async () => (info === null ? null : { startedAt: "", version: "test", ...info }) } as unknown as AdminManager;
}

describe("xfer command: list", () => {
  it("keeps the local section and shows the listener line", async () => {
    fs.writeFileSync(path.join(tmpDir, "peer-one.sock"), "");
    const h = harness();
    await h.handler("list");
    assert.equal(h.notifications.length, 1);
    assert.equal(h.notifications[0].type, "info");
    const message = h.notifications[0].message;
    assert.match(message, /📡 Peers:\n/);
    assert.match(message, /📡 Listener:/);
    assert.match(message, /unix socket/);
  });
});

describe("xfer command: completions", () => {
  it("keeps existing completions working", () => {
    const h = harness();
    assert.deepEqual((h.completions("li") ?? []).map((i) => i.value), ["list"]);
    assert.deepEqual((h.completions("na") ?? []).map((i) => i.value), ["name"]);
  });
});

describe("xfer command: broker subcommand", () => {
  it("starts the broker and notifies with pid/port; already-running is a no-op", async () => {
    const broker = stubBrokerManager();
    const h = harness({ brokerManager: broker });
    await h.handler("broker start");
    assert.deepEqual(broker.calls, ["start"]);
    assert.equal(h.notifications[0].type, "info");
    assert.match(h.notifications[0].message, /broker started \(pid 4242, port 4719\)/);

    const running = stubBrokerManager({ start: async () => "already running" });
    const h2 = harness({ brokerManager: running });
    await h2.handler("broker start");
    assert.equal(h2.notifications[0].type, "info");
    assert.match(h2.notifications[0].message, /already running/);
  });

  it("passes --port N from 'broker start --port N' to the manager", async () => {
    const broker = stubBrokerManager();
    const h = harness({ brokerManager: broker });
    await h.handler("broker start --port 5000");
    assert.deepEqual(broker.calls, ["start 5000"]);
    assert.equal(h.notifications[0].type, "info");
    assert.match(h.notifications[0].message, /broker started \(pid 4242, port 4719\)/);
  });

  it("rejects an invalid --port without touching the manager", async () => {
    const broker = stubBrokerManager();
    const h = harness({ brokerManager: broker });
    await h.handler("broker start --port abc");
    assert.deepEqual(broker.calls, []);
    assert.equal(h.notifications[0].type, "error");
    assert.match(h.notifications[0].message, /--port/);
  });

  it("notifies an error when start rejects", async () => {
    const broker = stubBrokerManager({
      start: async () => {
        throw new Error("broker: not ready within 5000ms");
      },
    });
    const h = harness({ brokerManager: broker });
    await h.handler("broker start");
    assert.equal(h.notifications[0].type, "error");
    assert.match(h.notifications[0].message, /not ready/);
  });

  it("shows the manager status text as info (never throws)", async () => {
    const broker = stubBrokerManager();
    const h = harness({ brokerManager: broker });
    await h.handler("broker status");
    assert.deepEqual(broker.calls, ["status"]);
    assert.equal(h.notifications[0].type, "info");
    assert.match(h.notifications[0].message, /broker: alive/);
    assert.match(h.notifications[0].message, /pid: 4242/);
  });

  it("stops the broker and notifies stopped / not-running", async () => {
    const broker = stubBrokerManager();
    const h = harness({ brokerManager: broker });
    await h.handler("broker stop");
    assert.deepEqual(broker.calls, ["stop"]);
    assert.equal(h.notifications[0].type, "info");
    assert.match(h.notifications[0].message, /broker stopped \(pid 4242\)/);

    const idle = stubBrokerManager({ stop: async () => "broker not running" });
    const h2 = harness({ brokerManager: idle });
    await h2.handler("broker stop");
    assert.equal(h2.notifications[0].type, "info");
    assert.match(h2.notifications[0].message, /not running/);
  });

  it("errors on missing/unknown subcommands", async () => {
    const h = harness();
    await h.handler("broker");
    await h.handler("broker restart");
    assert.equal(h.notifications.length, 2);
    for (const n of h.notifications) {
      assert.equal(n.type, "error");
      assert.match(n.message, /Usage: \/xfer broker <start\|status\|stop\|logs>/);
    }
  });

  it("drives the real broker end-to-end through the command", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xfer-commands-broker-"));
    const broker = new BrokerManager({ xferDir: dir, port: 0 });
    const h = harness({ brokerManager: broker, brokerXferDir: dir });
    try {
      await h.handler("broker start");
      assert.match(h.notifications[0].message, /broker started \(pid \d+, port \d+\)/, `got: ${h.notifications[0].message}`);

      await h.handler("broker start"); // idempotent — probe finds the live daemon
      assert.match(h.notifications[1].message, /already running/);

      await h.handler("broker status");
      assert.match(h.notifications[2].message, /broker: alive/);
      assert.match(h.notifications[2].message, /port: \d+/);

      await h.handler("broker stop");
      assert.match(h.notifications[3].message, /broker stopped \(pid \d+\)/);
    } finally {
      await broker.stop().catch(() => {});
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("xfer command: broker logs", () => {
  it("tails ~50 lines of <xferDir>/broker.log honoring the xferDir override", async () => {
    const lines = Array.from({ length: 60 }, (_, i) => `line ${i}`);
    fs.writeFileSync(path.join(tmpDir, "broker.log"), lines.join("\n") + "\n", "utf-8");
    const h = harness({ brokerXferDir: tmpDir });
    await h.handler("broker logs");
    assert.equal(h.notifications[0].type, "info");
    const message = h.notifications[0].message;
    assert.match(message, /^line 10\n/);
    assert.match(message, /line 59$/);
    assert.ok(!message.includes("line 0"), "log head must be dropped");
  });

  it("reports an unavailable broker.log without crashing", async () => {
    const h = harness({ brokerXferDir: path.join(tmpDir, "no-such-dir") });
    await h.handler("broker logs");
    assert.equal(h.notifications[0].type, "info");
    assert.match(h.notifications[0].message, /broker\.log unavailable/);
  });
});

describe("xfer command: broker completions", () => {
  it("offers start/status/stop/logs for the 'broker ' prefix", () => {
    const h = harness();
    const items = h.completions("broker ") ?? [];
    assert.deepEqual(items.map((i) => i.value), ["broker start", "broker status", "broker stop", "broker logs"]);
  });

  it("offers broker among top-level subcommands", () => {
    const h = harness();
    const values = (h.completions("") ?? []).map((i) => i.value);
    assert.ok(values.includes("broker"));
  });
});

describe("xfer command: broker description and help text", () => {
  it("mentions the broker subcommand group in the description and help", async () => {
    const h = harness();
    assert.match(h.description ?? "", /\/xfer broker <start\|status\|stop\|logs>/);
    await h.handler("help");
    assert.match(h.notifications[0].message, /broker start\|status\|stop\|logs/);
  });
});

describe("xfer command: gc subcommand", () => {
  /** A pid that is guaranteed gone: spawn `true` and let it exit. */
  function deadPid(): number {
    const r = spawnSync("true");
    assert.equal(r.status, 0);
    assert.ok(typeof r.pid === "number" && r.pid > 0);
    return r.pid;
  }

  it("reaps zombies in the injected xferDir, keeps broker files, reports the list", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xfer-commands-gc-"));
    const pid = deadPid();
    fs.writeFileSync(path.join(dir, "ghost.json"), JSON.stringify({ xferName: "ghost", pid }));
    fs.writeFileSync(path.join(dir, "ghost.sock"), "");
    fs.writeFileSync(path.join(dir, "broker.json"), '{"pid": 1}');
    const h = harness({ xferDir: dir });
    try {
      await h.handler("gc");
      assert.equal(h.notifications.length, 1);
      assert.equal(h.notifications[0].type, "info");
      assert.match(h.notifications[0].message, /Removed 1:/);
      assert.match(h.notifications[0].message, /ghost — dead-pid \(pid \d+\)/);
      assert.match(h.notifications[0].message, /kept 0 live peer/);
      assert.ok(!fs.existsSync(path.join(dir, "ghost.sock")), "zombie sock removed");
      assert.ok(!fs.existsSync(path.join(dir, "ghost.json")), "zombie json removed");
      assert.ok(fs.existsSync(path.join(dir, "broker.json")), "broker files must survive");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reports no zombies for a clean dir", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xfer-commands-gc-"));
    const h = harness({ xferDir: dir });
    try {
      await h.handler("gc");
      assert.match(h.notifications[0].message, /No zombie sockets/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("mentions gc in the description, help and top-level completions", async () => {
    const h = harness();
    assert.match(h.description ?? "", /\/xfer gc/);
    await h.handler("help");
    assert.match(h.notifications[0].message, /\/xfer gc/);
    const values = (h.completions("") ?? []).map((i) => i.value);
    assert.ok(values.includes("gc"));
  });
});

describe("xfer command: board subcommand", () => {
  it("creates a card with an explicit title immediately", async () => {
    const h = harness({ boardDir: fs.mkdtempSync(path.join(tmpDir, "board-")) });
    await h.handler("board new my topic");
    assert.match(h.notifications[0].message, /c-0001 — my topic/);
  });

  it("new without a title enters the two-phase write via followUp message", async () => {
    const h = harness({ boardDir: fs.mkdtempSync(path.join(tmpDir, "board-")) });
    await h.handler("board new");
    assert.match(h.sent[0].content, /Board Card Request/);
    assert.match(h.sent[0].content, /board-entry/);
  });

  it("read injects the card body as a followUp message", async () => {
    const h = harness({ boardDir: fs.mkdtempSync(path.join(tmpDir, "board-")) });
    await h.handler("board new my topic");
    await h.handler("board read c-0001");
    assert.match(h.sent[0].content, /my topic/);
  });

  it("read/write/del with an unknown id error out", async () => {
    const h = harness({ boardDir: fs.mkdtempSync(path.join(tmpDir, "board-")) });
    await h.handler("board read c-9999");
    assert.equal(h.notifications[0].type, "error");
    await h.handler("board write c-9999 hi");
    assert.equal(h.notifications[1].type, "error");
    await h.handler("board del c-9999");
    assert.equal(h.notifications[2].type, "error");
  });

  it("list reports an empty board, then the created card", async () => {
    const h = harness({ boardDir: fs.mkdtempSync(path.join(tmpDir, "board-")) });
    await h.handler("board list");
    assert.match(h.notifications[0].message, /empty/);
    await h.handler("board new another");
    await h.handler("board list");
    assert.match(h.notifications[2].message, /c-0001 — another/);
  });

  it("completions offer board subs, then card ids after read/write/del", async () => {
    const h = harness({ boardDir: fs.mkdtempSync(path.join(tmpDir, "board-")) });
    const subs = (h.completions("board ") ?? []).map((i) => i.value);
    assert.ok(subs.includes("board list"));
    assert.ok(subs.includes("board open"));
    await h.handler("board new my topic");
    const ids = (h.completions("board read ") ?? []).map((i) => i.value);
    assert.deepEqual(ids, ["board read c-0001"]);
  });
});

/** MeshNode stub recording lifecycle calls; configurable status/list results. */
function stubMesh(overrides: Partial<{
  status: () => any;
  list: () => Promise<any[]>;
  state: () => Promise<{ nodes: any[]; envoys: any[] | null }>;
  up: () => Promise<void>;
  down: () => Promise<void>;
  setDescription: (text: string) => Promise<string>;
  describe: (target: string) => Promise<{ name: string; description: string }>;
  namespaceInfo: () => { effective: string; default: string; source: "session" | "config"; expression: boolean } | null;
}> = {}) {
  const calls: string[] = [];
  return {
    calls,
    status: overrides.status ?? (() => ({ online: false })),
    config: () => ({ endpoint: "http://localhost:6420", pool: "host-a" }),
    namespaceInfo: overrides.namespaceInfo ?? (() => ({ effective: "default", default: "default", source: "config", expression: false })),
    list: overrides.list ?? (async () => { calls.push("list"); return [{ name: "phone", actorId: "a1" }]; }),
    state: overrides.state ?? (async () => { calls.push("state"); return { nodes: [{ name: "phone", actorId: "a1", status: "Sleeping" }], envoys: [] }; }),
    preflight: async (target: string) => { calls.push(`preflight ${target}`); return { target, state: "Sleeping", pool: "host-a", warning: null }; },
    up: overrides.up ?? (async () => { calls.push("up"); }),
    down: overrides.down ?? (async () => { calls.push("down"); }),
    send: async (target: string, params: { summary: string; document: string }) => {
      calls.push(`send ${target}`);
      return { id: "mid-9" };
    },
    setDescription: overrides.setDescription ?? (async (text: string) => { calls.push(`setDescription ${JSON.stringify(text)}`); return text.trim(); }),
    describe: overrides.describe ?? (async (target: string) => ({ name: target, description: "" })),
  } as any;
}

describe("xfer command: mesh subcommand", () => {
  it("shows mesh help", async () => {
    const mesh = stubMesh();
    const h = harness({ mesh });
    await h.handler("mesh");
    assert.match(h.notifications[0].message, /\/xfer mesh up/);
    assert.deepEqual(mesh.calls, []);
  });

  it("up goes online and reports the node name", async () => {
    const mesh = stubMesh();
    const h = harness({ mesh });
    await h.handler("mesh up");
    assert.deepEqual(mesh.calls, ["up"]);
    assert.match(h.notifications[0].message, /🟢 Mesh online as "test-agent"/);
  });

  it("down goes offline", async () => {
    const mesh = stubMesh();
    const h = harness({ mesh });
    await h.handler("mesh down");
    assert.deepEqual(mesh.calls, ["down"]);
    assert.match(h.notifications[0].message, /🛑 Mesh offline/);
  });

  it("list queries the engine live and marks this node", async () => {
    const mesh = stubMesh({
      status: () => ({ online: true, name: "test-agent" }),
      state: async () => {
        mesh.calls.push("state");
        return {
          nodes: [
            { name: "phone", actorId: "a1", status: "Sleeping", pool: "host-b" },
            { name: "test-agent", actorId: "a2", status: "Running", pool: "host-a" },
          ],
          envoys: [
            { pool: "host-a", envoyKey: "e1", lastPingTs: 1 },
            { pool: "host-b", envoyKey: "e2", lastPingTs: 1 },
          ],
        };
      },
    });
    const h = harness({ mesh });
    await h.handler("mesh list");
    assert.deepEqual(mesh.calls, ["state"]);
    assert.match(h.notifications[0].message, /phone/);
    assert.match(h.notifications[0].message, /test-agent \(this node\)/);
    assert.match(h.notifications[0].message, /● running/);
    assert.match(h.notifications[0].message, /◐ sleeping/);
  });

  it("list names the pool, not the node, when the pool has no runner", async () => {
    const mesh = stubMesh({
      state: async () => ({
        nodes: [{ name: "phone", actorId: "a1", status: "Idle", pool: "host-b" }],
        envoys: [{ pool: "host-a", envoyKey: "e1", lastPingTs: 1 }],
      }),
    });
    const h = harness({ mesh });
    await h.handler("mesh list");
    assert.match(h.notifications[0].message, /○ no runner/);
    assert.match(h.notifications[0].message, /no runner in pool "host-b"/);
  });

  it("list renders every row unknown rather than offline when /envoys did not answer", async () => {
    const mesh = stubMesh({
      state: async () => ({ nodes: [{ name: "phone", actorId: "a1", status: "Running", pool: "host-b" }], envoys: null }),
    });
    const h = harness({ mesh });
    await h.handler("mesh list");
    assert.match(h.notifications[0].message, /\? unknown/);
    assert.doesNotMatch(h.notifications[0].message, /offline/i);
    assert.doesNotMatch(h.notifications[0].message, /No mesh nodes/);
  });

  it("status summarises this node: online, pool, runner, node count", async () => {
    const mesh = stubMesh({
      status: () => ({ online: true, name: "test-agent" }),
      state: async () => ({
        nodes: [
          { name: "test-agent", actorId: "a1", status: "Running", pool: "host-a" },
          { name: "phone", actorId: "a2", status: "Sleeping", pool: "host-b" },
        ],
        envoys: [{ pool: "host-a", envoyKey: "e1", lastPingTs: 1 }],
      }),
    });
    const h = harness({ mesh });
    await h.handler("mesh status");
    const message = h.notifications[0].message;
    assert.match(message, /online as "test-agent"/);
    assert.match(message, /1 live runner\(s\) in pool "host-a"/);
    assert.match(message, /2 node\(s\) on the engine/);
    assert.match(message, /http:\/\/localhost:6420/);
  });

  it("status says plainly that a runner-less pool cannot receive, and how to fix it", async () => {
    const mesh = stubMesh({
      status: () => ({ online: false }),
      state: async () => ({ nodes: [], envoys: [] }),
    });
    const h = harness({ mesh });
    await h.handler("mesh status");
    const message = h.notifications[0].message;
    assert.match(message, /offline in this session/);
    assert.match(message, /no runner in pool "host-a" — this machine cannot receive a handoff/);
    assert.match(message, /→ fix\s+run a runner in pool "host-a"/);
  });

  it("status points at /xfer mesh setup when the engine is unreachable", async () => {
    const mesh = stubMesh({ state: async () => { throw new Error("connect ECONNREFUSED"); } });
    const h = harness({ mesh });
    await h.handler("mesh status");
    assert.equal(h.notifications[0].type, "error");
    assert.match(h.notifications[0].message, /engine\s+unreachable/);
    assert.match(h.notifications[0].message, /connect ECONNREFUSED/);
    assert.match(h.notifications[0].message, /\/xfer mesh setup/);
  });

  it("mesh <name> <request> prompts the agent to use xfer_mesh_to", async () => {
    const mesh = stubMesh({ status: () => ({ online: true, name: "test-agent" }) });
    const h = harness({ mesh });
    await h.handler("mesh phone review the patch");
    assert.equal(h.sent.length, 1);
    assert.match(h.sent[0].content, /\*\*Target\*\*: phone \(mesh node/);
    assert.match(h.sent[0].content, /xfer_mesh_to/);
    assert.equal(h.sent[0].options?.deliverAs, "followUp");
  });

  it("mesh <name> without the node online is rejected before prompting", async () => {
    const mesh = stubMesh();
    const h = harness({ mesh });
    await h.handler("mesh phone review the patch");
    assert.equal(h.sent.length, 0);
    assert.equal(h.notifications[0].type, "error");
    assert.match(h.notifications[0].message, /offline/);
  });

  it("completions offer the mesh group and its subcommands", () => {
    const mesh = stubMesh();
    const h = harness({ mesh });
    assert.deepEqual((h.completions("mesh") ?? []).map((i) => i.value), ["mesh"]);
    assert.deepEqual((h.completions("mesh ") ?? []).map((i) => i.label).sort(), ["down", "list", "ns", "setup", "status", "up"]);
  });
});

describe("xfer command: handoff prompt", () => {
  it("tells the agent to declare the kind and pass it to xfer_to", async () => {
    fs.writeFileSync(path.join(tmpDir, "peer-kind.sock"), "");
    const h = harness();
    await h.handler("peer-kind review the patch");
    assert.equal(h.sent.length, 1);
    assert.match(h.sent[0].content, /`xfer_to`/);
    assert.match(h.sent[0].content, /\*\*Kind\*\*: pass `kind` to `xfer_to`/);
    assert.match(h.sent[0].content, /'notification' when the target is only being told something/);
  });

  it("never grants a blanket permission to reply", async () => {
    fs.writeFileSync(path.join(tmpDir, "peer-kind.sock"), "");
    const h = harness();
    await h.handler("peer-kind review the patch");
    assert.doesNotMatch(h.sent[0].content, /Only reply back if/);
    assert.doesNotMatch(h.sent[0].content, /Return address\*\*: from=`test-agent`\./);
  });

  it("declares the kind on the mesh prompt too", async () => {
    const mesh = stubMesh({ status: () => ({ online: true, name: "test-agent" }) });
    const h = harness({ mesh });
    await h.handler("mesh phone review the patch");
    assert.match(h.sent[0].content, /\*\*Kind\*\*: pass `kind` to `xfer_mesh_to`/);
    assert.doesNotMatch(h.sent[0].content, /Only reply back if/);
  });
});

describe("xfer command: doctor", () => {
  it("reports every check and notifies info when nothing is off", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xfer-commands-doctor-"));
    try {
      const h = harness({
        xferDir: dir,
        brokerManager: stubBrokerManager(),
        adminManager: stubAdminManager({ port: 7788, pid: process.pid }),
      });
      await h.handler("doctor");
      assert.equal(h.notifications.length, 1);
      const message = h.notifications[0].message;
      assert.match(message, /^🩺 \/xfer doctor\n/);
      assert.match(message, /✓ Socket dir/);
      assert.match(message, /✓ Broker/);
      assert.match(message, /✓ Admin/);
      assert.match(message, /✓ Mesh/);
      assert.match(message, /5 checks passed$/);
      assert.equal(h.notifications[0].type, "info");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("passes unstarted opt-in services but still prints their start commands", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xfer-commands-doctor-"));
    try {
      const h = harness({
        xferDir: dir,
        brokerManager: stubBrokerManager({ probe: async () => null }),
        adminManager: stubAdminManager(),
      });
      await h.handler("doctor");
      const message = h.notifications[0].message;
      assert.match(message, /✓ Broker +not running \(opt-in\)[^\n]*\n {4}→ \/xfer broker start/);
      assert.match(message, /✓ Admin +not running \(opt-in\)\n {4}→ \/xfer admin/);
      assert.match(message, /✓ Mesh +not configured \(opt-in\)[^\n]*\n {4}→ see docs\/guides\/mesh-setup.md/);
      assert.equal(h.notifications[0].type, "info", "an unstarted opt-in service is not a problem to report");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("warns on zombie sockets and points at /xfer gc", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xfer-commands-doctor-"));
    try {
      const ghost = spawnSync("true");
      assert.ok(typeof ghost.pid === "number");
      fs.writeFileSync(path.join(dir, "ghost.json"), JSON.stringify({ pid: ghost.pid }));
      fs.writeFileSync(path.join(dir, "ghost.sock"), "");
      const h = harness({
        xferDir: dir,
        brokerManager: stubBrokerManager(),
        adminManager: stubAdminManager({ port: 7788, pid: process.pid }),
      });
      await h.handler("doctor");
      assert.equal(h.notifications[0].type, "warning", "one ! is enough to warn, never error");
      assert.match(h.notifications[0].message, /! Peers +.*ghost\n {4}→ \/xfer gc/);
      assert.match(h.notifications[0].message, /4 checks passed, 1 warning$/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("mentions doctor in the description, help and top-level completions", async () => {
    const h = harness();
    assert.match(h.description ?? "", /\/xfer doctor/);
    await h.handler("help");
    assert.match(h.notifications[0].message, /\/xfer doctor/);
    assert.ok((h.completions("") ?? []).map((i) => i.value).includes("doctor"));
    assert.deepEqual((h.completions("doc") ?? []).map((i) => i.value), ["doctor"]);
  });
});

describe("xfer command: desc", () => {
  it("sets a description on the online node", async () => {
    const mesh = stubMesh({ status: () => ({ online: true, name: "test-agent" }) });
    const h = harness({ mesh });
    await h.handler("desc handles auth reviews");
    assert.deepEqual(mesh.calls, ['setDescription "handles auth reviews"']);
    assert.equal(h.notifications[0].type, "info");
    assert.match(h.notifications[0].message, /Node description set.*handles auth reviews/);
  });

  it("bare /xfer desc clears the description", async () => {
    const mesh = stubMesh({ status: () => ({ online: true, name: "test-agent" }) });
    const h = harness({ mesh });
    await h.handler("desc");
    assert.deepEqual(mesh.calls, ['setDescription ""']);
    assert.match(h.notifications[0].message, /Node description cleared/);
  });

  it("falls back to local-only when the mesh is offline or unavailable", async () => {
    const offline = stubMesh({ status: () => ({ online: false }) });
    const h = harness({ mesh: offline });
    await h.handler("desc something");
    assert.deepEqual(offline.calls, []);
    assert.equal(h.notifications[0].type, "info");
    assert.match(h.notifications[0].message, /local only.*something/s);

    const none = harness({});
    await none.handler("desc something");
    assert.equal(none.notifications[0].type, "info");
    assert.match(none.notifications[0].message, /local only/);
  });

  it("surfaces a mesh sync failure while keeping the local save", async () => {
    const mesh = stubMesh({
      status: () => ({ online: true, name: "test-agent" }),
      setDescription: async () => { throw new Error("description is limited to 500 characters"); },
    });
    const h = harness({ mesh });
    await h.handler("desc " + "x".repeat(501));
    assert.equal(h.notifications[0].type, "error");
    assert.match(h.notifications[0].message, /Saved locally/);
    assert.match(h.notifications[0].message, /limited to 500 characters/);
  });
});

/** sshLink stub — no ssh, no sockets; records what the handler asked for. */
function stubSshLink(overrides: Partial<import("./commands.ts").SshLinkOperations> = {}) {
  const calls: string[] = [];
  const ops: import("./commands.ts").SshLinkOperations = {
    list: () => [],
    own: () => [],
    up: async (host, names) => {
      calls.push(`up ${host} ${(names ?? []).join(",")}`.trim());
      return { host, pid: 4242, names: names ?? ["self"], reverseAs: "me", added: names ?? [], remoteNames: ["alpha", "beta"] };
    },
    down: async (ident) => { calls.push(`down ${ident ?? "*"}`); return { torn: [] }; },
    plan: async (host, names) => ({ host, remoteDir: "/remote", names: names ?? [], reverseAs: "me", added: names ?? [] }),
    probe: async (host) => { calls.push(`probe ${host}`); return { dir: "/remote/.pi/xfer", names: ["alpha", "beta"] }; },
    status: () => "up",
    ...overrides,
  };
  return { ops, calls };
}

describe("xfer command: /xfer ssh argument parsing", () => {
  it("list <host> probes instead of complaining about surplus args", async () => {
    const ssh = stubSshLink();
    const h = harness({ sshLink: ssh.ops });
    await h.handler("ssh list pi-xfer");
    assert.equal(h.notifications.length, 1);
    assert.equal(h.notifications[0].type, "info");
    assert.match(h.notifications[0].message, /alpha/);
    assert.match(h.notifications[0].message, /beta/);
    assert.deepEqual(ssh.calls, ["probe pi-xfer"]);
  });

  it("in <host> <name...> passes the remote names, not the host, as names", async () => {
    const ssh = stubSshLink();
    const h = harness({ sshLink: ssh.ops });
    await h.handler("ssh in pi-xfer alpha beta");
    assert.equal(h.notifications[0].type, "info");
    assert.deepEqual(ssh.calls, ["up pi-xfer alpha,beta"]);
  });

  it("refreshes the completion cache from the probe it already paid for", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xfer-ssh-refresh-"));
    const ssh = stubSshLink();
    const h = harness({ sshLink: ssh.ops, xferDir: dir });
    const { cachedRemoteNames } = await import("./link/ssh-hosts.ts");
    assert.deepEqual(cachedRemoteNames(dir, "pi-xfer"), [], "nothing cached yet");

    await h.handler("ssh list pi-xfer");
    assert.deepEqual(cachedRemoteNames(dir, "pi-xfer"), ["alpha", "beta"], "list refreshed the cache");
  });

  it("refreshes the cache on `in` too, without a second ssh round trip", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xfer-ssh-refresh-"));
    const ssh = stubSshLink();
    const h = harness({ sshLink: ssh.ops, xferDir: dir });
    const { cachedRemoteNames } = await import("./link/ssh-hosts.ts");

    await h.handler("ssh in pi-xfer");
    assert.deepEqual(cachedRemoteNames(dir, "pi-xfer"), ["alpha", "beta"], "in refreshed the cache");
    assert.deepEqual(ssh.calls, ["up pi-xfer"], "exactly one up call, no extra probe");
  });

  it("in without names lets the link layer keep the existing set", async () => {
    const ssh = stubSshLink();
    const h = harness({ sshLink: ssh.ops });
    await h.handler("ssh in pi-xfer");
    assert.deepEqual(ssh.calls, ["up pi-xfer"], "no names forwarded, so nothing is added");
  });

  it("there is no out subcommand any more", async () => {
    const ssh = stubSshLink();
    const h = harness({ sshLink: ssh.ops });
    await h.handler("ssh out pi-xfer");
    assert.equal(h.notifications[0].type, "error");
    assert.match(h.notifications[0].message, /Usage: \/xfer ssh in/);
    assert.deepEqual(ssh.calls, []);
  });

  it("status reports imports and the reverse name, and marks other processes' Links", async () => {
    const ssh = stubSshLink({
      list: () => [
        { host: "pi-nas", pid: 11, owner: process.pid, names: ["alpha", "beta"], reverseAs: "mac-xfer" },
        { host: "other", pid: 22, owner: 999999, names: ["gamma"], reverseAs: "self" },
      ],
      own: () => [{ host: "pi-nas", pid: 11, owner: process.pid, names: ["alpha", "beta"], reverseAs: "mac-xfer" }],
    });
    const h = harness({ sshLink: ssh.ops });
    await h.handler("ssh status");
    const text = h.notifications[0].message;
    assert.match(text, /imports alpha, beta/);
    assert.match(text, /appear there as "mac-xfer"/);
    assert.match(text, /foreign/);
    assert.deepEqual(ssh.calls, []);
  });

  it("down with a host is scoped to that host", async () => {
    const ssh = stubSshLink();
    const h = harness({ sshLink: ssh.ops });
    await h.handler("ssh down pi-xfer");
    assert.deepEqual(ssh.calls, ["down pi-xfer"]);
  });

  it("bare down tears down every Link this pi owns", async () => {
    const ssh = stubSshLink({
      own: () => [{ host: "pi-nas", pid: 11, owner: process.pid, names: ["alpha"], reverseAs: "self" }],
    });
    const h = harness({ sshLink: ssh.ops });
    await h.handler("ssh down");
    assert.deepEqual(ssh.calls, ["down *"]);
  });

  it("bare down says so instead of calling down when nothing is owned", async () => {
    const ssh = stubSshLink();
    const h = harness({ sshLink: ssh.ops });
    await h.handler("ssh down");
    assert.match(h.notifications[0].message, /nothing to tear down/);
    assert.deepEqual(ssh.calls, []);
  });
});

describe("xfer command: /xfer ssh completion", () => {
  it("offers subcommands at the first token", () => {
    const h = harness({ sshLink: stubSshLink().ops });
    const items = h.completions("ssh ");
    assert.ok(items && items.some(i => i.label === "in"));
    assert.ok(items && items.some(i => i.label === "status"));
  });

  it("offers ssh config host aliases for a host slot", async () => {
    const { parseSshConfigHosts } = await import("./link/ssh-hosts.ts");
    assert.deepEqual(parseSshConfigHosts("Host pi-nas\nHost mac-mini"), ["pi-nas", "mac-mini"]);
    const h = harness({ sshLink: stubSshLink().ops });
    // Whatever ~/.ssh/config holds, the shape must be "ssh <sub> <host>".
    for (const item of h.completions("ssh in ") ?? []) {
      assert.match(item.value, /^ssh in \S+$/);
    }
  });

  it("offers cached remote names for in, and points at list when empty", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xfer-ssh-comp-"));
    const { rememberRemoteNames } = await import("./link/ssh-hosts.ts");
    rememberRemoteNames(dir, "pi-nas", ["alpha", "beta"]);
    const h = harness({ sshLink: stubSshLink().ops, xferDir: dir });

    const items = h.completions("ssh in pi-nas ") ?? [];
    assert.deepEqual(items.map(i => i.value), ["ssh in pi-nas alpha", "ssh in pi-nas beta"]);

    const none = h.completions("ssh in unknown-host ") ?? [];
    assert.equal(none.length, 1);
    // Either the background probe is already in flight or it is waiting to be
    // asked — both are actionable, and neither invents names.
    assert.match(none[0].label, /probe|probing/);
    assert.match(none[0].label, /unknown-host/);
  });

  it("offers no subcommand named out", () => {
    const h = harness({ sshLink: stubSshLink().ops });
    const items = h.completions("ssh ") ?? [];
    assert.ok(!items.some(i => i.label === "out"));
  });
});

/** Session-viewer tier stub — records the pipeline order the command drives. */
function stubSessionViewer(options: {
  tempPath?: string;
  outputPath?: string;
  generateError?: Error;
  sweepError?: Error;
} = {}): { ops: import("./commands.ts").SessionViewerOperations; calls: string[] } {
  const calls: string[] = [];
  const tempPath = options.tempPath ?? "/tmp/xfer-session-4242-abcdef.html";
  const ops: import("./commands.ts").SessionViewerOperations = {
    sweepOldSnapshots: async () => {
      calls.push("sweep");
      if (options.sweepError) throw options.sweepError;
    },
    tempSnapshotPath: () => {
      calls.push("temp");
      return tempPath;
    },
    generateSnapshot: async (opts) => {
      calls.push(`generate:${opts.sessionFile}:${opts.outputPath}`);
      if (options.generateError) throw options.generateError;
      return { outputPath: options.outputPath ?? tempPath };
    },
    openInBrowser: async (file) => {
      calls.push(`open:${file}`);
    },
  };
  return { ops, calls };
}

describe("xfer command: /xfer view session", () => {
  it("refuses when the session has no file on disk", async () => {
    const viewer = stubSessionViewer();
    const h = harness({ sessionViewer: viewer.ops });
    await h.handler("view session");
    assert.deepEqual(viewer.calls, []);
    assert.equal(h.notifications[0]?.type, "error");
    assert.match(h.notifications[0]!.message, /no active session file/);
  });

  it("sweeps, renders to the temp path, opens the result and reports it", async () => {
    const sessionFile = path.join(tmpDir, "session-a.jsonl");
    fs.writeFileSync(sessionFile, "");
    const viewer = stubSessionViewer({ outputPath: "/tmp/generated.html" });
    const h = harness({ sessionViewer: viewer.ops, sessionFile });
    await h.handler("view session");
    assert.deepEqual(viewer.calls, [
      "sweep",
      "temp",
      `generate:${sessionFile}:/tmp/xfer-session-4242-abcdef.html`,
      "open:/tmp/generated.html",
    ]);
    assert.equal(h.notifications[0]?.type, "info");
    assert.match(h.notifications[0]!.message, /\/tmp\/generated\.html/);
  });

  it("treats a failing sweep as non-fatal", async () => {
    const sessionFile = path.join(tmpDir, "session-b.jsonl");
    fs.writeFileSync(sessionFile, "");
    const viewer = stubSessionViewer({ sweepError: new Error("tmpdir unreadable") });
    const h = harness({ sessionViewer: viewer.ops, sessionFile });
    await h.handler("view session");
    assert.ok(viewer.calls.some((call) => call.startsWith("open:")));
    assert.equal(h.notifications[0]?.type, "info");
  });

  it("reports a generation failure instead of opening the browser", async () => {
    const sessionFile = path.join(tmpDir, "session-c.jsonl");
    fs.writeFileSync(sessionFile, "");
    const viewer = stubSessionViewer({ generateError: new Error("render exploded") });
    const h = harness({ sessionViewer: viewer.ops, sessionFile });
    await h.handler("view session");
    assert.ok(!viewer.calls.some((call) => call.startsWith("open:")));
    assert.equal(h.notifications[0]?.type, "error");
    assert.match(h.notifications[0]!.message, /render exploded/);
  });
});

/** `/xfer view picker` stub — records what the command handed the browser tier. */
function stubViewPicker(
  options: {
    injected?: boolean;
    error?: Error;
    endpointError?: Error;
    endpoint?: string;
  } = {},
): {
  ops: import("./commands.ts").ViewPickerOperations;
  endpointCalls: Array<{ mcpConfigPath?: string }>;
  injectCalls: Array<import("./view/cdp-browser.ts").ConnectAndInjectOptions>;
} {
  const endpointCalls: Array<{ mcpConfigPath?: string }> = [];
  const injectCalls: Array<import("./view/cdp-browser.ts").ConnectAndInjectOptions> = [];
  return {
    endpointCalls,
    injectCalls,
    ops: {
      resolveEndpoint: (resolveOptions = {}) => {
        endpointCalls.push(resolveOptions);
        if (options.endpointError) throw options.endpointError;
        const endpoint = options.endpoint ?? "http://127.0.0.1:9222";
        return { endpoint, source: "mcp-config", serverName: "chrome-devtools", configPath: "/repo/.pi/mcp.json" };
      },
      connectAndInject: async (injectOptions) => {
        injectCalls.push(injectOptions);
        if (options.error) throw options.error;
        return {
          injected: options.injected ?? true,
          targetId: "TAB-1",
          wsEndpoint: "ws://127.0.0.1:9222/devtools/page/TAB-1",
          cdpHttpEndpoint: injectOptions.cdpHttpEndpoint,
        };
      },
    },
  };
}

describe("xfer command: /xfer view picker", () => {
  it("resolves the MCP browser, then injects with the broker's port", async () => {
    const picker = stubViewPicker();
    const h = harness({ viewPicker: picker.ops, brokerManager: stubBrokerManager() });
    await h.handler("view picker https://example.test/app");
    assert.deepEqual(picker.endpointCalls, [{}]);
    assert.deepEqual(picker.injectCalls, [
      {
        cdpHttpEndpoint: "http://127.0.0.1:9222",
        url: "https://example.test/app",
        brokerUrl: "ws://127.0.0.1:4719",
      },
    ]);
    assert.equal(h.notifications[0]?.type, "info");
    assert.match(h.notifications[0]!.message, /Picker injected/);
    assert.match(h.notifications[0]!.message, /browser http:\/\/127\.0\.0\.1:9222/);
    assert.match(h.notifications[0]!.message, /tab TAB-1/);
    assert.match(h.notifications[0]!.message, /auto-link pre-authorised for https:\/\/example\.test/);
  });

  it("accepts --mcp-config in both spellings and passes the path through", async () => {
    const picker = stubViewPicker();
    const h = harness({ viewPicker: picker.ops, brokerManager: stubBrokerManager() });

    await h.handler("view picker https://example.test/ --mcp-config ./custom/mcp.json");
    assert.deepEqual(picker.endpointCalls.at(-1), { mcpConfigPath: "./custom/mcp.json" });

    await h.handler("view picker https://example.test/ --mcp-config=./other.json");
    assert.deepEqual(picker.endpointCalls.at(-1), { mcpConfigPath: "./other.json" });
  });

  it("rejects a malformed picker option list", async () => {
    const picker = stubViewPicker();
    const h = harness({ viewPicker: picker.ops, brokerManager: stubBrokerManager() });

    await h.handler("view picker https://example.test/ --mcp-config");
    assert.match(h.notifications[0]!.message, /--mcp-config needs a path/);

    h.notifications.length = 0;
    await h.handler("view picker https://example.test/ --bogus");
    assert.match(h.notifications[0]!.message, /unknown option --bogus/);

    h.notifications.length = 0;
    await h.handler("view picker https://example.test/ https://example.test/other");
    assert.match(h.notifications[0]!.message, /give exactly one URL/);

    assert.deepEqual(picker.endpointCalls, []);
    assert.deepEqual(picker.injectCalls, []);
  });

  it("warns when the tab opened but the injection never reported in", async () => {
    const picker = stubViewPicker({ injected: false });
    const h = harness({ viewPicker: picker.ops, brokerManager: stubBrokerManager() });
    await h.handler("view picker http://localhost:3000/");
    assert.equal(h.notifications[0]?.type, "error");
    assert.match(h.notifications[0]!.message, /did not report in/);
  });

  it("refuses when the chrome-devtools MCP browser cannot be located", async () => {
    const picker = stubViewPicker({
      endpointError: new Error(
        "chrome-devtools MCP not configured with a --browser-url this command can use — either add " +
          "--browser-url to the server args in .pi/mcp.json or set XFER_CDP_ENDPOINT, then retry; " +
          "also make sure the MCP server is running (it owns the browser).",
      ),
    });
    const broker = stubBrokerManager();
    const h = harness({ viewPicker: picker.ops, brokerManager: broker });
    await h.handler("view picker https://example.test/");
    assert.deepEqual(picker.injectCalls, []);
    assert.equal(h.notifications[0]?.type, "error");
    assert.match(h.notifications[0]!.message, /chrome-devtools MCP not configured with a --browser-url/);
    assert.match(h.notifications[0]!.message, /XFER_CDP_ENDPOINT/);
    assert.ok(!broker.calls.includes("probe"), "the endpoint must be resolved before the broker probe");
  });

  it("refuses to inject without a running broker", async () => {
    const picker = stubViewPicker();
    const h = harness({
      viewPicker: picker.ops,
      brokerManager: stubBrokerManager({ probe: async () => null }),
    });
    await h.handler("view picker https://example.test/");
    assert.deepEqual(picker.injectCalls, []);
    assert.equal(h.notifications[0]?.type, "error");
    assert.match(h.notifications[0]!.message, /broker is not running/);
    assert.match(h.notifications[0]!.message, /\/xfer broker start/);
  });

  it("validates the URL before touching the endpoint or the broker", async () => {
    const picker = stubViewPicker();
    const broker = stubBrokerManager();
    const h = harness({ viewPicker: picker.ops, brokerManager: broker });

    await h.handler("view picker");
    assert.match(h.notifications[0]!.message, /Usage: \/xfer view picker <url>/);

    await h.handler("view picker not a url");
    assert.match(h.notifications[0]!.message, /Usage: \/xfer view picker <url>/);

    h.notifications.length = 0;
    await h.handler("view picker file:///etc/passwd");
    assert.match(h.notifications[0]!.message, /http\(s\) only, got file:/);

    h.notifications.length = 0;
    await h.handler("view picker ftp://example.test/");
    assert.match(h.notifications[0]!.message, /http\(s\) only, got ftp:/);

    assert.deepEqual(picker.endpointCalls, []);
    assert.deepEqual(picker.injectCalls, []);
    assert.ok(!broker.calls.includes("probe"), "validation must precede the broker probe");
  });

  it("surfaces an injection failure as an error notification", async () => {
    const picker = stubViewPicker({ error: new Error("No CDP endpoint answered at http://127.0.0.1:9222/json/version") });
    const h = harness({ viewPicker: picker.ops, brokerManager: stubBrokerManager() });
    await h.handler("view picker https://example.test/");
    assert.equal(h.notifications[0]?.type, "error");
    assert.match(h.notifications[0]!.message, /No CDP endpoint answered/);
  });

  it("completes the view group and rejects unknown view subcommands", async () => {
    const h = harness({ viewPicker: stubViewPicker().ops });
    assert.deepEqual((h.completions("view ") ?? []).map((i) => i.value), ["view session", "view picker"]);
    assert.deepEqual((h.completions("view p") ?? []).map((i) => i.value), ["view picker"]);
    assert.equal((h.completions("view") ?? [])[0]?.value, "view");

    await h.handler("view nope");
    assert.equal(h.notifications[0]?.type, "error");
    assert.match(h.notifications[0]!.message, /Usage: \/xfer view session/);
  });

  it("prints the view help when no subcommand is given", async () => {
    const h = harness({ viewPicker: stubViewPicker().ops });
    await h.handler("view");
    assert.equal(h.notifications[0]?.type, "info");
    assert.match(h.notifications[0]!.message, /view picker <url>/);
  });
});
