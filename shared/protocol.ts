/**
 * Wire protocol between phone, relay and display.
 *
 * - Orientation samples are binary (hot path, ~60 Hz): 24 bytes
 *     [0]  uint8   kind = 1
 *     [4]  float32 w, x, y, z
 *     [20] uint32  low 32 bits of capture time in server-clock ms
 *   (Server-clock ms mod 2³², which is plenty for latency deltas.)
 * - Everything else is small JSON text frames.
 */
import type { Quat } from './quat.js';

export const ORIENTATION_KIND = 1;
export const ORIENTATION_BYTES = 24;

export function encodeOrientation(q: Quat, serverTimeMs: number, buf = new ArrayBuffer(ORIENTATION_BYTES)): ArrayBuffer {
  const v = new DataView(buf);
  v.setUint8(0, ORIENTATION_KIND);
  v.setFloat32(4, q.w, true);
  v.setFloat32(8, q.x, true);
  v.setFloat32(12, q.y, true);
  v.setFloat32(16, q.z, true);
  v.setUint32(20, Math.floor(serverTimeMs) >>> 0, true);
  return buf;
}

export interface OrientationSample {
  q: Quat;
  /** Low 32 bits of capture time in server-clock ms. */
  t32: number;
}

export function decodeOrientation(data: ArrayBuffer | ArrayBufferView): OrientationSample | null {
  const v = ArrayBuffer.isView(data)
    ? new DataView(data.buffer, data.byteOffset, data.byteLength)
    : new DataView(data);
  if (v.byteLength < ORIENTATION_BYTES || v.getUint8(0) !== ORIENTATION_KIND) return null;
  return {
    q: { w: v.getFloat32(4, true), x: v.getFloat32(8, true), y: v.getFloat32(12, true), z: v.getFloat32(16, true) },
    t32: v.getUint32(20, true),
  };
}

/** Age in ms of a sample stamped with t32, given current server-clock ms. Handles wraparound. */
export function sampleAge(nowServerMs: number, t32: number): number {
  const now32 = Math.floor(nowServerMs) >>> 0;
  return ((now32 - t32) | 0); // signed 32-bit difference
}

export type Role = 'display' | 'phone';
export type Mode = 'drive' | 'orbit';

/** JSON control messages. */
export type ControlMsg =
  // client → server: clock sync / heartbeat
  | { t: 'ping'; c: number }
  // server → client
  | { t: 'pong'; c: number; s: number }
  | { t: 'peer'; role: Role; connected: boolean }
  | { t: 'error'; message: string }
  // phone → display (forwarded)
  | { t: 'params'; radius: number; mode: Mode }
  | { t: 'recenter' }
  | { t: 'source'; source: string };

export function parseControl(text: string): ControlMsg | null {
  try {
    const m = JSON.parse(text);
    return m && typeof m.t === 'string' ? (m as ControlMsg) : null;
  } catch {
    return null;
  }
}

/** Unambiguous alphabet for room codes (no 0/O/1/I/L). */
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export function makeRoomCode(len = 4, rand: () => number = Math.random): string {
  let s = '';
  for (let i = 0; i < len; i++) s += ALPHABET[Math.floor(rand() * ALPHABET.length)];
  return s;
}

export function isValidRoomCode(code: unknown): code is string {
  return typeof code === 'string' && /^[A-Z0-9]{3,12}$/.test(code);
}
