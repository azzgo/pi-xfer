/**
 * overlay-wire.test.ts — the injected overlay is a string, so its half of the
 * contract is checked textually; its other half is checked against the REAL
 * broker. The second part spawns a live BrokerManager (daemon/broker-main.ts
 * bundle, dist/broker.cjs) on an ephemeral loopback port with an isolated
 * os.tmpdir() xfer dir, then replays the overlay's exact frame sequence
 * (hello → targets.list → annotation.submit) over a raw RFC 6455 socket, the
 * same harness broker-delivery.test.ts uses.
 *
 * Why both halves: the script cannot be executed here (no jsdom), and a
 * textual assertion cannot prove the broker accepts the frames the script
 * builds. Together they catch drift in either direction — a frame the script
 * sends but the broker rejects, and a field the broker stops rendering.
 *
 * Hermetic: xfer dir, session socket and handoff docs all live in a tmpdir;
 * the daemon binds 127.0.0.1 on port 0 and is stopped in afterEach.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import { BrokerManager } from "../broker/broker-manager.ts";
import { decodeFrame, OPCODE_TEXT, type DecodedFrame } from "../broker/ws-server.ts";
import { overlayScript } from "./overlay.ts";

// ---------- the overlay source ----------

const SESSION_ID = "testsession";
const script = (): string => overlayScript({ sessionId: SESSION_ID });

/** The scaffold the overlay sends when the note is empty (its own literal). */
function defaultPromptOf(source: string): string {
  const match = /var DEFAULT_PROMPT = '((?:[^'\\]|\\.)*)';/.exec(source);
  assert.ok(match, "overlay should declare DEFAULT_PROMPT");
  return match[1]!;
}

// ---------- harness: isolated xfer dir + live broker ----------

const tmpDirs: string[] = [];
const managers: BrokerManager[] = [];
const socketServers: net.Server[] = [];
const docFiles: string[] = [];

function freshXferDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xfer-overlay-wire-"));
  tmpDirs.push(dir);
  return dir;
}

async function startBroker(): Promise<{ manager: BrokerManager; xferDir: string; port: number }> {
  const xferDir = freshXferDir();
  const manager = new BrokerManager({ xferDir, port: 0 });
  managers.push(manager);
  await manager.start();
  const info = await manager.probe();
  assert.ok(info !== null, "broker should be reachable after start()");
  return { manager, xferDir, port: info.port };
}

afterEach(async () => {
  for (const server of socketServers.splice(0)) {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  for (const manager of managers.splice(0)) {
    try {
      await manager.stop();
    } catch {
      /* best effort — the daemon may already be gone */
    }
  }
  for (const doc of docFiles.splice(0)) {
    try {
      fs.unlinkSync(doc);
    } catch {
      /* already gone */
    }
  }
  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- fake session socket (receives xfer-notify, acks it) ----------

async function fakeSession(xferDir: string, name: string): Promise<void> {
  const server = net.createServer((sock) => {
    let buffer = "";
    sock.on("data", (chunk: Buffer) => {
      buffer += chunk.toString();
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
        if (!line.trim()) continue;
        let msg: unknown;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        const record = msg as Record<string, unknown>;
        if (record && typeof record.msg_id === "string") {
          sock.write(`${JSON.stringify({ type: "ack", msg_id: record.msg_id })}\n`);
        }
      }
    });
    sock.on("error", () => {});
  });
  socketServers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(path.join(xferDir, `${name}.sock`), () => {
      server.off("error", reject);
      resolve();
    });
  });
}

// ---------- raw-socket WS client (test-built masked frames) ----------

const MASK_KEY = Buffer.from([0x12, 0x34, 0x56, 0x78]);
const RFC_SAMPLE_KEY = "dGhlIHNhbXBsZSBub25jZQ==";

function maskedFrame(opcode: number, payload: Buffer, maskKey: Buffer): Buffer {
  const first = 0x80 | opcode;
  let header: Buffer;
  if (payload.length < 126) {
    header = Buffer.from([first, 0x80 | payload.length]);
  } else if (payload.length <= 0xffff) {
    header = Buffer.alloc(4);
    header[0] = first;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = first;
    header[1] = 0x80 | 127;
    header.writeUInt32BE(0, 2);
    header.writeUInt32BE(payload.length, 6);
  }
  const masked = Buffer.allocUnsafe(payload.length);
  for (let i = 0; i < payload.length; i++) masked[i] = payload[i]! ^ maskKey[i & 3]!;
  return Buffer.concat([header, maskKey, masked]);
}

function readHttpResponse(socket: net.Socket, timeoutMs = 2_000): Promise<string> {
  return new Promise((resolve, reject) => {
    let raw = "";
    const timer = setTimeout(() => {
      socket.off("data", onData);
      reject(new Error(`no HTTP response within ${timeoutMs}ms; got: ${JSON.stringify(raw)}`));
    }, timeoutMs);
    const onData = (chunk: Buffer) => {
      raw += chunk.toString("utf-8");
      const end = raw.indexOf("\r\n\r\n");
      if (end < 0) return;
      clearTimeout(timer);
      socket.off("data", onData);
      resolve(raw.slice(0, end + 4));
    };
    socket.on("data", onData);
  });
}

class RawWs {
  private readonly socket: net.Socket;
  private buffer = Buffer.alloc(0);
  private readonly queue: DecodedFrame[] = [];
  private readonly waiters: Array<(frame: DecodedFrame) => void> = [];

  private constructor(socket: net.Socket) {
    this.socket = socket;
    socket.on("data", (chunk: Buffer) => this.feed(chunk));
    socket.on("error", () => socket.destroy());
  }

  /** RFC 6455 upgrade against /ws; asserts the 101 response. */
  static async connect(port: number): Promise<RawWs> {
    const socket = net.connect({ host: "127.0.0.1", port });
    await new Promise<void>((resolve, reject) => {
      socket.once("error", reject);
      socket.once("connect", () => {
        socket.off("error", reject);
        resolve();
      });
    });
    socket.write(
      `GET /ws HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\n` +
        `Connection: Upgrade\r\nSec-WebSocket-Key: ${RFC_SAMPLE_KEY}\r\n` +
        "Sec-WebSocket-Version: 13\r\n\r\n",
    );
    const handshake = await readHttpResponse(socket);
    assert.match(handshake, /^HTTP\/1\.1 101 Switching Protocols\r\n/);
    return new RawWs(socket);
  }

  send(frame: Record<string, unknown>): void {
    this.socket.write(maskedFrame(OPCODE_TEXT, Buffer.from(JSON.stringify(frame), "utf-8"), MASK_KEY));
  }

  next(timeoutMs = 4_000): Promise<DecodedFrame> {
    const queued = this.queue.shift();
    if (queued) return Promise.resolve(queued);
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        const index = this.waiters.indexOf(waiter);
        if (index >= 0) this.waiters.splice(index, 1);
        reject(new Error(`no frame within ${timeoutMs}ms`));
      }, timeoutMs);
      const waiter = (frame: DecodedFrame) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(frame);
      };
      this.waiters.push(waiter);
    });
  }

  destroy(): void {
    this.socket.destroy();
  }

  private feed(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length >= 2) {
      const masked = (this.buffer[1]! & 0x80) !== 0;
      const len7 = this.buffer[1]! & 0x7f;
      if (len7 === 126 && this.buffer.length < 4) return;
      if (len7 === 127 && this.buffer.length < 10) return;
      const payloadLength =
        len7 === 126 ? this.buffer.readUInt16BE(2) : len7 === 127 ? this.buffer.readUInt32BE(6) : len7;
      const headerLength = len7 < 126 ? 2 : len7 === 126 ? 4 : 10;
      const frameLength = headerLength + (masked ? 4 : 0) + payloadLength;
      if (this.buffer.length < frameLength) return;
      const frame = decodeFrame(this.buffer);
      this.buffer = this.buffer.subarray(frameLength);
      const waiter = this.waiters.shift();
      if (waiter) waiter(frame);
      else this.queue.push(frame);
    }
  }
}

function parseFrame(frame: DecodedFrame): Record<string, unknown> {
  assert.equal(frame.opcode, OPCODE_TEXT);
  return JSON.parse(frame.payload.toString("utf-8")) as Record<string, unknown>;
}

// ---------- frames exactly as the overlay builds them ----------

/** The hello the overlay sends on open (overlay.ts `sock.onopen`). */
function helloFrame(): Record<string, unknown> {
  return {
    v: 0,
    type: "hello",
    client: { ua: "session-viewer", tab: { id: "tab-test01", url: "file:///tmp/session.html", title: "Session" } },
  };
}

function targetsFrame(id: string): Record<string, unknown> {
  return { v: 0, type: "targets.list", id };
}

interface OverlayPick {
  sessionId: string;
  msgId: string;
  excerpt: string;
  note: string;
  selector: string;
  xpath: string;
  textPreview: string;
  rect: { x: number; y: number; w: number; h: number };
}

/** One pick as the overlay's `pickPayload()` shapes it. */
function overlayPick(msgId: string, excerpt: string, note = ""): OverlayPick {
  return {
    sessionId: SESSION_ID,
    msgId,
    excerpt,
    note,
    selector: `#entry-${msgId}`,
    xpath: `//*[@id="entry-${msgId}"]`,
    textPreview: excerpt,
    rect: { x: 12, y: 240, w: 640, h: 88 },
  };
}

/** The submit the overlay's `submit()` sends. */
function submitFrame(id: string, prompt: string, target: string, picks: OverlayPick[]): Record<string, unknown> {
  return {
    v: 0,
    type: "annotation.submit",
    id,
    page: { url: "file:///tmp/session.html", title: "Session", ts: 1_720_000_000_000 },
    picks,
    prompt,
    target: { namespace: "local", name: target },
  };
}

// ---------- tests: script ↔ contract ----------

describe("overlay script ↔ broker contract", () => {
  it("walks the contract frame sequence in order", () => {
    const out = script();
    const order = ["type: 'hello'", "type: 'targets.list'", "type: 'annotation.submit'"].map((needle) => {
      const index = out.indexOf(needle);
      assert.ok(index >= 0, `overlay should send ${needle}`);
      return index;
    });
    assert.deepEqual([...order].sort((a, b) => a - b), order, "hello → targets.list → submission");

    assert.ok(out.includes("frame.type === 'welcome'"), "overlay handles welcome");
    assert.ok(out.includes("frame.type === 'targets.result'"), "overlay handles targets.result");
    assert.ok(out.includes("frame.type === 'ack'"), "overlay handles ack");
    assert.ok(out.includes("frame.type === 'error'"), "overlay handles error");
    assert.ok(out.includes("frame.result.handoff_id"), "ack's handoff_id is read");
  });

  it("bakes the broker port into the loopback URL", () => {
    assert.ok(script().includes("'ws://127.0.0.1:' + brokerPort + '/ws'"), "WS URL is loopback + baked port");
    assert.ok(script().includes("var brokerPort = 4719;"), "default port 4719 is baked in");
    assert.ok(overlayScript({ sessionId: "s", brokerPort: 4719 }).includes("var brokerPort = 4719;"));
    assert.ok(
      overlayScript({ sessionId: "s", brokerPort: 5000 }).includes("var brokerPort = 5000;"),
      "a custom port replaces the default",
    );
    assert.ok(script().includes(`var sessionId = "${SESSION_ID}";`), "sessionId is baked as a JS literal");
  });

  it("composes the prompt: note wins, empty note falls back to the scaffold", () => {
    const out = script();
    const fallback = defaultPromptOf(out);
    assert.match(fallback, /msgId/, "the scaffold must mention msgId");
    assert.match(fallback, /excerpt/, "the scaffold must mention excerpt");
    assert.match(fallback, /pick/i, "the scaffold must mention the picks");
    assert.ok(
      out.includes("var prompt = composePrompt(instruction.value, picks);"),
      "the submit prompt goes through composePrompt with the send-time instruction",
    );
    assert.ok(out.includes("Picked from session "), "the composed prompt carries the coordinates appendix");
    assert.ok(out.includes(".slice(0, 160)"), "appendix excerpts are capped at 160");
  });

  it("sends the {sessionId, msgId, excerpt} pick coordinates", () => {
    const out = script();
    for (const key of ["sessionId: pick.sessionId", "msgId: pick.msgId", "excerpt: pick.excerpt"]) {
      assert.ok(out.includes(key), `pick payload should carry ${key}`);
    }
    assert.ok(out.includes("sessionId: sessionId, msgId: msgId, excerpt: excerpt"), "a pick starts from those three");
    assert.ok(out.includes("note: pick.note || ''"), "the per-pick note is additive on the wire");
    assert.ok(out.includes("picks[i].note = String(box.value || '').trim()"), "the item textarea writes back into the pick");
  });

  it("caps the excerpt at EXCERPT_MAX", () => {
    const out = script();
    assert.ok(out.includes("EXCERPT_MAX = 200"));
    assert.ok(out.includes(".slice(0, EXCERPT_MAX)"), "the excerpt is truncated to the cap");
  });
});

// ---------- tests: interaction semantics (string-level) ----------

describe("overlay interaction contract", () => {
  it("enters pick mode from the fab and leaves it on Escape", () => {
    const out = script();
    assert.ok(out.includes("var pickMode = false;"), "the snapshot loads in browsing mode");
    assert.ok(out.includes("function setPickMode(on)"));
    assert.ok(out.includes("document.body.style.cursor = pickMode ? 'crosshair' : '';"), "pick mode is a crosshair cursor");
    assert.ok(out.includes("setPickMode(!pickMode)"), "a fab click toggles pick mode");
    assert.ok(out.includes("pick mode \\u2014 click messages to pick, Esc to exit"), "the mode hint explains the exit");
    assert.ok(out.includes("modeHint.classList.toggle('on', pickMode);"), "the hint lives only while picking");
  });

  it("keeps the panel on the fab's right-click and hover fan-out", () => {
    const out = script();
    assert.ok(
      out.includes("window.addEventListener('contextmenu', function (event) {"),
      "contextmenu is a capture-phase shortcut",
    );
    assert.ok(out.includes("if (event.target !== fab && !fab.contains(event.target)) return;"));
    assert.ok(out.includes("setOpen(!open)"), "right-click toggles the panel");
    assert.ok(out.includes("fanOut.id = 'xfs-fanout';"));
    assert.ok(out.includes('id="xfs-row-panel"'), "the fan-out offers the panel");
    assert.ok(out.includes('id="xfs-fanpicks"'), "and the pick count");
    assert.ok(out.includes("fanPicks.textContent = String(picks.length);"));
  });

  it("separates pick from mark: a picked entry opens its note card", () => {
    const out = script();
    assert.ok(out.includes("function pickEntry(entry)"));
    assert.ok(
      out.includes("if (isPicked(entry)) { openNoteCard(msgIdOf(entry)); return; }"),
      "a second click marks instead of unpicking",
    );
    assert.ok(out.includes("function openNoteCard(msgId)"));
    assert.ok(out.includes("noteCard.id = 'xfs-note';"));
    assert.ok(out.includes("noteText.value = pick.note || '';"));
    assert.ok(
      out.includes("pick.note = String(noteText.value || '').trim();"),
      "the card writes its note back into the same pick",
    );
    assert.ok(out.includes("noteRemove.onclick = function () {"), "the card can remove its pick");
    assert.ok(
      out.includes("if (noteId && !pickByMsgId(noteId)) closeNoteCard();"),
      "only one card is open at a time",
    );
  });

  it("keeps the delivery frames untouched by the mode work", () => {
    const out = script();
    assert.ok(out.includes("type: 'hello'"));
    assert.ok(out.includes("type: 'targets.list'"));
    assert.ok(out.includes("type: 'annotation.submit'"));
    assert.ok(out.includes("note: pick.note || ''"));
    assert.ok(out.includes("composePrompt(instruction.value, picks)"));
  });
});

// ---------- tests: the real broker ----------

describe("overlay frames against the real broker (loopback)", () => {
  it("hello → welcome, targets.list → targets.result array", async () => {
    const { xferDir, port } = await startBroker();
    await fakeSession(xferDir, "alpha");
    const ws = await RawWs.connect(port);

    ws.send(helloFrame());
    const welcome = parseFrame(await ws.next());
    assert.equal(welcome.v, 0);
    assert.equal(welcome.type, "welcome");

    ws.send(targetsFrame("t1"));
    const result = parseFrame(await ws.next());
    assert.equal(result.v, 0);
    assert.equal(result.type, "targets.result");
    assert.equal(result.id, "t1");
    assert.ok(Array.isArray(result.targets), "targets is an array");
    assert.ok(
      (result.targets as Array<{ name?: unknown }>).some((target) => target.name === "alpha"),
      `targets should list the fake session, got ${JSON.stringify(result.targets)}`,
    );
    ws.destroy();
  });

  it("annotation.submit → ack{handoff_id, doc}; the doc carries the prompt and the pick coordinates", async () => {
    const { xferDir, port } = await startBroker();
    await fakeSession(xferDir, "alpha");
    const ws = await RawWs.connect(port);

    ws.send(helloFrame());
    assert.equal(parseFrame(await ws.next()).type, "welcome");

    ws.send(targetsFrame("t1"));
    assert.equal(parseFrame(await ws.next()).type, "targets.result");

    const source = script();
    const prompt = defaultPromptOf(source);
    const excerpt = "the deploy ran but the cache never invalidated";
    const picks = [overlayPick("m-abc123", excerpt)];
    ws.send(submitFrame("s1", prompt, "alpha", picks));

    const ack = parseFrame(await ws.next());
    assert.equal(ack.v, 0);
    assert.equal(ack.type, "ack");
    assert.equal(ack.id, "s1");
    const result = ack.result as { handoff_id?: unknown; doc?: unknown };
    assert.equal(typeof result.handoff_id, "string");
    assert.match(result.handoff_id as string, /^m[0-9a-z]+$/);
    assert.equal(typeof result.doc, "string");
    const doc = result.doc as string;
    docFiles.push(doc);

    const content = fs.readFileSync(doc, "utf-8");
    assert.ok(content.includes(prompt), "doc renders the composed prompt verbatim");
    assert.ok(content.includes("## Annotations"), "doc carries the annotations section");
    // Pick coordinates as the broker renders them: the msgId rides the
    // selector/xpath, the excerpt rides `text`.
    assert.ok(content.includes(`#entry-m-abc123`), "doc names the pick's msgId");
    assert.ok(content.includes(`//*[@id="entry-m-abc123"]`), "doc carries the pick's xpath");
    assert.ok(content.includes(excerpt), "doc carries the excerpt");
    assert.ok(content.includes("rect: x=12 y=240 w=640 h=88"), "doc carries the pick's rect");
    assert.ok(content.includes(`handoff_id: ${result.handoff_id}`), "doc names its handoff_id");
    assert.ok(content.includes("from: web-picker"), "doc records the browser sender");

    const stat = fs.statSync(doc);
    assert.equal(stat.mode & 0o777, 0o600, "handoff doc is owner-only");
    ws.destroy();
  });

  it("annotation.submit with per-pick notes → each note rides its own pick section, not the prompt", async () => {
    const { xferDir, port } = await startBroker();
    await fakeSession(xferDir, "alpha");
    const ws = await RawWs.connect(port);
    ws.send(helloFrame());
    assert.equal(parseFrame(await ws.next()).type, "welcome");

    const source = script();
    const pickNote = "focus on the cache invalidation line";
    const prompt = defaultPromptOf(source);
    ws.send(submitFrame("s3", prompt, "alpha", [overlayPick("m-ghi789", "deploy output", pickNote)]));
    const ack = parseFrame(await ws.next());
    assert.equal(ack.type, "ack");
    const doc = (ack.result as { doc: string }).doc;
    docFiles.push(doc);

    const content = fs.readFileSync(doc, "utf-8");
    assert.ok(content.includes(`- note: ${pickNote}`), "the doc renders the pick's own note");
    assert.equal(prompt.includes(pickNote), false, "per-pick notes stay out of the prompt");
    ws.destroy();
  });

  it("annotation.submit with a note → the doc renders that note instead of the scaffold", async () => {
    const { xferDir, port } = await startBroker();
    await fakeSession(xferDir, "alpha");
    const ws = await RawWs.connect(port);
    ws.send(helloFrame());
    assert.equal(parseFrame(await ws.next()).type, "welcome");

    const note = "focus on the second pick only";
    ws.send(submitFrame("s2", note, "alpha", [overlayPick("m-def456", "second message body")]));
    const ack = parseFrame(await ws.next());
    assert.equal(ack.type, "ack");
    const doc = (ack.result as { doc: string }).doc;
    docFiles.push(doc);

    const content = fs.readFileSync(doc, "utf-8");
    assert.ok(content.includes(note), "doc carries the note");
    assert.equal(content.includes(defaultPromptOf(script())), false, "the scaffold is not appended to a note");
    ws.destroy();
  });
});
