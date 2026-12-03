/**
 * A "world" is a visualization driven by a unit quaternion. The host owns the
 * renderer, camera, post-processing, networking and orientation smoothing;
 * a world only builds and animates its own objects.
 *
 * To add a world (tesseract, complex functions, Cayley graphs…): implement this
 * interface and register it in `client/worlds/index.ts`.
 */
import type * as THREE from 'three';
import type { Quat } from '../../shared/quat';

export interface WorldContext {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
}

export interface WorldParams {
  /** Seconds since start. */
  time: number;
  /** True when a phone is streaming. Worlds may add idle motion when false. */
  connected: boolean;
  /** Generic numeric controls from the phone (e.g. `radius`). */
  controls: Record<string, number>;
}

export interface World {
  readonly name: string;
  /** Caption shown under the title. */
  readonly caption: string;
  init(ctx: WorldContext): void;
  /** Called every frame with the smoothed orientation. */
  update(q: Quat, dt: number, params: WorldParams): void;
  /** Optional: draw on top of the post-processed frame (e.g. an inset). Sizes in CSS pixels. */
  renderOverlay?(renderer: THREE.WebGLRenderer, width: number, height: number): void;
  /** Optional debug lines for the overlay. */
  debugInfo?(): string[];
  dispose(): void;
}
