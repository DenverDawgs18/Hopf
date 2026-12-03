import { encodeOrientation, ORIENTATION_BYTES, type Mode } from '../../shared/protocol';
import { copy, fromAxisAngle, identity, mul, normalize, relativeTo, type Quat } from '../../shared/quat';
import { RelaySocket, type ConnStatus } from '../net/socket';
import { requestMotionPermission, startOrientation, type SensorHandle } from './sensors';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const params = new URLSearchParams(location.search);
const room = (params.get('room') ?? '').toUpperCase();
const forceSensor = params.get('sensor');
const forceDrag = params.has('sim') || forceSensor === 'drag';

const statusEl = $('status');
const introNote = $('introNote');
const readout = $('readout');

function setStatus(kind: 'ok' | 'warn' | 'bad', text: string) {
  statusEl.querySelector('.dot')!.className = `dot ${kind}`;
  statusEl.querySelector('.label')!.textContent = text;
}

if (!room) {
  setStatus('bad', 'No room');
  $('start').setAttribute('disabled', '');
  introNote.textContent = 'Open this page by scanning the QR code on the display.';
  introNote.classList.add('warn');
  throw new Error('missing room');
}

if (!window.isSecureContext && !forceDrag) {
  introNote.innerHTML =
    'Motion sensors need <b>HTTPS</b>. Open the tunnel URL from <code>npm run tunnel</code>, or add <code>&amp;sim</code> to drag instead.';
  introNote.classList.add('warn');
}

// ── Connection ──────────────────────────────────────────────────────────────
let displayPresent = false;
let connStatus: ConnStatus = 'connecting';

function renderStatus() {
  if (connStatus === 'closed') return setStatus('bad', 'Another phone took over');
  if (connStatus !== 'open') return setStatus('warn', connStatus === 'connecting' ? 'Connecting…' : 'Reconnecting…');
  if (!displayPresent) return setStatus('warn', `Waiting for display · ${room}`);
  setStatus('ok', `Connected · ${room}`);
}

const sock = new RelaySocket('phone', room, {
  status(s) {
    connStatus = s;
    renderStatus();
    if (s === 'open') {
      sendParams();
      if (source) sock.sendControl({ t: 'source', source });
    }
  },
  control(m) {
    if (m.t === 'peer' && m.role === 'display') {
      displayPresent = m.connected;
      renderStatus();
      if (m.connected) sendParams();
    }
  },
});
renderStatus();

// ── Orientation stream ───────────────────────────────────────────────────────
const raw: Quat = identity(); // latest device→Earth (screen-compensated)
const ref: Quat = identity(); // recenter reference
const rel: Quat = identity(); // q_ref⁻¹ ⊗ q — what we send
let haveRef = false;
let source = '';
const buf = new ArrayBuffer(ORIENTATION_BYTES);
const MIN_INTERVAL = 1000 / 60 - 1; // ~60 Hz cap
let lastSent = 0;
let trailing = 0;
let dirty = false;
let sentCount = 0;

function onOrientation(q: Quat) {
  copy(raw, q);
  if (!haveRef) recenter(false);
  relativeTo(raw, ref, rel);
  dirty = true;
  flush();
}

/** Event-driven send with a 60 Hz cap and a trailing send, never queuing. */
function flush() {
  if (!dirty) return;
  const now = performance.now();
  const wait = MIN_INTERVAL - (now - lastSent);
  if (wait > 0 || sock.bufferedAmount > 0) {
    if (!trailing) trailing = window.setTimeout(() => { trailing = 0; flush(); }, Math.max(4, wait));
    return;
  }
  if (sock.send(encodeOrientation(rel, sock.serverNow(), buf))) {
    lastSent = now;
    dirty = false;
    sentCount++;
  }
}

// Keepalive: re-send the last sample if nothing went out recently (e.g. drag
// mode at rest), so the display keeps treating the phone as live.
setInterval(() => {
  if (started && performance.now() - lastSent > 250) {
    dirty = true;
    flush();
  }
}, 250);

function recenter(haptic = true) {
  copy(ref, raw);
  haveRef = true;
  relativeTo(raw, ref, rel);
  dirty = true;
  flush();
  if (haptic) {
    navigator.vibrate?.(12);
    sock.sendControl({ t: 'recenter' });
  }
}

// ── Controls ─────────────────────────────────────────────────────────────────
let mode: Mode = 'drive';
const radiusInput = $<HTMLInputElement>('radius');
const radiusVal = $('radiusVal');

function sendParams() {
  sock.sendControl({ t: 'params', radius: Number(radiusInput.value), mode });
}

radiusInput.addEventListener('input', () => {
  radiusVal.textContent = Number(radiusInput.value).toFixed(2);
  sendParams();
});

$('mode').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest('button');
  if (!b) return;
  mode = b.dataset.mode as Mode;
  for (const x of $('mode').querySelectorAll('button')) x.classList.toggle('on', x === b);
  navigator.vibrate?.(8);
  sendParams();
});

$('recenter').addEventListener('click', () => recenter(true));

// ── Wake lock: keep the screen on while demoing ──────────────────────────────
let wakeLock: { release(): Promise<void> } | null = null;
async function keepAwake() {
  try {
    const wl = (navigator as unknown as { wakeLock?: { request(t: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock;
    if (wl && document.visibilityState === 'visible') wakeLock = await wl.request('screen');
  } catch {
    /* not supported / denied: fine */
  }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && started) keepAwake();
});

// ── Drag-pad fallback (desktop testing, or no sensors) ───────────────────────
function startDragPad() {
  const pad = $('pad');
  pad.classList.remove('hidden');
  const q = identity();
  let last: { x: number; y: number } | null = null;
  pad.addEventListener('pointerdown', (e) => {
    last = { x: e.clientX, y: e.clientY };
    pad.setPointerCapture(e.pointerId);
  });
  pad.addEventListener('pointermove', (e) => {
    if (!last) return;
    const dx = e.clientX - last.x, dy = e.clientY - last.y;
    last = { x: e.clientX, y: e.clientY };
    const k = 0.008;
    // World-frame (pre-multiplied) rotations feel like a trackball.
    mul(fromAxisAngle(0, 1, 0, dx * k), q, q);
    mul(fromAxisAngle(1, 0, 0, dy * k), q, q);
    normalize(q);
    onOrientation(q);
  });
  const end = () => (last = null);
  pad.addEventListener('pointerup', end);
  pad.addEventListener('pointercancel', end);
  onOrientation(q);
}

// ── Start ────────────────────────────────────────────────────────────────────
let started = false;
let handle: SensorHandle | null = null;

$('start').addEventListener('click', async () => {
  // Must be called synchronously inside the gesture for iOS.
  const perm = forceDrag ? Promise.resolve('not-required' as const) : requestMotionPermission();
  const btn = $<HTMLButtonElement>('start');
  btn.disabled = true;
  btn.textContent = 'Starting…';
  const p = await perm;
  if (p === 'denied') {
    btn.disabled = false;
    btn.textContent = 'Start';
    introNote.innerHTML =
      'Motion access was denied. Close this tab completely, reopen the link and tap <b>Allow</b>. Still nothing? Clear this site\'s data in Safari settings (Website Data) and try again.';
    introNote.classList.add('warn');
    return;
  }

  handle = forceDrag ? null : await startOrientation(onOrientation, forceSensor);
  started = true;
  $('intro').classList.add('hidden');
  $('controls').classList.remove('hidden');
  if (handle) {
    source = handle.kind;
  } else {
    source = 'drag';
    startDragPad();
  }
  $('source').textContent = `source: ${source}`;
  sock.sendControl({ t: 'source', source });
  sendParams();
  keepAwake();
});

// Re-apply screen-orientation compensation implicitly: sensors read screen angle each event.
window.addEventListener('pagehide', () => {
  handle?.stop();
  wakeLock?.release().catch(() => {});
});

// ── Readout (low rate) ──────────────────────────────────────────────────────
let lastCount = 0;
setInterval(() => {
  if (!started) return;
  const hz = sentCount - lastCount;
  lastCount = sentCount;
  readout.textContent = `q = ${rel.w.toFixed(3)} ${rel.x >= 0 ? '+' : '−'} ${Math.abs(rel.x).toFixed(3)}i ${rel.y >= 0 ? '+' : '−'} ${Math.abs(rel.y).toFixed(3)}j ${rel.z >= 0 ? '+' : '−'} ${Math.abs(rel.z).toFixed(3)}k  ·  ${hz} Hz${isFinite(sock.rtt) ? `  ·  rtt ${sock.rtt.toFixed(0)} ms` : ''}`;
}, 1000);
