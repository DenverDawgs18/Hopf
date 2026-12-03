import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import QRCode from 'qrcode';
import { decodeOrientation, isValidRoomCode, makeRoomCode, sampleAge, type Mode } from '../../shared/protocol';
import { conj, copy, fromAxisAngle, identity, mul, normalize, type Quat } from '../../shared/quat';
import { RelaySocket, type ConnStatus } from '../net/socket';
import { createWorld } from '../worlds';
import type { WorldParams } from '../worlds/World';
import { QuatSmoother } from './smoother';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const params = new URLSearchParams(location.search);

// ── Room code: stable across reloads of this tab so a paired phone reconnects ──
function getRoom(): string {
  const fromUrl = params.get('room')?.toUpperCase();
  if (fromUrl && isValidRoomCode(fromUrl)) return fromUrl;
  try {
    const saved = sessionStorage.getItem('hopf-room');
    if (saved && isValidRoomCode(saved)) return saved;
  } catch { /* storage blocked */ }
  const code = makeRoomCode(4);
  try { sessionStorage.setItem('hopf-room', code); } catch { /* ignore */ }
  return code;
}
const room = getRoom();
$('roomCode').textContent = room;

// ── Renderer, scene, post ──────────────────────────────────────────────────
const canvas = $<HTMLCanvasElement>('gl');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight, false);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x05060a);
const camera = new THREE.PerspectiveCamera(40, window.innerWidth / window.innerHeight, 0.05, 200);
const CAM_DIST = 6.2;
camera.position.set(0, 0, CAM_DIST);

// Faint star dust for depth.
{
  const n = 1400;
  const pos = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const r = 25 + Math.random() * 50;
    const u = Math.random() * 2 - 1, a = Math.random() * Math.PI * 2;
    const s = Math.sqrt(1 - u * u);
    pos.set([r * s * Math.cos(a), r * s * Math.sin(a), r * u], i * 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  scene.add(new THREE.Points(g, new THREE.PointsMaterial({ color: 0x6f7ca8, size: 0.09, sizeAttenuation: true, transparent: true, opacity: 0.55, depthWrite: false })));
}

const BLOOM = 0.55;
const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
const composer = new EffectComposer(renderer, rt);
composer.setPixelRatio(renderer.getPixelRatio());
composer.setSize(window.innerWidth, window.innerHeight);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(window.innerWidth, window.innerHeight), BLOOM, 0.45, 0.32);
composer.addPass(bloom);
composer.addPass(new OutputPass());

const world = createWorld(params.get('world'));
world.init({ scene, camera, renderer });
$('caption').textContent = world.caption;

function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  composer.setSize(w, h);
  bloom.resolution.set(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);

// ── Network state ────────────────────────────────────────────────────────────
const phoneQ: Quat = identity();
let connStatus: ConnStatus = 'connecting';
let phonePresent = false;
let haveSample = false;
let lastSampleAt = 0;
let msgCount = 0;
let msgRate = 0;
let latency = NaN;
let latencyJitter = 0;
let phoneSource = '';
let mode: Mode = 'drive';
const controls: Record<string, number> = { radius: 0.35 };

const smoother = new QuatSmoother();
const tauParam = Number(params.get('tau'));
if (tauParam >= 0 && params.has('tau')) smoother.tau = tauParam;

function phoneLive(): boolean {
  return phonePresent && haveSample && performance.now() - lastSampleAt < 3000;
}

const sock = new RelaySocket('display', room, {
  status(s) {
    connStatus = s;
    if (s !== 'open') phonePresent = false;
    renderStatus();
  },
  control(m) {
    switch (m.t) {
      case 'peer':
        if (m.role === 'phone') {
          phonePresent = m.connected;
          if (!m.connected) haveSample = false;
          smoother.glide();
          renderStatus();
        }
        break;
      case 'params':
        controls.radius = Math.max(0.02, Math.min(1.5, Number(m.radius) || 0.35));
        setMode(m.mode === 'orbit' ? 'orbit' : 'drive');
        break;
      case 'source':
        phoneSource = m.source;
        break;
      case 'recenter':
        flash = 1;
        smoother.glide(0.35);
        break;
    }
  },
  binary(data) {
    const s = decodeOrientation(data);
    if (!s) return;
    copy(phoneQ, s.q);
    normalize(phoneQ);
    if (!haveSample) smoother.glide();
    haveSample = true;
    lastSampleAt = performance.now();
    msgCount++;
    const age = sampleAge(sock.serverNow(), s.t32);
    if (age > -1000 && age < 10000) {
      if (isNaN(latency)) latency = age;
      latencyJitter = latencyJitter * 0.95 + Math.abs(age - latency) * 0.05;
      latency = latency * 0.9 + age * 0.1;
    }
  },
});

setInterval(() => {
  msgRate = msgCount;
  msgCount = 0;
}, 1000);

// ── Status pill + QR ─────────────────────────────────────────────────────────
function renderStatus() {
  const dot = $('status').querySelector('.dot')!;
  const label = $('status').querySelector('.label')!;
  let kind = 'warn', text = '';
  if (connStatus !== 'open') {
    kind = connStatus === 'closed' ? 'bad' : 'warn';
    text = connStatus === 'closed' ? 'Room opened in another tab' : connStatus === 'connecting' ? 'Connecting…' : 'Reconnecting to server…';
  } else if (phonePresent) {
    kind = 'ok';
    text = `Phone connected · ${room}`;
  } else {
    kind = 'warn';
    text = `Waiting for phone · ${room}`;
  }
  dot.className = `dot ${kind}`;
  label.textContent = text;
  $('qr').classList.toggle('away', phonePresent && connStatus === 'open');
}
renderStatus();

async function setupQr() {
  let base = location.origin;
  try {
    const cfg = (await fetch('/api/config').then((r) => r.json())) as { publicUrl: string | null };
    if (cfg.publicUrl) base = cfg.publicUrl;
  } catch { /* use origin */ }
  const url = `${base}/phone?room=${room}`;
  const img = $<HTMLImageElement>('qrImg');
  img.src = await QRCode.toDataURL(url, { margin: 1, width: 296, color: { dark: '#e8ebf5', light: '#05060a' }, errorCorrectionLevel: 'M' });
  $('qrUrl').textContent = url.replace(/^https?:\/\//, '');
  // Clicking the QR opens the controller in a tab with the drag pad (handy for testing).
  $<HTMLAnchorElement>('qrLink').href = `${url}&sim`;
  // Phones only expose motion sensors on HTTPS pages.
  $('qrWarn').classList.toggle('hidden', base.startsWith('https:'));
  return base;
}
let qrBase = location.origin;
setupQr().then((b) => (qrBase = b));
// The tunnel URL may appear after the page loads; refresh the QR a few times.
let qrTries = 0;
const qrTimer = setInterval(() => {
  if (++qrTries > 30 || qrBase.startsWith('https:')) return clearInterval(qrTimer);
  setupQr().then((b) => (qrBase = b));
}, 2000);

// ── Mouse drag: manual control when no phone (also handy for testing) ───────
const manualQ: Quat = identity();
let manualUntil = 0;
{
  let last: { x: number; y: number } | null = null;
  canvas.addEventListener('pointerdown', (e) => {
    last = { x: e.clientX, y: e.clientY };
    canvas.setPointerCapture(e.pointerId);
    if (performance.now() > manualUntil) copy(manualQ, smoother.current);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!last) return;
    const dx = e.clientX - last.x, dy = e.clientY - last.y;
    last = { x: e.clientX, y: e.clientY };
    mul(fromAxisAngle(0, 1, 0, dx * 0.006), manualQ, manualQ);
    mul(fromAxisAngle(1, 0, 0, dy * 0.006), manualQ, manualQ);
    normalize(manualQ);
    manualUntil = performance.now() + 5000;
  });
  const up = () => (last = null);
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);
}

// ── Idle motion: a slow wander on S³ so the screen never looks dead ─────────
function idleQ(t: number, out: Quat): Quat {
  const a = mul(fromAxisAngle(0, 1, 0, 0.75 * Math.sin(t * 0.13)), fromAxisAngle(1, 0, 0, 0.9 * Math.sin(t * 0.097 + 1.3)));
  return normalize(mul(a, fromAxisAngle(0, 0, 1, 1.2 * Math.sin(t * 0.071 + 2.1)), out));
}

// ── Modes ───────────────────────────────────────────────────────────────────
const driveQ: Quat = identity(); // what the world sees
const orbitRef: Quat = identity(); // q at the moment orbit mode was entered
const camQ = new THREE.Quaternion();
const camTarget = new THREE.Quaternion();
function setMode(m: Mode) {
  if (m === mode) return;
  if (m === 'orbit') copy(orbitRef, smoother.current);
  else smoother.glide(0.5);
  mode = m;
}

// ── Keys ────────────────────────────────────────────────────────────────────
const debugEl = $('debug');
let debugOn = params.has('debug');
debugEl.classList.toggle('hidden', !debugOn);
window.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k === 'd') {
    debugOn = !debugOn;
    debugEl.classList.toggle('hidden', !debugOn);
  } else if (k === 'f') {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen?.().catch(() => {});
  } else if (k === '[') {
    smoother.tau = Math.max(0, +(smoother.tau - 0.01).toFixed(3));
  } else if (k === ']') {
    smoother.tau = Math.min(0.5, +(smoother.tau + 0.01).toFixed(3));
  } else if (k === 'm') {
    setMode(mode === 'drive' ? 'orbit' : 'drive');
  }
});
setTimeout(() => $('hint').classList.add('gone'), 8000);

// ── Frame loop ──────────────────────────────────────────────────────────────
let flash = 0;
let last = performance.now();
const start = last;
let fps = 60;
const idle = identity();
const tmp = identity();
const worldParams: WorldParams = { time: 0, connected: false, controls };

function frame(now: number) {
  const dt = Math.min(0.1, Math.max(0.0001, (now - last) / 1000));
  last = now;
  fps = fps * 0.95 + (1 / dt) * 0.05;
  const t = (now - start) / 1000;

  const live = phoneLive();
  if (live) smoother.setTarget(phoneQ);
  else if (now < manualUntil) smoother.setTarget(manualQ);
  else smoother.setTarget(idleQ(t, idle));
  const q = smoother.update(dt);

  if (mode === 'drive' || !live) {
    copy(driveQ, q);
    camTarget.identity();
  } else {
    // Orbit: rotation since entering orbit mode (phone frame) spins the camera.
    mul(conj(orbitRef), q, tmp);
    camTarget.set(tmp.x, tmp.y, tmp.z, tmp.w);
  }
  camQ.slerp(camTarget, 1 - Math.exp(-dt / (mode === 'orbit' ? Math.max(0.001, smoother.tau) : 0.25)));
  camera.position.set(0, 0, CAM_DIST).applyQuaternion(camQ);
  camera.quaternion.copy(camQ);

  worldParams.time = t;
  worldParams.connected = live || now < manualUntil;
  world.update(driveQ, dt, worldParams);

  flash *= Math.exp(-dt / 0.25);
  bloom.strength = BLOOM + flash * 0.6;

  composer.render(dt);
  world.renderOverlay?.(renderer, renderer.domElement.width, renderer.domElement.height);

  if (debugOn && Math.floor(now / 250) !== Math.floor((now - dt * 1000) / 250)) renderDebug(q);
  requestAnimationFrame(frame);
}

function f(x: number) {
  return (x >= 0 ? ' ' : '-') + Math.abs(x).toFixed(4);
}

function renderDebug(q: Quat) {
  const live = phoneLive();
  const lines = [
    `room      ${room}   server ${connStatus}   phone ${phonePresent ? 'yes' : 'no'}${phoneSource ? ` (${phoneSource})` : ''}`,
    `raw q     w${f(phoneQ.w)} x${f(phoneQ.x)} y${f(phoneQ.y)} z${f(phoneQ.z)}`,
    `smooth q  w${f(q.w)} x${f(q.x)} y${f(q.y)} z${f(q.z)}`,
    `rate      ${msgRate} msg/s`,
    `latency   ${isNaN(latency) || !live ? '—' : `${latency.toFixed(1)} ms ± ${latencyJitter.toFixed(1)}`}   rtt ${isFinite(sock.rtt) ? sock.rtt.toFixed(1) : '—'} ms`,
    `smoothing τ = ${(smoother.tau * 1000).toFixed(0)} ms   ([ / ] to adjust)`,
    `mode      ${mode}${live ? '' : ' (idle)'}   fps ${fps.toFixed(0)}`,
    ...(world.debugInfo?.() ?? []),
  ];
  debugEl.textContent = lines.join('\n');
}

requestAnimationFrame(frame);

// Expose a tiny hook for automated checks.
(window as unknown as { __hopf: unknown }).__hopf = {
  room,
  get fps() { return fps; },
  get msgRate() { return msgRate; },
  get phonePresent() { return phonePresent; },
};
