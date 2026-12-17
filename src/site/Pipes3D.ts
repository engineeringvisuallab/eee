import * as THREE from 'three';
import { netFetch } from './netFetch';
import type { SiteTerrain } from './SiteTerrain';

/** The network near the viewer in 3D: pipes under the ground, drawn through it so that they can be seen. J or the button hides them. */
interface Layer { id: string; color: string; features: { k: string; p: [number, number][]; a: Record<string, unknown> }[] }
interface Seg { layer: Layer; a: [number, number]; b: [number, number]; r: number }
const CELL = 200; // m
const REACH = 2; // cells each way: about 500 m
const COVER = 1; // m below ground

export class Pipes3D {
  private group = new THREE.Group();
  private cells = new Map<string, Seg[]>();
  private built = new Map<string, THREE.Group>();
  private mats = new Map<string, THREE.Material>();
  private tube = new THREE.CylinderGeometry(1, 1, 1, 8, 1, true).rotateX(Math.PI / 2);
  private ball = new THREE.SphereGeometry(1, 10, 8);
  private shown = true;
  private button = document.createElement('button');

  static async load(scene: THREE.Scene, terrain: SiteTerrain, origin: THREE.Vector3): Promise<Pipes3D> {
    const net = await netFetch<{ layers: Layer[] }>('network.bin');
    return new Pipes3D(net.layers.filter((l) => l.id !== 'zone' && l.id !== 'dma'), scene, terrain, origin);
  }

  private constructor(layers: Layer[], scene: THREE.Scene, private t: SiteTerrain, private origin: THREE.Vector3) {
    const put = (s: Seg) => {
      const key = `${Math.floor((s.a[0] + s.b[0]) / 2 / CELL)},${Math.floor((s.a[1] + s.b[1]) / 2 / CELL)}`;
      const list = this.cells.get(key);
      if (list) list.push(s); else this.cells.set(key, [s]);
    };
    for (const layer of layers) {
      this.mats.set(layer.id, new THREE.MeshBasicMaterial({ color: layer.color, depthTest: false, transparent: true, opacity: 0.85 }));
      for (const f of layer.features) {
        // drawn thicker than real so that small pipes can be seen
        const r = Math.max(0.15, (Number(f.a.D) || 0) / 2000);
        if (f.k === 'point') put({ layer, a: f.p[0], b: f.p[0], r: 0.6 });
        else for (let i = 1; i < f.p.length; i++) {
          const a = f.p[i - 1], b = f.p[i];
          const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 30));
          const at = (k: number): [number, number] => [a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n];
          for (let k = 0; k < n; k++) put({ layer, a: at(k), b: at(k + 1), r });
        }
      }
    }
    this.group.name = 'network-3d';
    scene.add(this.group);
    const button = this.button;
    button.textContent = 'PIPES: ON (J)';
    button.style.cssText = 'position:fixed;right:8px;bottom:8px;z-index:900;padding:9px 14px;border:0;border-radius:8px;background:#fff;color:#123;font:700 13px system-ui;cursor:pointer';
    const flip = () => {
      this.shown = !this.shown;
      button.textContent = `PIPES: ${this.shown ? 'ON' : 'OFF'} (J)`;
    };
    button.onclick = () => { flip(); button.blur(); };
    window.addEventListener('keydown', (e) => { if (e.code === 'KeyJ' && !e.repeat && !(e.target instanceof HTMLInputElement)) flip(); });
    document.body.append(button);
  }

  private build(segs: Seg[]): THREE.Group {
    const g = new THREE.Group();
    const byKind = new Map<string, Seg[]>();
    for (const s of segs) {
      const key = `${s.layer.id}|${s.a === s.b ? 'p' : 'l'}`;
      const list = byKind.get(key);
      if (list) list.push(s); else byKind.set(key, [s]);
    }
    const m = new THREE.Object3D(), to = new THREE.Vector3();
    for (const [key, list] of byKind) {
      const [id, kind] = key.split('|');
      const mesh = new THREE.InstancedMesh(kind === 'p' ? this.ball : this.tube, this.mats.get(id)!, list.length);
      list.forEach((s, i) => {
        const ya = this.t.heightAt(s.a[0], s.a[1]) - COVER, yb = this.t.heightAt(s.b[0], s.b[1]) - COVER;
        m.position.set((s.a[0] + s.b[0]) / 2, (ya + yb) / 2, (s.a[1] + s.b[1]) / 2);
        if (kind === 'p') { m.rotation.set(0, 0, 0); m.scale.setScalar(s.r); }
        else {
          const len = Math.hypot(s.b[0] - s.a[0], yb - ya, s.b[1] - s.a[1]);
          m.lookAt(to.set(s.b[0], yb, s.b[1]));
          m.scale.set(s.r, s.r, len);
        }
        m.updateMatrix();
        mesh.setMatrixAt(i, m.matrix);
      });
      mesh.renderOrder = kind === 'p' ? 11 : 10;
      mesh.frustumCulled = false;
      g.add(mesh);
    }
    return g;
  }

  /** `at`: the world point looked from, or null to hide (the 2D map draws its own lines). */
  update(at: { x: number; z: number } | null): void {
    this.button.style.display = at ? '' : 'none';
    this.group.visible = this.shown && at !== null;
    if (!this.group.visible || !at) return;
    this.group.position.set(-this.origin.x, 0, -this.origin.z);
    const ci = Math.floor(at.x / CELL), cj = Math.floor(at.z / CELL);
    const want = new Set<string>();
    for (let i = -REACH; i <= REACH; i++) for (let j = -REACH; j <= REACH; j++) want.add(`${ci + i},${cj + j}`);
    for (const [key, g] of this.built) {
      if (want.has(key)) continue;
      this.group.remove(g);
      for (const mesh of g.children) (mesh as THREE.InstancedMesh).dispose();
      this.built.delete(key);
    }
    for (const key of want) {
      const segs = this.cells.get(key);
      if (!segs || this.built.has(key)) continue;
      const g = this.build(segs);
      this.built.set(key, g);
      this.group.add(g);
    }
  }
}
