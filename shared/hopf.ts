/**
 * Hopf fibration math. Pure functions, no rendering.
 *
 * A unit quaternion q = a + bi + cj + dk is a point of S³ ⊂ ℂ² via
 *   (z1, z2) = (a + bi, c + di).
 * Hopf map h: S³ → S², h(z1, z2) = (2·z1·conj(z2), |z1|² − |z2|²) ∈ ℂ × ℝ ≅ ℝ³.
 * The fiber over h(z1, z2) is the great circle θ ↦ (e^{iθ} z1, e^{iθ} z2).
 */
import type { Quat } from './quat.js';

export type Vec3 = [number, number, number];
/** A point of ℝ⁴ ⊃ S³ as (x1, x2, x3, x4) = (Re z1, Im z1, Re z2, Im z2). */
export type Vec4 = [number, number, number, number];

export function quatToVec4(q: Quat): Vec4 {
  return [q.w, q.x, q.y, q.z];
}

export function vec4ToQuat(v: Vec4): Quat {
  return { w: v[0], x: v[1], y: v[2], z: v[3] };
}

/** Hopf map S³ → S² ⊂ ℝ³. */
export function hopf(p: Vec4): Vec3 {
  const [a, b, c, d] = p;
  // z1·conj(z2) = (a + bi)(c − di) = (ac + bd) + i(bc − ad)
  return [2 * (a * c + b * d), 2 * (b * c - a * d), a * a + b * b - c * c - d * d];
}

/** Point of the fiber through p at phase θ: (e^{iθ} z1, e^{iθ} z2). */
export function fiberPoint(p: Vec4, theta: number, out: Vec4 = [0, 0, 0, 0]): Vec4 {
  const c = Math.cos(theta), s = Math.sin(theta);
  const [a, b, x, y] = p;
  out[0] = a * c - b * s;
  out[1] = a * s + b * c;
  out[2] = x * c - y * s;
  out[3] = x * s + y * c;
  return out;
}

/**
 * Some point of S³ over a base point n ∈ S² (a section of the Hopf bundle,
 * using two charts so it is well-conditioned everywhere).
 */
export function lift(n: Vec3): Vec4 {
  const [x, y, z] = n;
  if (z > -0.5) {
    // z1 real ≥ 0, z2 = (x − iy) / sqrt(2(1+z))
    const r = Math.sqrt((1 + z) / 2);
    const k = 1 / Math.sqrt(2 * (1 + z));
    return [r, 0, x * k, -y * k];
  }
  // z2 real ≥ 0, z1 = (x + iy) / sqrt(2(1−z))
  const r = Math.sqrt((1 - z) / 2);
  const k = 1 / Math.sqrt(2 * (1 - z));
  return [x * k, y * k, r, 0];
}

/**
 * The point of the fiber through `p` closest to `ref` in ℝ⁴.
 * Used to phase-align neighbouring fibers with the driving quaternion, so
 * markers and vertex indices move continuously as q moves.
 */
export function alignedOnFiber(p: Vec4, ref: Vec4): Vec4 {
  // ⟨e^{iθ}p, ref⟩ = Re(e^{iθ} · s), s = Σ p_k · conj(ref_k) in ℂ²
  const [a, b, c, d] = p;
  const [ra, rb, rc, rd] = ref;
  const sRe = a * ra + b * rb + c * rc + d * rd;
  const sIm = b * ra - a * rb + d * rc - c * rd;
  const theta = -Math.atan2(sIm, sRe);
  return fiberPoint(p, theta);
}

/** Stereographic projection S³ → ℝ³ from the pole (0, 0, 0, 1). */
export function stereographic(p: Vec4, out: Vec3 = [0, 0, 0]): Vec3 {
  const k = 1 / (1 - p[3]);
  out[0] = p[0] * k;
  out[1] = p[1] * k;
  out[2] = p[2] * k;
  return out;
}

/** Inverse stereographic projection ℝ³ → S³ (for tests). */
export function inverseStereographic(v: Vec3): Vec4 {
  const r2 = v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
  const k = 2 / (1 + r2);
  return [v[0] * k, v[1] * k, v[2] * k, (r2 - 1) / (r2 + 1)];
}

/**
 * Derivative with respect to θ of stereographic(fiberPoint(p, θ)) evaluated
 * at x = fiberPoint(p, θ). d/dθ (e^{iθ}z) = i·e^{iθ}z ⇒ dx = (−x2, x1, −x4, x3).
 */
export function fiberTangent(x: Vec4, out: Vec3 = [0, 0, 0]): Vec3 {
  const inv = 1 / (1 - x[3]);
  const dx4 = x[2];
  const k = dx4 * inv * inv;
  out[0] = -x[1] * inv + x[0] * k;
  out[1] = x[0] * inv + x[1] * k;
  out[2] = -x[3] * inv + x[2] * k;
  return out;
}

export function normalize3(v: Vec3): Vec3 {
  const n = Math.hypot(v[0], v[1], v[2]) || 1;
  v[0] /= n;
  v[1] /= n;
  v[2] /= n;
  return v;
}

export function cross3(a: Vec3, b: Vec3, out: Vec3 = [0, 0, 0]): Vec3 {
  const x = a[1] * b[2] - a[2] * b[1];
  const y = a[2] * b[0] - a[0] * b[2];
  const z = a[0] * b[1] - a[1] * b[0];
  out[0] = x;
  out[1] = y;
  out[2] = z;
  return out;
}

export function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/**
 * Keep a tangent vector at n ∈ S² continuous over time: project the previous
 * tangent onto the new tangent plane (parallel-transport-ish). Falls back to a
 * fixed axis if the previous tangent degenerates.
 */
export function transportTangent(n: Vec3, prev: Vec3): Vec3 {
  const d = dot3(prev, n);
  const t: Vec3 = [prev[0] - d * n[0], prev[1] - d * n[1], prev[2] - d * n[2]];
  if (Math.hypot(t[0], t[1], t[2]) < 1e-4) {
    const axis: Vec3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const e = dot3(axis, n);
    t[0] = axis[0] - e * n[0];
    t[1] = axis[1] - e * n[1];
    t[2] = axis[2] - e * n[2];
  }
  return normalize3(t);
}

/**
 * `count` points on S² at angular radius `r` around center n, starting in the
 * direction of the unit tangent t1, offset by `phase`.
 */
export function baseCircle(n: Vec3, t1: Vec3, r: number, count: number, phase = 0): Vec3[] {
  const t2 = cross3(n, t1);
  const cr = Math.cos(r), sr = Math.sin(r);
  const pts: Vec3[] = [];
  for (let k = 0; k < count; k++) {
    const phi = phase + (2 * Math.PI * k) / count;
    const c = Math.cos(phi), s = Math.sin(phi);
    pts.push(
      normalize3([
        cr * n[0] + sr * (c * t1[0] + s * t2[0]),
        cr * n[1] + sr * (c * t1[1] + s * t2[1]),
        cr * n[2] + sr * (c * t1[2] + s * t2[2]),
      ]),
    );
  }
  return pts;
}

/** Color for a base point: hue from longitude, lightness from latitude. Returns HSL in [0,1]. */
export function baseColorHSL(n: Vec3): [number, number, number] {
  const lon = Math.atan2(n[1], n[0]);
  const hue = (lon / (2 * Math.PI) + 1) % 1;
  const lat = Math.asin(Math.max(-1, Math.min(1, n[2]))); // −π/2..π/2
  const light = 0.46 + 0.16 * (lat / (Math.PI / 2));
  return [hue, 0.9, light];
}
