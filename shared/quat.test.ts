import { describe, expect, it } from 'vitest';
import {
  angleBetween, compensateScreen, conj, DEG, fromAxisAngle, fromDeviceOrientation,
  mul, norm, relativeTo, rotateVec, slerp,
} from './quat.js';

function rotMatZXY(a: number, b: number, g: number): number[][] {
  // W3C spec matrix R = Rz(α)·Rx(β)·Ry(γ)
  const Rz = [[Math.cos(a), -Math.sin(a), 0], [Math.sin(a), Math.cos(a), 0], [0, 0, 1]];
  const Rx = [[1, 0, 0], [0, Math.cos(b), -Math.sin(b)], [0, Math.sin(b), Math.cos(b)]];
  const Ry = [[Math.cos(g), 0, Math.sin(g)], [0, 1, 0], [-Math.sin(g), 0, Math.cos(g)]];
  const m = (A: number[][], B: number[][]) =>
    A.map((row) => B[0].map((_, j) => row.reduce((s, v, k) => s + v * B[k][j], 0)));
  return m(m(Rz, Rx), Ry);
}

describe('fromDeviceOrientation (W3C ZXY)', () => {
  it('produces unit quaternions', () => {
    for (let i = 0; i < 200; i++) {
      const q = fromDeviceOrientation(Math.random() * 360, Math.random() * 360 - 180, Math.random() * 180 - 90);
      expect(norm(q)).toBeCloseTo(1, 12);
    }
  });

  it('matches the spec rotation matrix Rz(α)·Rx(β)·Ry(γ)', () => {
    for (let i = 0; i < 50; i++) {
      const [a, b, g] = [Math.random() * 360, Math.random() * 360 - 180, Math.random() * 180 - 90];
      const q = fromDeviceOrientation(a, b, g);
      const R = rotMatZXY(a * DEG, b * DEG, g * DEG);
      const basis: [number, number, number][] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
      basis.forEach((e, j) => {
        const v = rotateVec(q, e);
        for (let r = 0; r < 3; r++) expect(v[r]).toBeCloseTo(R[r][j], 9);
      });
    }
  });

  it('equals qz(α)·qx(β)·qy(γ)', () => {
    const [a, b, g] = [40, 25, -60];
    const expected = mul(mul(fromAxisAngle(0, 0, 1, a * DEG), fromAxisAngle(1, 0, 0, b * DEG)), fromAxisAngle(0, 1, 0, g * DEG));
    const q = fromDeviceOrientation(a, b, g);
    expect(angleBetween(q, expected)).toBeLessThan(1e-9);
  });

  it('is identity when flat, top pointing north', () => {
    const q = fromDeviceOrientation(0, 0, 0);
    expect(q).toEqual({ w: 1, x: 0, y: 0, z: 0 });
  });
});

describe('screen compensation and recenter', () => {
  it('compensating by 0 is a no-op; by 90 rotates about device z', () => {
    const q = fromDeviceOrientation(10, 20, 30);
    expect(compensateScreen(q, 0)).toEqual(q);
    const c = compensateScreen(q, 90);
    expect(angleBetween(c, q)).toBeCloseTo(Math.PI / 2, 9);
  });

  it('relativeTo(q, q) is identity and relativeTo(ref·d, ref) = d', () => {
    const ref = fromDeviceOrientation(123, 45, -12);
    expect(angleBetween(relativeTo(ref, ref), { w: 1, x: 0, y: 0, z: 0 })).toBeLessThan(1e-7);
    const d = fromAxisAngle(0.3, -1, 0.2, 0.8);
    expect(angleBetween(relativeTo(mul(ref, d), ref), d)).toBeLessThan(1e-7);
  });
});

describe('slerp', () => {
  it('takes the short way around when signs disagree (q vs −q)', () => {
    const a = fromAxisAngle(0, 0, 1, 0.1);
    const b = fromAxisAngle(0, 0, 1, 0.3);
    const negB = { w: -b.w, x: -b.x, y: -b.y, z: -b.z };
    const mid = slerp(a, negB, 0.5);
    expect(angleBetween(mid, fromAxisAngle(0, 0, 1, 0.2))).toBeLessThan(1e-9);
  });

  it('endpoints are exact and result is unit', () => {
    const a = fromAxisAngle(1, 2, 3, 1.2);
    const b = fromAxisAngle(-1, 0, 2, 2.5);
    expect(angleBetween(slerp(a, b, 0), a)).toBeLessThan(1e-7);
    expect(angleBetween(slerp(a, b, 1), b)).toBeLessThan(1e-7);
    expect(norm(slerp(a, b, 0.37))).toBeCloseTo(1, 12);
    expect(norm(mul(a, conj(a)))).toBeCloseTo(1, 12);
  });
});
