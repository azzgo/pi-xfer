/**
 * cdp-ws.test.ts — the CLIENT half of the repo's RFC 6455 subset, exercised
 * against the repo's own server half (src/broker/ws-server.ts) over a real
 * loopback socket. No browser, no CDP, no network beyond 127.0.0.1.
 */
import assert from "node:assert/strict";
import { once } from "node:events";
import * as http from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { afterEach, describe, it } from "node:test";
import {
  acceptKey,
  attachWsServer,
  decodeFrame,
  encodeFrame,
  OPCODE_PING,
  OPCODE_PONG,
  OPCODE_TEXT,
  type WsConnection,
} from "../broker/ws-server.ts";
import { connectCdp, encodeClientFrame } from "./cdp-ws.ts";

const servers: http.Server[] = [];
/** Upgraded sockets outlive the HTTP server's own connection tracking. */
const upgraded: Socket[] = [];

/** Register a test server and every socket it upgrades, for unconditional teardown. */
function track(server: http.Server): http.Server {
  servers.push(server);
  server.on("upgrade", (_request, socket) => {
    upgraded.push(socket);
  });
  return server;
}

afterEach(() => {
  for (const socket of upgraded.splice(0)) socket.destroy();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});

/** Start a loopback WS server; `onMessage` sees the decoded client frames. */
async function startServer(
  onMessage: (connection: WsConnection, message: unknown) => void,
): Promise<{ endpoint: string; port: number; connections: WsConnection[] }> {
  const server = http.createServer();
  const connections: WsConnection[] = [];
  attachWsServer(server, {
    onConnection: (connection) => connections.push(connection),
    onMessage,
    pingIntervalMs: 60_000,
  });
  track(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as AddressInfo).port;
  return { endpoint: `ws://127.0.0.1:${port}/ws`, port, connections };
}

describe("cdp-ws: client framing", () => {
  it("masks client frames and carries 7-, 16- and 64-bit lengths", () => {
    const maskKey = Buffer.from([0x01, 0x02, 0x03, 0x04]);
    const short = encodeClientFrame(OPCODE_TEXT, Buffer.from("hi"), maskKey);
    assert.equal(short[0], 0x80 | OPCODE_TEXT);
    assert.equal(short[1], 0x80 | 2);
    assert.deepEqual(short.subarray(2, 6), maskKey);
    assert.deepEqual(short.subarray(6), Buffer.from([0x68 ^ 0x01, 0x69 ^ 0x02]));

    const medium = encodeClientFrame(OPCODE_TEXT, Buffer.alloc(200, 0x41), maskKey);
    assert.equal(medium[1], 0x80 | 126);
    assert.equal(medium.readUInt16BE(2), 200);

    const large = encodeClientFrame(OPCODE_TEXT, Buffer.alloc(70_000, 0x41), maskKey);
    assert.equal(large[1], 0x80 | 127);
    assert.equal(large.readUInt32BE(6), 70_000);
    assert.equal(large.length, 10 + 4 + 70_000);
  });
});

describe("cdp-ws: against the broker's server half", () => {
  it("performs the handshake and resolves a CDP reply by request id", async () => {
    const seen: unknown[] = [];
    const { endpoint } = await startServer((connection, message) => {
      seen.push(message);
      const { id, method } = message as { id: number; method: string };
      connection.send({ id, result: { echoed: method } });
    });
    const client = await connectCdp(endpoint);
    try {
      const reply = (await client.request("Target.getTargets", { filter: [] })) as { echoed: string };
      assert.equal(reply.echoed, "Target.getTargets");
      assert.deepEqual(seen, [{ id: 1, method: "Target.getTargets", params: { filter: [] } }]);
    } finally {
      client.close();
    }
  });

  it("passes a sessionId through and surfaces a CDP-level error", async () => {
    const { endpoint } = await startServer((connection, message) => {
      const { id, method, sessionId } = message as { id: number; method: string; sessionId?: string };
      if (method === "Page.addScriptToEvaluateOnNewDocument") {
        assert.equal(sessionId, "SESSION-1");
        connection.send({ id, error: { code: -32601, message: "method not found" } });
        return;
      }
      connection.send({ id, result: {} });
    });
    const client = await connectCdp(endpoint);
    try {
      await assert.rejects(
        client.request("Page.addScriptToEvaluateOnNewDocument", { source: "x" }, "SESSION-1"),
        /CDP Page\.addScriptToEvaluateOnNewDocument failed: method not found/,
      );
    } finally {
      client.close();
    }
  });

  it("answers a server ping with a masked pong", async () => {
    const server = http.createServer();
    track(server);
    const pongPayload = new Promise<number>((resolve) => {
      server.on("upgrade", (request, socket) => {
        const key = String(request.headers["sec-websocket-key"] ?? "");
        socket.write(
          "HTTP/1.1 101 Switching Protocols\r\n" +
            "Upgrade: websocket\r\n" +
            "Connection: Upgrade\r\n" +
            `Sec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`,
        );
        socket.write(encodeFrame(OPCODE_PING, Buffer.from("keepalive")));
        socket.on("data", (chunk) => {
          const frame = decodeFrame(chunk);
          if (frame.opcode === OPCODE_PONG) resolve(frame.payload.length);
        });
      });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const port = (server.address() as AddressInfo).port;
    const client = await connectCdp(`ws://127.0.0.1:${port}/devtools/browser/x`);
    try {
      assert.equal(await pongPayload, "keepalive".length);
    } finally {
      client.close();
    }
  });

  it("rejects when the handshake is not an upgrade", async () => {
    const server = http.createServer((_request, response) => {
      response.writeHead(400).end("nope");
    });
    servers.push(server);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const port = (server.address() as AddressInfo).port;
    await assert.rejects(connectCdp(`ws://127.0.0.1:${port}/ws`), /handshake refused|socket hang up|ECONNRESET/);
  });

  it("refuses a non-ws endpoint and a missing port", async () => {
    await assert.rejects(connectCdp("http://127.0.0.1:9222/devtools/browser/x"), /must be ws:\/\//);
    await assert.rejects(connectCdp("ws://127.0.0.1/devtools/browser/x"), /has no port/);
  });
});
