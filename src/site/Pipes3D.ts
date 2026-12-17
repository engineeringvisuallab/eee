import * as THREE from 'three';
import { netFetch } from './netFetch';
import type { SiteTerrain } from './SiteTerrain';

/** The network near the viewer in 3D: pipes under the ground, drawn through it so that they can be seen. J or the button hides them. */
interface Feature { k: string; p: [number, number][]; a: Record<string, unknown> }
interface Layer { id: string; label: string; color: string; features: Feature[] }
interface Seg { layer: Layer; f: Feature; a: [number, number]; b: [number, number]; r: number }
const esc = (v: unknown): string => String(v ?? '').replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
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
  private info = document.createElement('div');
  private mark?: THREE.Group;
  private picked?: Seg;
  private button = document.createElement('button');

  static async load(scene: THREE.Scene, camera: THREE.PerspectiveCamera, canvas: HTMLCanvasElement, terrain: SiteTerrain, origin: THREE.Vector3): Promise<Pipes3D> {
    const net = await netFetch<{ layers: Layer[] }>('network.bin');
    return new Pipes3D(net.layers.filter((l) => l.id !== 'zone' && l.id !== 'dma'), scene, terrain, origin, camera, canvas);
  }

  private constructor(layers: Layer[], scene: THREE.Scene, private t: SiteTerrain, private origin: THREE.Vector3, private camera: THREE.PerspectiveCamera, canvas: HTMLCanvasElement) {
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
        if (f.k === 'point') put({ layer, f, a: f.p[0], b: f.p[0], r: 0.6 });
        else for (let i = 1; i < f.p.length; i++) {
          const a = f.p[i - 1], b = f.p[i];
          const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 30));
          const at = (k: number): [number, number] => [a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n];
          for (let k = 0; k < n; k++) put({ layer, f, a: at(k), b: at(k + 1), r });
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
    this.info.style.cssText = 'position:fixed;left:8px;top:90px;z-index:900;display:none;max-width:min(340px,75vw);max-height:55vh;overflow:auto;padding:8px 10px;border-radius:8px;background:#fff;color:#123;font:13px system-ui;box-shadow:0 2px 8px #0004';
    document.body.append(this.info);
    this.mats.set('mark', new THREE.MeshBasicMaterial({ color: 0xffea00, depthTest: false, transparent: true }));
    // a click (not a drag): at the pointer, or at the screen centre while the mouse is captured
    let down: { x: number; y: number; locked: boolean } | null = null;
    canvas.addEventListener('pointerdown', (e) => { down = e.button === 0 ? { x: e.clientX, y: e.clientY, locked: !!document.pointerLockElement } : null; });
    canvas.addEventListener('pointerup', (e) => {
      if (!down || !this.group.visible || (!down.locked && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6)) return;
      const box = canvas.getBoundingClientRect();
      this.pick(down.locked ? new THREE.Vector2() : new THREE.Vector2(((e.clientX - box.left) / box.width) * 2 - 1, 1 - ((e.clientY - box.top) / box.height) * 2), box.height);
    });
  }

  private pick(at: THREE.Vector2, height: number): void {
    const caster = new THREE.Raycaster();
    caster.setFromCamera(at, this.camera);
    const ray = caster.ray, a = new THREE.Vector3(), b = new THREE.Vector3(), on = new THREE.Vector3();
    const perPixel = (2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2)) / height; // m per px at 1 m
    let best = 1, found: Seg | undefined;
    for (const key of this.built.keys()) {
      for (const s of this.cells.get(key)!) {
        a.set(s.a[0] - this.origin.x, this.t.heightAt(s.a[0], s.a[1]) - COVER, s.a[1] - this.origin.z);
        b.set(s.b[0] - this.origin.x, this.t.heightAt(s.b[0], s.b[1]) - COVER, s.b[1] - this.origin.z);
        const d = Math.sqrt(ray.distanceSqToSegment(a, b, on));
        // miss distance as a share of the reach allowed there (8 px); a valve wins over the pipe under it
        const score = (d / (s.r + 8 * perPixel * on.distanceTo(ray.origin))) * (s.a === s.b ? 0.5 : 1);
        if (score < best) { best = score; found = s; }
      }
    }
    this.select(found);
  }

  private select(s?: Seg): void {
    this.picked = s;
    if (this.mark) { this.group.remove(this.mark); this.mark = undefined; }
    this.info.style.display = s ? 'block' : 'none';
    if (!s) return;
    const segs = [...this.built.keys()].flatMap((k) => this.cells.get(k)!).filter((q) => q.f === s.f);
    const layer = { ...s.layer, id: 'mark' };
    this.mark = this.build(segs.map((q) => ({ ...q, layer, r: q.r * 1.5, b: q.a === q.b ? q.a : q.b })));
    for (const m of this.mark.children) m.renderOrder += 5;
    this.group.add(this.mark);
    this.info.innerHTML = `<b>${esc(s.layer.label)}</b> <button style="float:right">✕</button><table>${Object.entries(s.f.a).map(([k, v]) => `<tr><th align="left">${esc(k)}</th><td>${esc(v)}</td></tr>`).join('')}</table>`;
    this.info.querySelector('button')!.onclick = () => this.select(undefined);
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
    this.info.style.display = this.group.visible && this.picked ? 'block' : 'none';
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
