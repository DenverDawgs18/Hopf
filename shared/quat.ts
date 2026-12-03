/**
 * Minimal, allocation-light quaternion utilities.
 *
 * Convention: q = w + x·i + y·j + z·k, rotations act as v ↦ q v q⁻¹.
 * Hamilton product, right-handed.
 */
export interface Quat {
  w: number;
  x: number;
  y: number;
  z: number;
}

export const DEG = Math.PI / 180;

export function quat(w = 1, x = 0, y = 0, z = 0): Quat {
  return { w, x, y, z };
}

export function identity(): Quat {
  return { w: 1, x: 0, y: 0, z: 0 };
}

export function copy(out: Quat, a: Quat): Quat {
  out.w = a.w;
  out.x = a.x;
  out.y = a.y;
  out.z = a.z;
  return out;
}

export function mul(a: Quat, b: Quat, out: Quat = quat()): Quat {
  const w = a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z;
  const x = a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y;
  const y = a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x;
  const z = a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w;
  out.w = w;
  out.x = x;
  out.y = y;
  out.z = z;
  return out;
}

export function conj(a: Quat, out: Quat = quat()): Quat {
  out.w = a.w;
  out.x = -a.x;
  out.y = -a.y;
  out.z = -a.z;
  return out;
}

export function dot(a: Quat, b: Quat): number {
  return a.w * b.w + a.x * b.x + a.y * b.y + a.z * b.z;
}

export function norm(a: Quat): number {
  return Math.sqrt(dot(a, a));
}

export function normalize(a: Quat, out: Quat = a): Quat {
  const n = norm(a);
  if (n < 1e-12) return copy(out, identity());
  out.w = a.w / n;
  out.x = a.x / n;
  out.y = a.y / n;
  out.z = a.z / n;
  return out;
}

export function negate(a: Quat, out: Quat = a): Quat {
  out.w = -a.w;
  out.x = -a.x;
  out.y = -a.y;
  out.z = -a.z;
  return out;
}

export function fromAxisAngle(ax: number, ay: number, az: number, angle: number): Quat {
  const n = Math.hypot(ax, ay, az) || 1;
  const s = Math.sin(angle / 2) / n;
  return { w: Math.cos(angle / 2), x: ax * s, y: ay * s, z: az * s };
}

/**
 * Flip `q` (in place) onto the same hemisphere of S³ as `ref`.
 * q and −q are the same rotation; choosing the one closer to `ref`
 * guarantees slerp takes the short arc.
 */
export function alignHemisphere(q: Quat, ref: Quat): Quat {
  if (dot(q, ref) < 0) negate(q);
  return q;
}

/** Spherical linear interpolation along the shortest arc. */
export function slerp(a: Quat, b: Quat, t: number, out: Quat = quat()): Quat {
  let bw = b.w, bx = b.x, by = b.y, bz = b.z;
  let cos = a.w * bw + a.x * bx + a.y * by + a.z * bz;
  if (cos < 0) {
    cos = -cos;
    bw = -bw; bx = -bx; by = -by; bz = -bz;
  }
  let k0: number, k1: number;
  if (cos > 0.9995) {
    // Nearly parallel: nlerp is accurate and avoids division by ~0.
    k0 = 1 - t;
    k1 = t;
  } else {
    const theta = Math.acos(Math.min(1, cos));
    const sin = Math.sin(theta);
    k0 = Math.sin((1 - t) * theta) / sin;
    k1 = Math.sin(t * theta) / sin;
  }
  out.w = k0 * a.w + k1 * bw;
  out.x = k0 * a.x + k1 * bx;
  out.y = k0 * a.y + k1 * by;
  out.z = k0 * a.z + k1 * bz;
  return normalize(out);
}

/** Angle (radians) of the rotation taking a to b, in [0, π]. */
export function angleBetween(a: Quat, b: Quat): number {
  return 2 * Math.acos(Math.min(1, Math.abs(dot(a, b))));
}

/**
 * W3C DeviceOrientation (alpha, beta, gamma in degrees) → unit quaternion.
 *
 * The spec defines the device→Earth rotation as intrinsic Z-X'-Y'':
 *   R = Rz(alpha) · Rx(beta) · Ry(gamma)
 * so q = qz(α) ⊗ qx(β) ⊗ qy(γ). Earth frame is East-North-Up; device frame is
 * x→right of screen, y→top of screen, z→out of screen.
 */
export function fromDeviceOrientation(alpha: number, beta: number, gamma: number): Quat {
  const hz = (alpha * DEG) / 2;
  const hx = (beta * DEG) / 2;
  const hy = (gamma * DEG) / 2;
  const cz = Math.cos(hz), sz = Math.sin(hz);
  const cx = Math.cos(hx), sx = Math.sin(hx);
  const cy = Math.cos(hy), sy = Math.sin(hy);
  // Expanded qz ⊗ qx ⊗ qy.
  return {
    w: cz * cx * cy - sz * sx * sy,
    x: cz * sx * cy - sz * cx * sy,
    y: cz * cx * sy + sz * sx * cy,
    z: sz * cx * cy + cz * sx * sy,
  };
}

/**
 * Compensate for screen orientation (screen.orientation.angle, degrees):
 * q_screen = q_device ⊗ qz(−angle).
 */
export function compensateScreen(q: Quat, screenAngleDeg: number, out: Quat = quat()): Quat {
  if (!screenAngleDeg) return copy(out, q);
  return mul(q, fromAxisAngle(0, 0, 1, -screenAngleDeg * DEG), out);
}

/**
 * Relative orientation after a recenter: q_rel = q_ref⁻¹ ⊗ q.
 * This is the rotation since the recenter, expressed in the phone's own
 * frame at recenter time — so if the phone faced the user at that moment,
 * its axes coincide with the display's (x right, y up, z toward viewer).
 */
export function relativeTo(q: Quat, ref: Quat, out: Quat = quat()): Quat {
  return normalize(mul(conj(ref), q, out));
}

/** Rotate vector v by unit quaternion q. */
export function rotateVec(q: Quat, v: [number, number, number]): [number, number, number] {
  const p = mul(mul(q, { w: 0, x: v[0], y: v[1], z: v[2] }), conj(q));
  return [p.x, p.y, p.z];
}
