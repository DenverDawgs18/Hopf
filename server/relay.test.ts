import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import { createRelay, type Relay } from './relay.js';
import { decodeOrientation, encodeOrientation } from '../shared/protocol.js';

let server: Server;
let relay: Relay;
let base: string;

beforeAll(async () => {
  relay = createRelay(() => {});
  server = createServer();
  server.on('upgrade', (req, socket, head) => relay.handleUpgrade(req, socket, head));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws`;
});

afterAll(() => {
  relay.close();
  server.close();
});

function open(role: string, room: string) {
  const ws = new WebSocket(`${base}?role=${role}&room=${room}`);
  const msgs: unknown[] = [];
  ws.on('message', (d, bin) => msgs.push(bin ? decodeOrientation(new Uint8Array(d as Buffer)) : JSON.parse(d.toString())));
  return { ws, msgs, ready: new Promise((r) => ws.once('open', r)) };
}

const until = async (fn: () => boolean, ms = 2000) => {
  const t = Date.now();
  while (!fn()) {
    if (Date.now() - t > ms) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe('relay', () => {
  it('pairs display and phone, forwards orientation, answers pings, reports disconnects', async () => {
    const d = open('display', 'TEST');
    await d.ready;
    await until(() => d.msgs.length > 0);
    expect(d.msgs[0]).toEqual({ t: 'peer', role: 'phone', connected: false });
    expect(relay.listRooms()[0].code).toBe('TEST');

    const p = open('phone', 'TEST');
    await p.ready;
    await until(() => d.msgs.some((m) => (m as { connected?: boolean }).connected === true));
    await until(() => p.msgs.length > 0);
    expect(p.msgs[0]).toEqual({ t: 'peer', role: 'display', connected: true });

    p.ws.send(encodeOrientation({ w: 1, x: 0, y: 0, z: 0 }, 42));
    p.ws.send(JSON.stringify({ t: 'params', radius: 0.5, mode: 'orbit' }));
    await until(() => d.msgs.length >= 4);
    expect(d.msgs[2]).toEqual({ q: { w: 1, x: 0, y: 0, z: 0 }, t32: 42 });
    expect(d.msgs[3]).toEqual({ t: 'params', radius: 0.5, mode: 'orbit' });

    p.ws.send(JSON.stringify({ t: 'ping', c: 7 }));
    await until(() => p.msgs.some((m) => (m as { t: string }).t === 'pong'));

    // Display traffic is not forwarded to the phone.
    const before = p.msgs.length;
    d.ws.send(encodeOrientation({ w: 1, x: 0, y: 0, z: 0 }, 1));
    await new Promise((r) => setTimeout(r, 50));
    expect(p.msgs.length).toBe(before);

    p.ws.close();
    await until(() => d.msgs.some((m) => (m as { connected?: boolean }).connected === false && (m as { role?: string }).role === 'phone' && d.msgs.indexOf(m) > 1));
    d.ws.close();
  });

  it('rejects bad room codes', async () => {
    const ws = new WebSocket(`${base}?role=phone&room=x`);
    const code = await new Promise<number>((r) => ws.on('close', (c) => r(c)));
    expect(code).toBe(4000);
  });
});
