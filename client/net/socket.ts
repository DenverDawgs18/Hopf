/**
 * Reconnecting WebSocket with status events and NTP-style clock sync against
 * the relay server (so phone and display can share a time base for latency).
 */
import { parseControl, type ControlMsg, type Role } from '../../shared/protocol';

export type ConnStatus = 'connecting' | 'open' | 'reconnecting' | 'closed';

export interface SocketEvents {
  status?: (s: ConnStatus) => void;
  control?: (m: ControlMsg) => void;
  binary?: (data: ArrayBuffer) => void;
}

export class RelaySocket {
  status: ConnStatus = 'connecting';
  /** serverTime ≈ performance.now() + offset */
  private offset = Date.now() - performance.now();
  private bestRtt = Infinity;
  private rttSamples: { rtt: number; off: number; at: number }[] = [];
  private ws: WebSocket | null = null;
  private retry = 0;
  private pingTimer = 0;
  private lastHeard = 0;
  private closedByUser = false;
  private reconnectTimer = 0;

  constructor(
    private role: Role,
    private room: string,
    private on: SocketEvents = {},
  ) {
    this.connect();
    document.addEventListener('visibilitychange', () => {
      // Phones suspend sockets in the background; reconnect immediately on return.
      if (document.visibilityState === 'visible' && this.status !== 'open') this.reconnectNow();
    });
    window.addEventListener('online', () => this.reconnectNow());
  }

  get rtt(): number {
    return this.bestRtt;
  }

  /** Current time on the server's clock (ms since epoch). */
  serverNow(): number {
    return performance.now() + this.offset;
  }

  get bufferedAmount(): number {
    return this.ws?.bufferedAmount ?? 0;
  }

  isOpen(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  send(data: string | ArrayBuffer): boolean {
    if (!this.isOpen()) return false;
    this.ws!.send(data);
    return true;
  }

  sendControl(m: ControlMsg): boolean {
    return this.send(JSON.stringify(m));
  }

  close() {
    this.closedByUser = true;
    clearInterval(this.pingTimer);
    clearTimeout(this.reconnectTimer);
    this.ws?.close();
  }

  private setStatus(s: ConnStatus) {
    if (this.status === s) return;
    this.status = s;
    this.on.status?.(s);
  }

  private reconnectNow() {
    clearTimeout(this.reconnectTimer);
    this.retry = 0;
    if (this.ws && this.ws.readyState <= WebSocket.OPEN) {
      try {
        this.ws.close();
      } catch {
        /* ignore */
      }
    }
    this.connect();
  }

  private connect() {
    if (this.closedByUser) return;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const url = `${proto}://${location.host}/ws?role=${this.role}&room=${encodeURIComponent(this.room)}`;
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    this.setStatus(this.retry === 0 && this.status === 'connecting' ? 'connecting' : 'reconnecting');

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.retry = 0;
      this.lastHeard = performance.now();
      this.setStatus('open');
      // Burst a few pings for a quick initial clock estimate, then 1 Hz.
      this.rttSamples = [];
      this.bestRtt = Infinity;
      for (let i = 0; i < 4; i++) setTimeout(() => this.ping(), i * 120);
      clearInterval(this.pingTimer);
      this.pingTimer = window.setInterval(() => {
        this.ping();
        // Heartbeat: if nothing heard for a while, the socket is dead (common on phones).
        if (performance.now() - this.lastHeard > 5000) ws.close();
      }, 1000);
    };

    ws.onmessage = (ev) => {
      if (this.ws !== ws) return;
      this.lastHeard = performance.now();
      if (typeof ev.data === 'string') {
        const m = parseControl(ev.data);
        if (!m) return;
        if (m.t === 'pong') return this.onPong(m.c, m.s);
        this.on.control?.(m);
      } else {
        this.on.binary?.(ev.data as ArrayBuffer);
      }
    };

    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      clearInterval(this.pingTimer);
      if (this.closedByUser) return this.setStatus('closed');
      if (ev.code === 4001) {
        // Replaced by a newer connection of the same role (another tab took over).
        this.setStatus('closed');
        return;
      }
      this.setStatus('reconnecting');
      const delay = Math.min(4000, 250 * 2 ** this.retry++) * (0.75 + Math.random() * 0.5);
      this.reconnectTimer = window.setTimeout(() => this.connect(), delay);
    };

    ws.onerror = () => {
      /* onclose follows */
    };
  }

  private ping() {
    this.sendControl({ t: 'ping', c: performance.now() });
  }

  private onPong(c: number, s: number) {
    const now = performance.now();
    const rtt = now - c;
    // Offset estimate assuming symmetric paths; trust the lowest-RTT samples.
    const off = s - (c + rtt / 2);
    this.rttSamples.push({ rtt, off, at: now });
    if (this.rttSamples.length > 16) this.rttSamples.shift();
    let best = this.rttSamples[0];
    for (const x of this.rttSamples) if (x.rtt < best.rtt) best = x;
    this.bestRtt = best.rtt;
    this.offset = best.off;
  }
}
