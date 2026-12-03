import { describe, expect, it } from 'vitest';
import {
  alignedOnFiber, baseCircle, fiberPoint, fiberTangent, hopf, inverseStereographic, lift,
  stereographic, transportTangent, type Vec3, type Vec4,
} from './hopf.js';

function randomS3(): Vec4 {
  // Gaussian → uniform on S³
  const g = () => Math.sqrt(-2 * Math.log(Math.random() || 1e-12)) * Math.cos(2 * Math.PI * Math.random());
  const v: Vec4 = [g(), g(), g(), g()];
  const n = Math.hypot(...v);
  return v.map((x) => x / n) as Vec4;
}

function randomS2(): Vec3 {
  const p = hopf(randomS3());
  return p;
}

const len3 = (v: Vec3) => Math.hypot(v[0], v[1], v[2]);
const dist3 = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

describe('Hopf map', () => {
  it('lands on S²', () => {
    for (let i = 0; i < 500; i++) expect(len3(hopf(randomS3()))).toBeCloseTo(1, 12);
  });

  it('sends 1 to the north pole and k to the south pole', () => {
    expect(hopf([1, 0, 0, 0])).toEqual([0, 0, 1]);
    const s = hopf([0, 0, 0, 1]);
    expect(s[2]).toBeCloseTo(-1, 12);
  });

  it('maps a whole fiber to a single point', () => {
    for (let i = 0; i < 50; i++) {
      const p = randomS3();
      const base = hopf(p);
      for (let k = 0; k < 32; k++) {
        const q = fiberPoint(p, (2 * Math.PI * k) / 32 + 0.123);
        expect(dist3(hopf(q), base)).toBeLessThan(1e-12);
        expect(Math.hypot(...q)).toBeCloseTo(1, 12);
      }
    }
  });

  it('lift is a section: h(lift(n)) = n, including near both poles', () => {
    const pts: Vec3[] = [[0, 0, 1], [0, 0, -1], [1, 0, 0], [0, -1, 0], [Math.sin(1e-4), 0, -Math.cos(1e-4)]];
    for (let i = 0; i < 200; i++) pts.push(randomS2());
    for (const n of pts) {
      const l = lift(n);
      expect(Math.hypot(...l)).toBeCloseTo(1, 12);
      expect(dist3(hopf(l), n)).toBeLessThan(1e-9);
    }
  });

  it('alignedOnFiber stays on the fiber and is the closest point to ref', () => {
    for (let i = 0; i < 50; i++) {
      const p = randomS3();
      const ref = randomS3();
      const a = alignedOnFiber(p, ref);
      expect(dist3(hopf(a), hopf(p))).toBeLessThan(1e-9);
      const d = (x: Vec4) => x.reduce((s, xi, j) => s + xi * ref[j], 0);
      for (let k = 0; k < 24; k++) expect(d(fiberPoint(p, (2 * Math.PI * k) / 24))).toBeLessThanOrEqual(d(a) + 1e-12);
    }
  });

  it('baseCircle points sit at angular radius r from n', () => {
    const n = randomS2();
    const t = transportTangent(n, [1, 0, 0]);
    for (const p of baseCircle(n, t, 0.4, 12)) {
      expect(Math.acos(p[0] * n[0] + p[1] * n[1] + p[2] * n[2])).toBeCloseTo(0.4, 9);
    }
  });
});

describe('stereographic projection from (0,0,0,1)', () => {
  it('matches the formula and round-trips', () => {
    for (let i = 0; i < 200; i++) {
      const p = randomS3();
      const v = stereographic(p);
      for (let k = 0; k < 3; k++) expect(v[k]).toBeCloseTo(p[k] / (1 - p[3]), 12);
      const back = inverseStereographic(v);
      for (let k = 0; k < 4; k++) expect(back[k]).toBeCloseTo(p[k], 8);
    }
  });

  it('sends the equator x4 = 0 to the unit sphere and the south pole to the origin', () => {
    expect(stereographic([0, 0, 0, -1])).toEqual([0, 0, 0]);
    for (let i = 0; i < 50; i++) {
      const p = randomS3();
      const r = Math.hypot(p[0], p[1], p[2]);
      expect(len3(stereographic([p[0] / r, p[1] / r, p[2] / r, 0]))).toBeCloseTo(1, 12);
    }
  });

  it('the fiber through 1 projects to the unit circle in the xy-plane', () => {
    for (let k = 0; k < 16; k++) {
      const v = stereographic(fiberPoint([1, 0, 0, 0], k));
      expect(v[2]).toBeCloseTo(0, 12);
      expect(len3(v)).toBeCloseTo(1, 12);
    }
  });

  it('fiberTangent matches a finite difference', () => {
    const p = randomS3();
    const h = 1e-6;
    for (const th of [0.3, 1.7, 4.0]) {
      const x = fiberPoint(p, th);
      if (1 - x[3] < 0.2) continue;
      const a = stereographic(fiberPoint(p, th - h));
      const b = stereographic(fiberPoint(p, th + h));
      const t = fiberTangent(x);
      for (let k = 0; k < 3; k++) expect(t[k]).toBeCloseTo((b[k] - a[k]) / (2 * h), 5);
    }
  });
});
