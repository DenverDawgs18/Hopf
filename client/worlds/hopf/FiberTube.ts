/**
 * Many glowing tubes (Hopf fibers) in ONE preallocated BufferGeometry, rewritten
 * in place each frame — no per-frame allocation, one draw call per bundle.
 *
 * Each fiber is a great circle in S³; its stereographic image is a circle (or
 * line) in ℝ³, so it is planar. We exploit that for a twist-free tube frame:
 * B = plane normal (constant), N_i = B × T_i.
 *
 * Near the projection pole the image runs off to infinity. Samples that are
 * too far (or too close to the pole) are "invalid": their rings collapse onto
 * the nearest valid sample's center, which caps the tube neatly and makes the
 * triangles spanning the gap zero-area. Intensity and radius also fade with
 * distance so the break is invisible.
 */
import * as THREE from 'three';
import type { Vec4 } from '../../../shared/hopf';

export const FAR_CLIP = 9;
const FADE_START = 3.2;
const FADE_END = 8.5;
const POLE_EPS = 1e-4;

const vertexShader = /* glsl */ `
  attribute vec3 aColor;
  attribute float aIntensity;
  varying vec3 vColor;
  varying float vI;
  varying vec3 vN;
  varying vec3 vView;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vN = normalize(normalMatrix * normal);
    vView = -mv.xyz;
    vColor = aColor;
    vI = aIntensity;
    gl_Position = projectionMatrix * mv;
  }
`;

const fragmentShader = /* glsl */ `
  uniform float uCore;
  uniform float uGain;
  varying vec3 vColor;
  varying float vI;
  varying vec3 vN;
  varying vec3 vView;
  void main() {
    vec3 n = normalize(vN);
    vec3 v = normalize(vView);
    float f = abs(dot(n, v));
    float rim = pow(1.0 - f, 2.0);
    vec3 c = vColor * (0.22 + 0.9 * f) + vColor * rim * 0.55 + vec3(1.0) * pow(f, 8.0) * uCore;
    gl_FragColor = vec4(c * vI * uGain, 1.0);
  }
`;

export function makeFiberMaterial(opts: { additive: boolean; core: number; gain?: number }): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader,
    uniforms: { uCore: { value: opts.core }, uGain: { value: opts.gain ?? 1 } },
    transparent: opts.additive,
    depthWrite: !opts.additive,
    blending: opts.additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    side: THREE.FrontSide,
  });
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

export class FiberBundle {
  readonly mesh: THREE.Mesh;
  readonly geometry: THREE.BufferGeometry;
  private pos: Float32Array;
  private nrm: Float32Array;
  private col: Float32Array;
  private inten: Float32Array;
  // Scratch, reused every frame.
  private centers: Float32Array;
  private tangents: Float32Array;
  private dist: Float32Array;
  private valid: Uint8Array;
  private snap: Int32Array;
  private prevValid: Int32Array;
  private cosT: Float32Array;
  private sinT: Float32Array;
  private cosP: Float32Array;
  private sinP: Float32Array;
  /** Last computed sample-0 center per fiber (for markers). */
  readonly heads: Float32Array;
  readonly headValid: Uint8Array;

  constructor(
    readonly count: number,
    readonly samples: number,
    readonly radial: number,
    material: THREE.Material,
  ) {
    const vpf = samples * radial; // vertices per fiber
    const nv = count * vpf;
    this.pos = new Float32Array(nv * 3);
    this.nrm = new Float32Array(nv * 3);
    this.col = new Float32Array(nv * 3);
    this.inten = new Float32Array(nv);
    this.centers = new Float32Array(samples * 3);
    this.tangents = new Float32Array(samples * 3);
    this.dist = new Float32Array(samples);
    this.valid = new Uint8Array(samples);
    this.snap = new Int32Array(samples);
    this.prevValid = new Int32Array(samples);
    this.cosT = new Float32Array(samples);
    this.sinT = new Float32Array(samples);
    for (let i = 0; i < samples; i++) {
      this.cosT[i] = Math.cos((2 * Math.PI * i) / samples);
      this.sinT[i] = Math.sin((2 * Math.PI * i) / samples);
    }
    this.cosP = new Float32Array(radial);
    this.sinP = new Float32Array(radial);
    for (let j = 0; j < radial; j++) {
      this.cosP[j] = Math.cos((2 * Math.PI * j) / radial);
      this.sinP[j] = Math.sin((2 * Math.PI * j) / radial);
    }
    this.heads = new Float32Array(count * 3);
    this.headValid = new Uint8Array(count);

    const idx = new Uint32Array(count * samples * radial * 6);
    let o = 0;
    for (let f = 0; f < count; f++) {
      const base = f * vpf;
      for (let i = 0; i < samples; i++) {
        const i2 = (i + 1) % samples;
        for (let j = 0; j < radial; j++) {
          const j2 = (j + 1) % radial;
          const a = base + i * radial + j;
          const b = base + i2 * radial + j;
          const c = base + i2 * radial + j2;
          const d = base + i * radial + j2;
          idx[o++] = a; idx[o++] = b; idx[o++] = d;
          idx[o++] = b; idx[o++] = c; idx[o++] = d;
        }
      }
    }

    const g = new THREE.BufferGeometry();
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    const mk = (arr: Float32Array, n: number) => {
      const a = new THREE.BufferAttribute(arr, n);
      a.setUsage(THREE.DynamicDrawUsage);
      return a;
    };
    g.setAttribute('position', mk(this.pos, 3));
    g.setAttribute('normal', mk(this.nrm, 3));
    g.setAttribute('aColor', mk(this.col, 3));
    g.setAttribute('aIntensity', mk(this.inten, 1));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), FAR_CLIP + 1);
    this.geometry = g;
    this.mesh = new THREE.Mesh(g, material);
    this.mesh.frustumCulled = false;
  }

  /** Hide fiber k (all vertices collapse to the origin with zero intensity). */
  hideFiber(k: number) {
    const vpf = this.samples * this.radial;
    this.pos.fill(0, k * vpf * 3, (k + 1) * vpf * 3);
    this.inten.fill(0, k * vpf, (k + 1) * vpf);
    this.headValid[k] = 0;
  }

  /**
   * Rewrite fiber k: the great circle through p ∈ S³, starting at phase 0 = p.
   */
  setFiber(k: number, p: Vec4, color: THREE.Color, intensity: number, tubeRadius: number) {
    const S = this.samples, R = this.radial;
    const C = this.centers, T = this.tangents, D = this.dist, V = this.valid;

    // 1. Sample the fiber, project, compute analytic tangents (inlined
    //    fiberPoint / stereographic / fiberTangent with trig tables — hot path).
    const [pa, pb, pc, pd] = p;
    const cosT = this.cosT, sinT = this.sinT;
    let nValid = 0;
    for (let i = 0; i < S; i++) {
      const c = cosT[i], s = sinT[i];
      const x1 = pa * c - pb * s, x2 = pa * s + pb * c, x3 = pc * c - pd * s, x4 = pc * s + pd * c;
      const den = 1 - x4;
      const i3 = i * 3;
      if (den > POLE_EPS) {
        const inv = 1 / den;
        const px = x1 * inv, py = x2 * inv, pz = x3 * inv;
        const k2 = x3 * inv * inv;
        let tx = -x2 * inv + x1 * k2, ty = x1 * inv + x2 * k2, tz = -x4 * inv + x3 * k2;
        const tl = 1 / (Math.sqrt(tx * tx + ty * ty + tz * tz) || 1);
        tx *= tl; ty *= tl; tz *= tl;
        const d = Math.sqrt(px * px + py * py + pz * pz);
        C[i3] = px; C[i3 + 1] = py; C[i3 + 2] = pz;
        T[i3] = tx; T[i3 + 1] = ty; T[i3 + 2] = tz;
        D[i] = d;
        V[i] = d < FAR_CLIP ? 1 : 0;
      } else {
        C[i3] = C[i3 + 1] = C[i3 + 2] = 0;
        T[i3] = 1; T[i3 + 1] = T[i3 + 2] = 0;
        D[i] = Infinity;
        V[i] = 0;
      }
      nValid += V[i];
    }
    if (nValid < 2) {
      this.hideFiber(k);
      return;
    }

    // 2. Plane normal of the (planar) projected circle: Σ (P_i − c) × (P_{i+1} − c).
    let cx = 0, cy = 0, cz = 0;
    for (let i = 0; i < S; i++) if (V[i]) { cx += C[i * 3]; cy += C[i * 3 + 1]; cz += C[i * 3 + 2]; }
    cx /= nValid; cy /= nValid; cz /= nValid;
    let bx = 0, by = 0, bz = 0;
    for (let i = 0; i < S; i++) {
      const i2 = (i + 1) % S;
      if (!V[i] || !V[i2]) continue;
      const ax = C[i * 3] - cx, ay = C[i * 3 + 1] - cy, az = C[i * 3 + 2] - cz;
      const qx = C[i2 * 3] - cx, qy = C[i2 * 3 + 1] - cy, qz = C[i2 * 3 + 2] - cz;
      bx += ay * qz - az * qy;
      by += az * qx - ax * qz;
      bz += ax * qy - ay * qx;
    }
    let bl = Math.sqrt(bx * bx + by * by + bz * bz);
    if (bl < 1e-9) {
      // Degenerate (a straight line): any perpendicular to the tangent.
      const tx = T[0], ty = T[1], tz = T[2];
      if (Math.abs(tx) < 0.9) { bx = 0; by = -tz; bz = ty; } else { bx = tz; by = 0; bz = -tx; }
      bl = Math.sqrt(bx * bx + by * by + bz * bz);
    }
    bx /= bl; by /= bl; bz /= bl;

    // 3. Collapse targets for invalid samples: nearest valid neighbour (cyclic).
    const snap = this.snap, prevValid = this.prevValid;
    let last = -1;
    for (let pass = 0; pass < 2; pass++) for (let i = 0; i < S; i++) {
      if (V[i]) last = i;
      else if (last >= 0) prevValid[i] = last;
    }
    last = -1;
    for (let pass = 0; pass < 2; pass++) for (let i = S - 1; i >= 0; i--) {
      if (V[i]) last = i;
      else if (last >= 0) {
        const dp = (i - prevValid[i] + S) % S;
        const dn = (last - i + S) % S;
        snap[i] = dp <= dn ? prevValid[i] : last;
      }
    }

    // 4. Write vertices.
    const vpf = S * R;
    const base = k * vpf;
    const cr = color.r, cg = color.g, cb = color.b;
    for (let i = 0; i < S; i++) {
      const src = V[i] ? i : snap[i];
      const px = C[src * 3], py = C[src * 3 + 1], pz = C[src * 3 + 2];
      const fade = V[i] ? 1 - smoothstep(FADE_START, FADE_END, D[i]) : 0;
      const rad = V[i] ? tubeRadius * (0.35 + 0.65 * fade) : 0;
      // N = B × T, re-orthogonalised B' = T × N.
      const tx = T[src * 3], ty = T[src * 3 + 1], tz = T[src * 3 + 2];
      let nx = by * tz - bz * ty, ny = bz * tx - bx * tz, nz = bx * ty - by * tx;
      const nl = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1);
      nx *= nl; ny *= nl; nz *= nl;
      const b2x = ty * nz - tz * ny, b2y = tz * nx - tx * nz, b2z = tx * ny - ty * nx;
      const ii = fade * intensity;
      const pos = this.pos, nrm = this.nrm, col = this.col, inten = this.inten;
      for (let j = 0; j < R; j++) {
        const c = this.cosP[j], s = this.sinP[j];
        const ox = c * nx + s * b2x, oy = c * ny + s * b2y, oz = c * nz + s * b2z;
        const vi = base + i * R + j;
        const v3 = vi * 3;
        pos[v3] = px + rad * ox;
        pos[v3 + 1] = py + rad * oy;
        pos[v3 + 2] = pz + rad * oz;
        nrm[v3] = ox;
        nrm[v3 + 1] = oy;
        nrm[v3 + 2] = oz;
        col[v3] = cr;
        col[v3 + 1] = cg;
        col[v3 + 2] = cb;
        inten[vi] = ii;
      }
    }
    this.heads[k * 3] = C[0];
    this.heads[k * 3 + 1] = C[1];
    this.heads[k * 3 + 2] = C[2];
    this.headValid[k] = V[0] && D[0] < FADE_START * 1.5 ? 1 : 0;
  }

  commit() {
    const a = this.geometry.attributes;
    a.position.needsUpdate = true;
    a.normal.needsUpdate = true;
    a.aColor.needsUpdate = true;
    a.aIntensity.needsUpdate = true;
  }

  dispose() {
    this.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
