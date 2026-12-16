import * as THREE from 'three';
import { siteFetch } from './siteFetch';

/** Flat top view of the running 3D scene (orthographic), with the network drawn over it and an attribute table on click. */
type Pt = [number, number]; // local x (east), z (south)
type Layer = 'boundary' | 'structure' | 'pipe' | 'valve';
interface Feature { layer: Layer; pts: Pt[]; attr: Record<string, unknown>; el?: SVGElement }
const COLOR: Record<Layer, string> = { boundary: '#ffd166', structure: '#4cc9f0', pipe: '#ff4d6d', valve: '#80ed99' };
const NS = 'http://www.w3.org/2000/svg';
const esc = (v: unknown): string => String(v ?? '').replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

export interface View2DHost {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  origin: () => { x: number; z: number };
  focus: () => { x: number; z: number };
  goTo: (x: number, z: number) => void;
}

export class View2D {
  active = false;
  private cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 4000);
  private cx = 0;
  private cz = 0;
  private k = 1; // screen px per metre
  private dirty = true;
  private size = '';
  private fog: THREE.Scene['fog'] = null;
  private hidden: THREE.Object3D[] = [];
  private features: Feature[] | null = null;
  private selected: Feature | null = null;
  private target: Pt | null = null; // last clicked spot: the 3D view opens there
  private pin = document.createElementNS(NS, 'circle');
  private off = new Set<Layer>();
  private root = document.createElement('div');
  private svg = document.createElementNS(NS, 'svg');
  private info = document.createElement('div');
  private bar = document.createElement('div');
  private button = document.createElement('button');

  constructor(container: HTMLElement, private host: View2DHost) {
    const box = 'position:fixed;background:#fff;color:#123;border-radius:8px;padding:8px 10px;font:13px system-ui;box-shadow:0 2px 8px #0004;';
    this.root.style.cssText = 'position:fixed;inset:0;z-index:1000;display:none;touch-action:none';
    this.svg.style.cssText = 'width:100%;height:100%';
    this.bar.style.cssText = box + 'left:8px;top:8px';
    this.info.style.cssText = box + 'right:8px;top:56px;max-width:min(360px,75vw);max-height:60vh;overflow:auto;display:none';
    this.button.style.cssText = box + 'left:50%;top:8px;transform:translateX(-50%);z-index:1001;border:2px solid #0b6ea8;font-size:17px;font-weight:700;padding:10px 22px;cursor:pointer';
    this.button.textContent = '2D MAP';
    this.button.onclick = () => {
      const t = this.active ? this.target : null;
      void this.toggle();
      if (t) this.host.goTo(t[0], t[1]);
    };
    for (const [a, v] of [['r', '9'], ['fill', 'none'], ['stroke', '#fff'], ['stroke-width', '4'], ['pointer-events', 'none']]) this.pin.setAttribute(a, v);
    this.root.append(this.svg, this.bar, this.info);
    container.append(this.root, this.button);
    for (const layer of Object.keys(COLOR) as Layer[]) {
      const l = document.createElement('label');
      l.style.display = 'block';
      l.innerHTML = `<input type="checkbox" checked> <span style="color:${COLOR[layer]}">■</span> ${layer}`;
      l.querySelector('input')!.onchange = (e) => {
        if ((e.target as HTMLInputElement).checked) this.off.delete(layer); else this.off.add(layer);
        this.dirty = true;
      };
      this.bar.append(l);
    }
    this.controls();
  }

  async toggle(): Promise<void> {
    const { renderer, scene } = this.host;
    this.active = !this.active;
    this.button.textContent = this.active ? '3D VIEW' : '2D MAP';
    this.root.style.display = this.active ? 'block' : 'none';
    renderer.shadowMap.autoUpdate = !this.active;
    if (!this.active) {
      scene.fog = this.fog;
      for (const o of this.hidden) o.visible = true;
      return;
    }
    document.exitPointerLock?.();
    this.fog = scene.fog;
    scene.fog = null;
    this.hidden = [];
    scene.traverse((o) => { if (o.name.startsWith('trees-') && o.visible) { o.visible = false; this.hidden.push(o); } });
    const f = this.host.focus();
    this.cx = f.x;
    this.cz = f.z;
    this.k = Math.min(innerWidth, innerHeight) / 500;
    this.dirty = true;
    this.target = null;
    if (!this.features) {
      try { this.features = await loadFeatures(); this.dirty = true; }
      catch (err) { console.error(err); this.show(null, 'Network data could not be loaded'); }
    }
  }

  /** Called by the engine every frame while active; draws only when something changed. */
  render(): void {
    const size = `${innerWidth}x${innerHeight}`;
    if (!this.dirty && size === this.size) return;
    this.dirty = false;
    this.size = size;
    const o = this.host.origin();
    const w = innerWidth / this.k / 2, h = innerHeight / this.k / 2;
    Object.assign(this.cam, { left: -w, right: w, top: h, bottom: -h });
    this.cam.position.set(this.cx - o.x, 1500, this.cz - o.z);
    this.cam.up.set(0, 0, -1);
    this.cam.lookAt(this.cx - o.x, 0, this.cz - o.z);
    this.cam.updateProjectionMatrix();
    this.host.renderer.render(this.host.scene, this.cam);
    this.drawFeatures();
    this.drawPin();
  }

  private screen([x, z]: Pt): string {
    return `${((x - this.cx) * this.k + innerWidth / 2).toFixed(1)},${((z - this.cz) * this.k + innerHeight / 2).toFixed(1)}`;
  }

  private drawFeatures(): void {
    for (const f of this.features ?? []) {
      if (!f.el) {
        f.el = document.createElementNS(NS, f.layer === 'valve' ? 'circle' : f.layer === 'pipe' ? 'polyline' : 'polygon');
        f.el.dataset.i = String(this.features!.indexOf(f));
        this.svg.append(f.el);
      }
      const el = f.el, color = f === this.selected ? '#ff9f1c' : COLOR[f.layer];
      el.style.display = this.off.has(f.layer) ? 'none' : '';
      el.style.cursor = 'pointer';
      el.setAttribute('stroke', color);
      el.setAttribute('stroke-width', f === this.selected ? '6' : f.layer === 'pipe' ? '4' : '2');
      el.setAttribute('fill', f.layer === 'valve' ? color : f.layer === 'structure' ? color : 'none');
      el.setAttribute('fill-opacity', f.layer === 'valve' ? '1' : '0.25');
      if (f.layer === 'valve') {
        const [x, y] = this.screen(f.pts[0]).split(',');
        el.setAttribute('cx', x); el.setAttribute('cy', y); el.setAttribute('r', '6');
      } else el.setAttribute('points', f.pts.map((p) => this.screen(p)).join(' '));
    }
  }

  private drawPin(): void {
    this.pin.style.display = this.target ? '' : 'none';
    if (!this.target) return;
    const [x, y] = this.screen(this.target).split(',');
    this.pin.setAttribute('cx', x);
    this.pin.setAttribute('cy', y);
    this.svg.append(this.pin); // on top
  }

  private show(f: Feature | null, message = ''): void {
    this.selected = f;
    this.dirty = true;
    this.info.style.display = f || message ? 'block' : 'none';
    if (!f) { this.info.textContent = message; return; }
    this.info.innerHTML = `<b>${f.layer}</b><table>${Object.entries(f.attr).map(([a, v]) => `<tr><th align="left">${esc(a)}</th><td>${esc(v)}</td></tr>`).join('')}</table><button>View here in 3D</button>`;
    this.info.querySelector('button')!.onclick = () => {
      const [x, z] = f.pts[Math.floor(f.pts.length / 2)];
      void this.toggle();
      this.host.goTo(x, z);
    };
  }

  private controls(): void {
    const down = new Map<number, Pt>();
    let moved = 0;
    let hit: Feature | null = null;
    const zoom = (s: number, x: number, y: number): void => {
      const wx = this.cx + (x - innerWidth / 2) / this.k, wz = this.cz + (y - innerHeight / 2) / this.k;
      this.k = THREE.MathUtils.clamp(this.k * s, 0.1, 40);
      this.cx = wx - (x - innerWidth / 2) / this.k;
      this.cz = wz - (y - innerHeight / 2) / this.k;
      this.dirty = true;
    };
    this.svg.onpointerdown = (e) => {
      if (!down.size) { moved = 0; const i = (e.target as SVGElement).dataset.i; hit = i ? this.features![Number(i)] : null; }
      this.svg.setPointerCapture(e.pointerId);
      down.set(e.pointerId, [e.clientX, e.clientY]);
    };
    this.svg.onpointermove = (e) => {
      const a = down.get(e.pointerId);
      if (!a) return;
      const b: Pt = [e.clientX, e.clientY];
      const other = [...down].find(([id]) => id !== e.pointerId)?.[1];
      down.set(e.pointerId, b);
      moved += Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (other) {
        moved += 10;
        zoom(Math.hypot(b[0] - other[0], b[1] - other[1]) / (Math.hypot(a[0] - other[0], a[1] - other[1]) || 1), (b[0] + other[0]) / 2, (b[1] + other[1]) / 2);
      } else {
        this.cx -= (b[0] - a[0]) / this.k;
        this.cz -= (b[1] - a[1]) / this.k;
        this.dirty = true;
      }
    };
    this.svg.onpointerup = (e) => { down.delete(e.pointerId); if (down.size || moved >= 6) return;
      this.target = [this.cx + (e.clientX - innerWidth / 2) / this.k, this.cz + (e.clientY - innerHeight / 2) / this.k];
      this.show(hit);
    };
    this.svg.onpointercancel = (e) => { down.delete(e.pointerId); };
    this.root.onwheel = (e) => {
      if (this.info.contains(e.target as Node)) return;
      e.preventDefault();
      zoom(e.deltaY < 0 ? 1.2 : 1 / 1.2, e.clientX, e.clientY);
    };
  }
}

/** The same files the 3D scene is built from, so 2D and 3D always agree. */
async function loadFeatures(): Promise<Feature[]> {
  const load = async (n: string) => (await siteFetch(n)).json();
  const [pipes, wtp, intake] = await Promise.all([load('pipes.json'), load('wtp.json'), load('intake.json')]);
  const out: Feature[] = [];
  const count: Record<string, number> = {};
  const add = (layer: Layer, prefix: string, pts: Pt[], attr: Record<string, unknown>): string => {
    const id = `${prefix}-${String((count[prefix] = (count[prefix] ?? 0) + 1)).padStart(4, '0')}`;
    out.push({ layer, pts, attr: { ID: id, ...attr } });
    return id;
  };
  const rect = (o: { x: number; z: number; yaw: number; w: number; d: number }): Pt[] => {
    const c = Math.cos(o.yaw), s = Math.sin(o.yaw), w = o.w / 2, d = o.d / 2;
    return [[-w, -d], [w, -d], [w, d], [-w, d]].map(([a, b]) => [o.x + a * c + b * s, o.z - a * s + b * c]);
  };
  // draw order: boundaries below, then structures, pipes, valves on top
  for (const [site, data] of [['WTP', wtp], ['INTAKE', intake]] as const) add('boundary', 'BND', data.boundary, { NAME: `${site} boundary`, SITE: site });
  for (const [site, data] of [['WTP', wtp], ['INTAKE', intake]] as const) {
    const items = site === 'WTP' ? [data.ipr.water, ...data.structures] : data.structures;
    for (const o of items) add('structure', 'STR', rect(o), { NAME: o.name, TYPE: o.kind, SITE: site, WIDTH_M: +o.w.toFixed(2), DEPTH_M: +o.d.toFixed(2), HEIGHT_M: o.h === undefined ? '' : +o.h.toFixed(2) });
  }
  const t = wtp.oht;
  add('structure', 'STR', rect({ x: t.x, z: t.z, yaw: 0, w: 2 * t.r, d: 2 * t.r }), { NAME: 'Overhead tank', TYPE: 'oht', SITE: 'WTP', HEIGHT_M: t.h, CAPACITY: t.capacity });
  const ids: Record<string, string> = {};
  for (const l of pipes.lines) {
    const full: number[][] = l.pts;
    let length = 0;
    for (let i = 1; i < full.length; i++) length += Math.hypot(full[i][0] - full[i - 1][0], full[i][1] - full[i - 1][1], l.buried ? 0 : full[i][2] - full[i - 1][2]);
    ids[l.id] = add('pipe', 'PIPE', full.map((p) => [p[0], l.buried ? p[1] : p[2]] as Pt), { NAME: l.name, DN_MM: l.dn, OD_M: l.od, MATERIAL: String(l.material).toUpperCase(), BURIED: l.buried, LENGTH_M: +length.toFixed(1) });
  }
  for (const v of pipes.valves) add('valve', 'VLV', [v.at], { NAME: v.name, TAG: v.id, TYPE: String(v.kind).toUpperCase(), DN_MM: v.dn, PIPE_ID: ids[v.line] });
  return out;
}
