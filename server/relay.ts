/**
 * WebSocket relay. Rooms are keyed by code; each room holds at most one
 * display and one phone. Phone → display traffic is forwarded verbatim
 * (binary orientation frames and JSON control). The server also answers
 * clock-sync pings and tells each side whether its peer is present.
 */
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, WebSocket, type RawData } from 'ws';
import { isValidRoomCode, parseControl, type ControlMsg, type Role } from '../shared/protocol.js';

interface Room {
  code: string;
  display?: WebSocket;
  phone?: WebSocket;
  createdAt: number;
  lastActive: number;
}

const HEARTBEAT_MS = 5000;

export interface Relay {
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void;
  /** Rooms with a display, newest first (used by the simulator to auto-join). */
  listRooms(): { code: string; display: boolean; phone: boolean; createdAt: number }[];
  close(): void;
}

export function createRelay(log: (msg: string) => void = console.log): Relay {
  const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false });
  const rooms = new Map<string, Room>();
  const alive = new WeakMap<WebSocket, boolean>();

  const send = (ws: WebSocket | undefined, msg: ControlMsg) => {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  };

  wss.on('connection', (ws: WebSocket, req: IncomingMessage) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const role = url.searchParams.get('role') as Role | null;
    const code = (url.searchParams.get('room') ?? '').toUpperCase();
    if ((role !== 'display' && role !== 'phone') || !isValidRoomCode(code)) {
      send(ws, { t: 'error', message: 'bad role or room code' });
      ws.close(4000, 'bad request');
      return;
    }
    // Lower latency for tiny frames.
    (req.socket as { setNoDelay?: (b: boolean) => void }).setNoDelay?.(true);

    let room = rooms.get(code);
    if (!room) {
      room = { code, createdAt: Date.now(), lastActive: Date.now() };
      rooms.set(code, room);
    }
    const r = room;
    const other: Role = role === 'display' ? 'phone' : 'display';

    // A newer connection for the same role replaces the old one (e.g. reload).
    const prev = r[role];
    if (prev && prev !== ws) {
      prev.close(4001, 'replaced');
    }
    r[role] = ws;
    r.lastActive = Date.now();
    log(`[relay] ${role} joined ${code}`);

    send(ws, { t: 'peer', role: other, connected: !!r[other] && r[other]!.readyState === WebSocket.OPEN });
    send(r[other], { t: 'peer', role, connected: true });

    alive.set(ws, true);
    ws.on('pong', () => alive.set(ws, true));

    ws.on('message', (data: RawData, isBinary: boolean) => {
      r.lastActive = Date.now();
      if (!isBinary) {
        const msg = parseControl(data.toString());
        if (msg?.t === 'ping') {
          send(ws, { t: 'pong', c: msg.c, s: Date.now() });
          return;
        }
      }
      // Only the phone's traffic is forwarded (phone → display).
      if (role === 'phone') {
        const target = r.display;
        if (target && target.readyState === WebSocket.OPEN) {
          // Never queue stale orientation frames behind a slow consumer.
          if (isBinary && target.bufferedAmount > 64 * 1024) return;
          target.send(data, { binary: isBinary });
        }
      }
    });

    ws.on('close', () => {
      if (r[role] === ws) {
        r[role] = undefined;
        log(`[relay] ${role} left ${code}`);
        send(r[other], { t: 'peer', role, connected: false });
      }
      if (!r.display && !r.phone) {
        // Keep empty rooms briefly so reconnects land in the same place; GC later.
        r.lastActive = Date.now();
      }
    });
    ws.on('error', () => ws.terminate());
  });

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (alive.get(ws) === false) {
        ws.terminate();
        continue;
      }
      alive.set(ws, false);
      ws.ping();
    }
    const now = Date.now();
    for (const [code, r] of rooms) {
      if (!r.display && !r.phone && now - r.lastActive > 10 * 60_000) rooms.delete(code);
    }
  }, HEARTBEAT_MS);

  return {
    handleUpgrade(req, socket, head) {
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
    },
    listRooms() {
      return [...rooms.values()]
        .filter((r) => r.display)
        .sort((a, b) => b.createdAt - a.createdAt)
        .map((r) => ({ code: r.code, display: !!r.display, phone: !!r.phone, createdAt: r.createdAt }));
    },
    close() {
      clearInterval(heartbeat);
      for (const ws of wss.clients) ws.terminate();
      wss.close();
    },
  };
}
