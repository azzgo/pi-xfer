/**
 * cdp-ws.ts — the CLIENT half of the repo's hand-rolled RFC 6455 subset, used
 * to talk to Chrome's DevTools endpoint (`/xfer view picker`).
 *
 * `src/broker/ws-server.ts` is the server half (unmasked server frames, masked
 * client frames); this file adds the client side plus the CDP request/response
 * bookkeeping that `Page.addScriptToEvaluateOnNewDocument` needs. No `ws` npm
 * package — the repo carries no runtime dependencies.
 *
 * Scope, matching the server: ws:// only (CDP is loopback by definition), text
 * frames, a pong reply to every server ping, no fragmentation, no extensions.
 * The shared decoder refuses payloads above MAX_FRAME_BYTES, so the same budget
 * the broker applies also bounds what a CDP reply may carry.
 */
import * as crypto from "node:crypto";
import * as net from "node:net";
import {
  acceptKey,
  decodeFrame,
  OPCODE_CLOSE,
  OPCODE_PING,
  OPCODE_PONG,
  OPCODE_TEXT,
} from "../broker/ws-server.ts";

/** Per-request deadline; a CDP call that never answers must not hang pi. */
export const CDP_REQUEST_TIMEOUT_MS = 15_000;

/** What the injection pipeline needs from a CDP peer. */
export interface CdpClient {
  request(method: string, params?: Record<string, unknown>, sessionId?: string): Promise<unknown>;
  close(): void;
}

/** Build one client→server frame: FIN set, mask bit set, 4-byte mask key. */
export function encodeClientFrame(opcode: number, payload: Buffer, maskKey: Buffer): Buffer {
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

export interface CdpConnectOptions {
  /** Socket factory seam so tests never open a real connection. */
  connectTimeoutMs?: number;
  requestTimeoutMs?: number;
  connect?: (host: string, port: number) => net.Socket;
}

interface PendingRequest {
  method: string;
  timer: NodeJS.Timeout;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

/** Split the HTTP upgrade response from any frame bytes that followed it. */
function splitHandshake(raw: Buffer): { head: string; rest: Buffer } {
  const marker = Buffer.from("\r\n\r\n");
  const index = raw.indexOf(marker);
  if (index < 0) throw new Error("incomplete CDP websocket handshake");
  return {
    head: raw.subarray(0, index + marker.length).toString("utf-8"),
    rest: raw.subarray(index + marker.length),
  };
}

function checkHandshake(head: string, expectedAccept: string): void {
  const statusLine = head.split("\r\n")[0] ?? "";
  if (!/^HTTP\/1\.1 101\b/.test(statusLine)) {
    throw new Error(`CDP websocket handshake refused: ${statusLine || "(empty status line)"}`);
  }
  const acceptHeader = head
    .split("\r\n")
    .find((line) => line.toLowerCase().startsWith("sec-websocket-accept:"));
  const accept = acceptHeader?.slice(acceptHeader.indexOf(":") + 1).trim() ?? "";
  if (accept !== expectedAccept) {
    throw new Error(`CDP websocket handshake carried an unexpected accept value: ${accept}`);
  }
}

class CdpSocket implements CdpClient {
  private nextId = 1;
  private buffer = Buffer.alloc(0);
  private closed = false;
  private readonly pending = new Map<number, PendingRequest>();
  private readonly socket: net.Socket;
  private readonly requestTimeoutMs: number;

  constructor(socket: net.Socket, requestTimeoutMs: number, leftover: Buffer) {
    this.socket = socket;
    this.requestTimeoutMs = requestTimeoutMs;
    socket.on("data", (chunk: Buffer) => this.feed(chunk));
    socket.on("error", (error: Error) => this.teardown(error));
    socket.on("close", () => this.teardown(new Error("CDP websocket closed")));
    if (leftover.length > 0) this.feed(leftover);
  }

  request(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error(`CDP websocket already closed (${method})`));
    const id = this.nextId++;
    const message: Record<string, unknown> = { id, method, params };
    if (sessionId !== undefined) message.sessionId = sessionId;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method} timed out after ${this.requestTimeoutMs}ms`));
      }, this.requestTimeoutMs);
      if (typeof timer.unref === "function") timer.unref();
      this.pending.set(id, { method, timer, resolve, reject });
      this.socket.write(
        encodeClientFrame(OPCODE_TEXT, Buffer.from(JSON.stringify(message), "utf-8"), crypto.randomBytes(4)),
      );
    });
  }

  close(): void {
    this.teardown(new Error("CDP websocket closed by caller"));
    this.socket.destroy();
  }

  private feed(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      const frame = this.takeFrame();
      if (!frame) return;
      this.handleFrame(frame.opcode, frame.payload);
      if (this.closed) return;
    }
  }

  /** Pop one complete frame, or undefined while the buffer is still short. */
  private takeFrame(): { opcode: number; payload: Buffer } | undefined {
    const buf = this.buffer;
    if (buf.length < 2) return undefined;
    const len7 = buf[1]! & 0x7f;
    const headerLength = len7 === 126 ? 4 : len7 === 127 ? 10 : 2;
    if (buf.length < headerLength) return undefined;
    const payloadLength =
      len7 === 126 ? buf.readUInt16BE(2) : len7 === 127 ? buf.readUInt32BE(6) : len7;
    const masked = (buf[1]! & 0x80) !== 0;
    const frameLength = headerLength + (masked ? 4 : 0) + payloadLength;
    if (buf.length < frameLength) return undefined;
    let decoded;
    try {
      decoded = decodeFrame(buf.subarray(0, frameLength));
    } catch (error) {
      this.teardown(error instanceof Error ? error : new Error(String(error)));
      return undefined;
    }
    this.buffer = buf.subarray(frameLength);
    return { opcode: decoded.opcode, payload: decoded.payload };
  }

  private handleFrame(opcode: number, payload: Buffer): void {
    if (opcode === OPCODE_TEXT) {
      this.handleText(payload.toString("utf-8"));
      return;
    }
    if (opcode === OPCODE_PING) {
      this.socket.write(encodeClientFrame(OPCODE_PONG, payload, crypto.randomBytes(4)));
      return;
    }
    if (opcode === OPCODE_CLOSE) {
      this.teardown(new Error("CDP websocket closed by peer"));
    }
  }

  private handleText(text: string): void {
    let message: unknown;
    try {
      message = JSON.parse(text);
    } catch {
      return;
    }
    if (typeof message !== "object" || message === null) return;
    const { id, error, result } = message as { id?: number; error?: unknown; result?: unknown };
    if (typeof id !== "number") return;
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    clearTimeout(pending.timer);
    if (error === undefined) {
      pending.resolve(result);
      return;
    }
    const described =
      typeof error === "object" && error !== null && "message" in error
        ? String((error as { message: unknown }).message)
        : JSON.stringify(error);
    pending.reject(new Error(`CDP ${pending.method} failed: ${described}`));
  }

  private teardown(error: Error): void {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }
}

/**
 * Open a CDP websocket. `endpoint` is the `webSocketDebuggerUrl` shape Chrome
 * writes into `DevToolsActivePort` — `ws://127.0.0.1:<port>/devtools/browser/<id>`.
 */
export async function connectCdp(endpoint: string, options: CdpConnectOptions = {}): Promise<CdpClient> {
  const parsed = new URL(endpoint);
  if (parsed.protocol !== "ws:") throw new Error(`CDP endpoint must be ws://, got ${parsed.protocol}`);
  const port = Number.parseInt(parsed.port, 10);
  if (!Number.isInteger(port) || port <= 0) throw new Error(`CDP endpoint has no port: ${endpoint}`);
  const connectTimeoutMs = options.connectTimeoutMs ?? 5_000;
  const requestTimeoutMs = options.requestTimeoutMs ?? CDP_REQUEST_TIMEOUT_MS;
  const openSocket = options.connect ?? ((host: string, p: number) => net.connect({ host, port: p }));
  const socket = openSocket(parsed.hostname, port);

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`CDP websocket connect timed out after ${connectTimeoutMs}ms (${endpoint})`));
    }, connectTimeoutMs);
    if (typeof timer.unref === "function") timer.unref();
    socket.once("connect", () => {
      clearTimeout(timer);
      resolve();
    });
    socket.once("error", (error: Error) => {
      clearTimeout(timer);
      reject(error);
    });
  });

  const key = crypto.randomBytes(16).toString("base64");
  const pathAndQuery = `${parsed.pathname}${parsed.search}` || "/";
  socket.write(
    `GET ${pathAndQuery} HTTP/1.1\r\n` +
      `Host: ${parsed.hostname}:${port}\r\n` +
      "Upgrade: websocket\r\n" +
      "Connection: Upgrade\r\n" +
      `Sec-WebSocket-Key: ${key}\r\n` +
      "Sec-WebSocket-Version: 13\r\n\r\n",
  );

  const { head, rest } = await new Promise<{ head: string; rest: Buffer }>((resolve, reject) => {
    let raw = Buffer.alloc(0);
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`CDP websocket handshake timed out after ${connectTimeoutMs}ms (${endpoint})`));
    }, connectTimeoutMs);
    if (typeof timer.unref === "function") timer.unref();
    const onData = (chunk: Buffer) => {
      raw = Buffer.concat([raw, chunk]);
      if (raw.indexOf("\r\n\r\n") < 0) return;
      clearTimeout(timer);
      socket.off("data", onData);
      try {
        resolve(splitHandshake(raw));
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    };
    socket.on("data", onData);
    socket.once("error", (error: Error) => {
      clearTimeout(timer);
      reject(error);
    });
  });

  try {
    checkHandshake(head, acceptKey(key));
  } catch (error) {
    socket.destroy();
    throw error;
  }
  return new CdpSocket(socket, requestTimeoutMs, rest);
}
