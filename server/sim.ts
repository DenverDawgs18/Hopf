/**
 * `npm run sim [ROOM] [URL]` — a fake phone for testing without a device.
 * Joins the given room (or the newest display room on the server) and streams
 * a smooth, wandering orientation at 60 Hz through the real relay, exercising
 * the same binary protocol, clock sync and params messages as the phone page.
 */
import WebSocket from 'ws';
import { encodeOrientation, parseControl } from '../shared/protocol.js';
import { fromAxisAngle, mul, normalize } from '../shared/quat.js';

const args = process.argv.slice(2);
const base = (args.find((a) => /^https?:\/\//.test(a)) ?? `http://localhost:${process.env.PORT ?? 5173}`).replace(/\/$/, '');
let room = args.find((a) => !/^https?:\/\//.test(a))?.toUpperCase();

async function pickRoom(): Promise<string> {
  for (let i = 0; ; i++) {
    try {
      const res = await fetch(`${base}/api/rooms`);
      const rooms = (await res.json()) as { code: string }[];
      if (rooms.length) return rooms[0].code;
    } catch {
      /* server not up yet */
    }
    if (i === 0) console.log(`  Waiting for a display to open at ${base}/ …`);
    await new Promise((r) => setTimeout(r, 1000));
  }
}

async function main() {
  room ??= await pickRoom();
  const wsUrl = `${base.replace(/^http/, 'ws')}/ws?role=phone&room=${room}`;
  console.log(`  Simulated phone → room ${room} (${wsUrl})  — Ctrl+C to stop`);

  let offset = 0; // serverTime − localTime
  let bestRtt = Infinity;
  let ws: WebSocket;
  let timer: NodeJS.Timeout | undefined;
  let ping: NodeJS.Timeout | undefined;

  const connect = () => {
    ws = new WebSocket(wsUrl, { perMessageDeflate: false });
    ws.binaryType = 'arraybuffer';
    ws.on('open', () => {
      console.log('  connected');
      ws.send(JSON.stringify({ t: 'source', source: 'simulator' }));
      ws.send(JSON.stringify({ t: 'params', radius: 0.35, mode: 'drive' }));
      ping = setInterval(() => ws.send(JSON.stringify({ t: 'ping', c: Date.now() })), 1000);
      ws.send(JSON.stringify({ t: 'ping', c: Date.now() }));
      const t0 = Date.now();
      const buf = new ArrayBuffer(24);
      timer = setInterval(() => {
        const t = (Date.now() - t0) / 1000;
        // Wander: yaw sweep + nodding pitch + slow roll, like a hand.
        const q = normalize(
          mul(
            mul(fromAxisAngle(0, 1, 0, 0.9 * Math.sin(t * 0.37)), fromAxisAngle(1, 0, 0, 0.7 * Math.sin(t * 0.53 + 1))),
            fromAxisAngle(0, 0, 1, 1.1 * Math.sin(t * 0.29 + 2)),
          ),
        );
        if (ws.bufferedAmount === 0) ws.send(encodeOrientation(q, Date.now() + offset, buf));
      }, 1000 / 60);
    });
    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      const m = parseControl(data.toString());
      if (m?.t === 'pong') {
        const now = Date.now();
        const rtt = now - m.c;
        if (rtt <= bestRtt * 1.5 || bestRtt === Infinity) {
          bestRtt = Math.min(bestRtt, rtt);
          offset = m.s - (m.c + rtt / 2);
        }
      } else if (m?.t === 'peer') {
        console.log(`  display ${m.connected ? 'connected' : 'disconnected'}`);
      }
    });
    ws.on('close', () => {
      clearInterval(timer);
      clearInterval(ping);
      console.log('  disconnected — retrying in 1 s');
      setTimeout(connect, 1000);
    });
    ws.on('error', () => {});
  };
  connect();
}

main();
