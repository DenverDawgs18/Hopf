import { describe, expect, it } from 'vitest';
import { decodeOrientation, encodeOrientation, makeRoomCode, isValidRoomCode, sampleAge } from './protocol.js';

describe('protocol', () => {
  it('round-trips an orientation sample', () => {
    const q = { w: 0.5, x: -0.5, y: 0.5, z: 0.5 };
    const s = decodeOrientation(encodeOrientation(q, 1_700_000_000_123));
    expect(s).not.toBeNull();
    expect(s!.q).toEqual(q);
    expect(sampleAge(1_700_000_000_150, s!.t32)).toBe(27);
  });

  it('room codes are valid', () => {
    for (let i = 0; i < 20; i++) expect(isValidRoomCode(makeRoomCode())).toBe(true);
    expect(isValidRoomCode('ab')).toBe(false);
  });
});
