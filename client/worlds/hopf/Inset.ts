/**
 * Small S² in the corner: the base point h(q) and the base circles, live.
 * Rendered after post-processing into its own viewport (no bloom).
 */
import * as THREE from 'three';
import type { Vec3 } from '../../../shared/hopf';

const CIRCLE_PTS = 96;

export class Inset {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(30, 1, 0.1, 20);
  private marker: THREE.Mesh;
  private halo: THREE.Mesh;
  private circles: THREE.Line[] = [];
  private dots: THREE.InstancedMesh;
  private tmp = new THREE.Object3D();
  private globe = new THREE.Group();

  constructor(ringCount: number, dotsPerRing: number) {
    this.camera.up.set(0, 0, 1);
    this.camera.position.set(3.4, 2.2, 2.0);
    this.camera.lookAt(0, 0, 0);
    this.scene.add(this.globe);

    // Faint shell + graticule.
    const shell = new THREE.Mesh(
      new THREE.SphereGeometry(1, 48, 24),
      new THREE.MeshBasicMaterial({ color: 0x1a2240, transparent: true, opacity: 0.35, depthWrite: false }),
    );
    shell.rotation.x = Math.PI / 2;
    this.globe.add(shell);
    const grat: number[] = [];
    for (let lat = -60; lat <= 60; lat += 30) {
      const z = Math.sin((lat * Math.PI) / 180), r = Math.cos((lat * Math.PI) / 180);
      for (let i = 0; i < 64; i++) {
        const a = (i / 64) * Math.PI * 2, b = ((i + 1) / 64) * Math.PI * 2;
        grat.push(r * Math.cos(a), r * Math.sin(a), z, r * Math.cos(b), r * Math.sin(b), z);
      }
    }
    for (let lon = 0; lon < 180; lon += 30) {
      const c = Math.cos((lon * Math.PI) / 180), s = Math.sin((lon * Math.PI) / 180);
      for (let i = 0; i < 64; i++) {
        const a = (i / 64) * Math.PI * 2, b = ((i + 1) / 64) * Math.PI * 2;
        grat.push(c * Math.cos(a), s * Math.cos(a), Math.sin(a), c * Math.cos(b), s * Math.cos(b), Math.sin(b));
      }
    }
    const gg = new THREE.BufferGeometry();
    gg.setAttribute('position', new THREE.Float32BufferAttribute(grat, 3));
    this.globe.add(new THREE.LineSegments(gg, new THREE.LineBasicMaterial({ color: 0x3a4670, transparent: true, opacity: 0.45 })));

    // Poles.
    const poleGeo = new THREE.SphereGeometry(0.025, 8, 8);
    const north = new THREE.Mesh(poleGeo, new THREE.MeshBasicMaterial({ color: 0x8a90a6 }));
    north.position.set(0, 0, 1);
    this.globe.add(north);

    for (let r = 0; r < ringCount; r++) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(CIRCLE_PTS * 3), 3));
      g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(CIRCLE_PTS * 3), 3));
      const line = new THREE.LineLoop(g, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 1 - r * 0.28 }));
      line.frustumCulled = false;
      this.circles.push(line);
      this.globe.add(line);
    }

    this.dots = new THREE.InstancedMesh(new THREE.SphereGeometry(0.022, 8, 6), new THREE.MeshBasicMaterial(), ringCount * dotsPerRing);
    this.dots.frustumCulled = false;
    this.globe.add(this.dots);

    this.marker = new THREE.Mesh(new THREE.SphereGeometry(0.06, 16, 12), new THREE.MeshBasicMaterial({ color: 0xffffff }));
    this.halo = new THREE.Mesh(
      new THREE.SphereGeometry(0.12, 16, 12),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.25, depthWrite: false }),
    );
    this.globe.add(this.marker, this.halo);
  }

  /**
   * @param n base point h(q)
   * @param circleFn returns a point on ring r at angle φ, and its color
   */
  update(n: Vec3, nColor: THREE.Color, circleFn: (ring: number, phi: number, out: Vec3) => Vec3, colorFn: (p: Vec3, out: THREE.Color) => THREE.Color, dotPts: Vec3[], dotColors: THREE.Color[], time: number) {
    this.globe.rotation.z = time * 0.05;
    this.marker.position.set(n[0], n[1], n[2]);
    this.halo.position.copy(this.marker.position);
    (this.halo.material as THREE.MeshBasicMaterial).color.copy(nColor);
    const p: Vec3 = [0, 0, 0];
    const c = new THREE.Color();
    this.circles.forEach((line, r) => {
      const pos = line.geometry.attributes.position as THREE.BufferAttribute;
      const col = line.geometry.attributes.color as THREE.BufferAttribute;
      for (let i = 0; i < CIRCLE_PTS; i++) {
        circleFn(r, (2 * Math.PI * i) / CIRCLE_PTS, p);
        pos.setXYZ(i, p[0] * 1.002, p[1] * 1.002, p[2] * 1.002);
        colorFn(p, c);
        col.setXYZ(i, c.r, c.g, c.b);
      }
      pos.needsUpdate = true;
      col.needsUpdate = true;
    });
    for (let i = 0; i < this.dots.count; i++) {
      const d = dotPts[i];
      if (!d) {
        this.tmp.scale.setScalar(0);
      } else {
        this.tmp.position.set(d[0], d[1], d[2]);
        this.tmp.scale.setScalar(1);
        this.dots.setColorAt(i, dotColors[i]);
      }
      this.tmp.updateMatrix();
      this.dots.setMatrixAt(i, this.tmp.matrix);
    }
    this.dots.instanceMatrix.needsUpdate = true;
    if (this.dots.instanceColor) this.dots.instanceColor.needsUpdate = true;
  }

  private savedViewport = new THREE.Vector4();

  /** width/height are CSS pixels (three.js scales viewports by pixel ratio itself). */
  render(renderer: THREE.WebGLRenderer, width: number, height: number) {
    renderer.getViewport(this.savedViewport);
    const size = Math.round(Math.min(220, Math.max(130, Math.min(width, height) * 0.22)));
    const margin = 18;
    renderer.autoClear = false;
    renderer.setScissorTest(true);
    renderer.setScissor(margin, margin, size, size);
    renderer.setViewport(margin, margin, size, size);
    renderer.clearDepth();
    this.camera.aspect = 1;
    this.camera.updateProjectionMatrix();
    renderer.render(this.scene, this.camera);
    renderer.setScissorTest(false);
    renderer.setViewport(this.savedViewport);
    renderer.autoClear = true;
  }

  dispose() {
    this.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
      else mat?.dispose();
    });
  }
}
