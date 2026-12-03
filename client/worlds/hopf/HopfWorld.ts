/**
 * The Hopf fibration, driven by a unit quaternion q ∈ S³.
 *
 * - Hero fiber: the great circle through q, bold and glowing, with a bead at q
 *   itself (so rotations that only move q along its own fiber still show).
 * - Three rings of base points on S² around h(q); each lifts to a fiber,
 *   together forming nested tori of linked circles.
 * - Neighbouring fibers are phase-aligned with q, so beads and vertices move
 *   continuously instead of shimmering.
 */
import * as THREE from 'three';
import {
  alignedOnFiber, baseColorHSL, cross3, hopf, lift, quatToVec4, stereographic, transportTangent,
  type Vec3, type Vec4,
} from '../../../shared/hopf';
import type { Quat } from '../../../shared/quat';
import type { World, WorldContext, WorldParams } from '../World';
import { FiberBundle, makeFiberMaterial } from './FiberTube';
import { Inset } from './Inset';

const RINGS = [
  { scale: 1.0, count: 20, intensity: 0.85, radius: 0.016 },
  { scale: 1.85, count: 22, intensity: 0.55, radius: 0.012 },
  { scale: 2.7, count: 26, intensity: 0.3, radius: 0.009 },
];
const HERO_SAMPLES = 320;
const RING_SAMPLES = 192;
const MAX_ANGLE = Math.PI - 0.12;
const WHITE = new THREE.Color(1, 1, 1);

export class HopfWorld implements World {
  readonly name = 'hopf';
  readonly caption = "Your phone's rotation is a point on the 3-sphere.";

  private group = new THREE.Group();
  private hero!: FiberBundle;
  private rings!: FiberBundle;
  private heroBead!: THREE.Mesh;
  private heroHalo!: THREE.Mesh;
  private beads!: THREE.InstancedMesh;
  private inset!: Inset;
  private tangent: Vec3 = [1, 0, 0];
  private radius = 0.35;
  private phase = 0;
  private lastKey = '';
  private color = new THREE.Color();
  private nColor = new THREE.Color();
  private tmpObj = new THREE.Object3D();
  private ringTotal = RINGS.reduce((s, r) => s + r.count, 0);
  private dotPts: Vec3[] = [];
  private dotColors: THREE.Color[] = [];
  private stats = { fibers: 0, updateMs: 0 };

  init({ scene }: WorldContext): void {
    // A gentle tilt so the nested tori read as 3D rather than face-on rings.
    this.group.rotation.set(-0.95, 0, 0.35);
    scene.add(this.group);

    this.hero = new FiberBundle(1, HERO_SAMPLES, 14, makeFiberMaterial({ additive: false, core: 0.55, gain: 1.05 }));
    this.rings = new FiberBundle(this.ringTotal, RING_SAMPLES, 8, makeFiberMaterial({ additive: true, core: 0.2, gain: 0.5 }));
    this.rings.mesh.renderOrder = 1;
    this.group.add(this.hero.mesh, this.rings.mesh);

    this.heroBead = new THREE.Mesh(new THREE.SphereGeometry(0.075, 24, 16), new THREE.MeshBasicMaterial({ color: 0xffffff }));
    this.heroHalo = new THREE.Mesh(
      new THREE.SphereGeometry(0.16, 24, 16),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.18, depthWrite: false, blending: THREE.AdditiveBlending }),
    );
    this.group.add(this.heroBead, this.heroHalo);

    this.beads = new THREE.InstancedMesh(
      new THREE.SphereGeometry(0.03, 10, 8),
      new THREE.MeshBasicMaterial({ transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }),
      this.ringTotal,
    );
    this.beads.frustumCulled = false;
    this.beads.renderOrder = 2;
    for (let i = 0; i < this.ringTotal; i++) this.beads.setColorAt(i, new THREE.Color(1, 1, 1));
    this.group.add(this.beads);

    this.inset = new Inset(RINGS.length, Math.max(...RINGS.map((r) => r.count)));
    for (let i = 0; i < RINGS.length * Math.max(...RINGS.map((r) => r.count)); i++) this.dotColors.push(new THREE.Color());
  }

  private ringAngle(r: number): number {
    return Math.min(MAX_ANGLE, this.radius * RINGS[r].scale);
  }

  private colorOf(n: Vec3, out: THREE.Color): THREE.Color {
    const [h, s, l] = baseColorHSL(n);
    return out.setHSL(h, s, l);
  }

  /** Point on ring r at angle φ around n (on S²). */
  private circlePoint(n: Vec3, r: number, phi: number, out: Vec3): Vec3 {
    const t1 = this.tangent;
    const t2 = cross3(n, t1);
    const a = this.ringAngle(r);
    const ca = Math.cos(a), sa = Math.sin(a), c = Math.cos(phi), s = Math.sin(phi);
    for (let k = 0; k < 3; k++) out[k] = ca * n[k] + sa * (c * t1[k] + s * t2[k]);
    return out;
  }

  update(q: Quat, dt: number, params: WorldParams): void {
    const t0 = performance.now();
    // Ease radius changes; drift the base-point phase gently when idle.
    const target = params.controls.radius ?? 0.35;
    this.radius += (target - this.radius) * (1 - Math.exp(-dt / 0.12));
    if (!params.connected) this.phase += dt * 0.06;
    this.group.rotation.y = params.connected ? this.group.rotation.y * Math.exp(-dt / 1.5) : Math.sin(params.time * 0.05) * 0.25;

    const p: Vec4 = quatToVec4(q);
    const n = hopf(p);
    this.tangent = transportTangent(n, this.tangent);
    const nColor = this.colorOf(n, this.nColor);

    // Skip geometry rewrite if nothing changed (static phone on a table).
    const key = `${p.map((x) => x.toFixed(5)).join()}|${this.radius.toFixed(4)}|${this.phase.toFixed(4)}`;
    const dirty = key !== this.lastKey;
    this.lastKey = key;

    if (dirty) {
      // Hero fiber, tinted toward white.
      this.hero.setFiber(0, p, this.color.copy(nColor).lerp(WHITE, 0.3), 1, 0.038);
      this.hero.commit();
      const head = stereographic(p);
      const far = Math.hypot(...head) > 6;
      this.heroBead.visible = this.heroHalo.visible = !far;
      this.heroBead.position.set(head[0], head[1], head[2]);
      this.heroHalo.position.copy(this.heroBead.position);
      (this.heroHalo.material as THREE.MeshBasicMaterial).color.copy(nColor);

      let k = 0;
      let d = 0;
      for (let r = 0; r < RINGS.length; r++) {
        const ring = RINGS[r];
        const off = this.phase * (r % 2 ? -1 : 1) + (r * Math.PI) / ring.count;
        for (let i = 0; i < ring.count; i++, k++, d++) {
          const b = this.circlePoint(n, r, off + (2 * Math.PI * i) / ring.count, [0, 0, 0]);
          const w = alignedOnFiber(lift(b), p);
          this.colorOf(b, this.color);
          this.rings.setFiber(k, w, this.color, ring.intensity, ring.radius);
          // Bead at the phase-aligned point.
          if (this.rings.headValid[k]) {
            this.tmpObj.position.set(this.rings.heads[k * 3], this.rings.heads[k * 3 + 1], this.rings.heads[k * 3 + 2]);
            this.tmpObj.scale.setScalar(0.5 + ring.intensity * 0.6);
          } else {
            this.tmpObj.scale.setScalar(0);
          }
          this.tmpObj.updateMatrix();
          this.beads.setMatrixAt(k, this.tmpObj.matrix);
          this.beads.setColorAt(k, this.color);
          this.dotPts[d] = b;
          this.dotColors[d].copy(this.color);
        }
      }
      this.rings.commit();
      this.beads.instanceMatrix.needsUpdate = true;
      if (this.beads.instanceColor) this.beads.instanceColor.needsUpdate = true;
      this.dotPts.length = d;
    }

    // Halo breathes a little.
    this.heroHalo.scale.setScalar(1 + 0.12 * Math.sin(params.time * 2.2));

    this.inset.update(
      n,
      nColor,
      (r, phi, out) => this.circlePoint(n, r, phi, out),
      (b, out) => this.colorOf(b, out),
      this.dotPts,
      this.dotColors,
      params.time,
    );
    this.stats.fibers = 1 + this.ringTotal;
    if (dirty) this.stats.updateMs = this.stats.updateMs * 0.9 + (performance.now() - t0) * 0.1;
  }

  renderOverlay(renderer: THREE.WebGLRenderer, width: number, height: number): void {
    this.inset.render(renderer, width, height);
  }

  debugInfo(): string[] {
    return [`fibers ${this.stats.fibers} · geom ${this.stats.updateMs.toFixed(2)} ms · r ${this.radius.toFixed(2)}`];
  }

  dispose(): void {
    this.hero.dispose();
    this.rings.dispose();
    this.beads.geometry.dispose();
    (this.beads.material as THREE.Material).dispose();
    this.heroBead.geometry.dispose();
    this.heroHalo.geometry.dispose();
    this.inset.dispose();
    this.group.removeFromParent();
  }
}
