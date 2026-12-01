/**
 * open.test.ts — the browser opener is fire-and-forget: it resolves on spawn,
 * unrefs the child, and never waits for the browser to exit. spawn is stubbed,
 * so no browser is launched and no platform tool is required.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { openInBrowser, openerFor, type OpenerChild, type OpenerSpawnOptions } from "./open.ts";

interface Stub {
  calls: { command: string; args: string[]; options: OpenerSpawnOptions }[];
  unrefs: number;
}

function stubSpawn(mode: "spawn" | "error"): { deps: { spawn: (command: string, args: string[], options: OpenerSpawnOptions) => OpenerChild }; state: Stub } {
  const state: Stub = { calls: [], unrefs: 0 };
  const deps = {
    spawn: (command: string, args: string[], options: OpenerSpawnOptions): OpenerChild => {
      state.calls.push({ command, args, options });
      const listeners = new Map<string, (...args: unknown[]) => void>();
      const child: OpenerChild = {
        once: (event: string, listener: (...args: unknown[]) => void) => {
          listeners.set(event, listener);
          if (event === mode) queueMicrotask(() => listener(new Error("boom")));
          return child;
        },
        unref: () => {
          state.unrefs += 1;
        },
      };
      return child;
    },
  };
  return { deps, state };
}

describe("openerFor", () => {
  it("maps platforms to their opener", () => {
    assert.deepEqual(openerFor("darwin"), { command: "open", args: [] });
    assert.deepEqual(openerFor("linux"), { command: "xdg-open", args: [] });
    assert.deepEqual(openerFor("win32"), { command: "cmd", args: ["/c", "start", ""] });
  });
});

describe("openInBrowser", () => {
  it("spawns the opener detached, unrefs it, and resolves on spawn", async () => {
    const { deps, state } = stubSpawn("spawn");
    await openInBrowser("/tmp/xfer-session-20260101-000000-abcdef.html", deps);

    assert.equal(state.calls.length, 1);
    const call = state.calls[0]!;
    assert.equal(call.command, openerFor(process.platform).command);
    assert.deepEqual(call.args, [...openerFor(process.platform).args, "/tmp/xfer-session-20260101-000000-abcdef.html"]);
    assert.deepEqual(call.options, { detached: true, stdio: "ignore" });
    assert.equal(state.unrefs, 1);
  });

  it("rejects when the opener cannot be spawned", async () => {
    const { deps } = stubSpawn("error");
    await assert.rejects(openInBrowser("/tmp/snapshot.html", deps), /boom/);
  });

  it("does not wait for the child to exit", async () => {
    const { deps, state } = stubSpawn("spawn");
    const done = openInBrowser("/tmp/snapshot.html", deps);
    await done;
    assert.equal(state.unrefs, 1);
  });
});
