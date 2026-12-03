/**
 * Frame-rate-independent slerp smoothing toward the latest sample.
 *
 *   current ← slerp(current, target, 1 − exp(−dt / τ))
 *
 * The target is flipped onto current's hemisphere before each step, so the
 * q / −q ambiguity (including sign flips from Euler-angle wraparound on the
 * phone) never makes slerp take the long way round.
 */
import { alignHemisphere, copy, identity, slerp, type Quat } from '../../shared/quat';

export class QuatSmoother {
  readonly current: Quat = identity();
  readonly target: Quat = identity();
  /** Time constant in seconds. ~0.03–0.06 feels "instant but silky". */
  tau = 0.04;
  /** Extra, decaying τ used to glide between sources (idle → phone). */
  private boost = 0;

  setTarget(q: Quat) {
    copy(this.target, q);
  }

  /** Make the next transitions slower for a moment (source switch). */
  glide(seconds = 0.6) {
    this.boost = seconds;
  }

  snap(q: Quat) {
    copy(this.current, q);
    copy(this.target, q);
  }

  update(dt: number): Quat {
    alignHemisphere(this.target, this.current);
    const tau = this.tau + this.boost * 0.5;
    this.boost *= Math.exp(-dt / 0.35);
    const t = tau <= 0 ? 1 : 1 - Math.exp(-dt / tau);
    return slerp(this.current, this.target, t, this.current);
  }
}
