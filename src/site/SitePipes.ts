import * as THREE from 'three';
import type { PhysicsWorld } from '../physics/PhysicsWorld';
import type { SiteTerrain } from './SiteTerrain';
import type { SiteWtp } from './SiteWtp';
import { Batch } from './SiteIntake';

/**
 * Raw water pipes and their valves (pipes.json, tools/make_pipes.py): the raw water transmission main from the intake to the WTP
 * (OD 630 HDPE, buried 2.5 m under the road side, HDD) and the DN600 steel yard piping in the WTP to the IPR inlet box, the Parshall
 * flume and from the IPR pumping station. Buried lines follow the ground at their cover depth. Every valve sits in an RCC valve
 * chamber with a cover slab (flush with the road) and a manhole; the ids (BFV-1 .. BFV-4, AV-1, WO-1) are the drawing tags (kept for SCADA later).
 */
export interface PipeLine {
  id: string;
  name: string;
  dn: number;
  od: number;
  material: 'hdpe' | 'steel' | 'di' | 'ss';
  /** buried: points are [x, z, cover to the crown]; otherwise [x, y (centre), z]. */
  buried: boolean;
  pts: number[][];
}

export interface PipeValve {
  id: string;
  name: string;
  kind: 'bfv' | 'av' | 'wo';
  dn: number;
  line: string;
  at: [number, number];
}

export interface PipesData {
  source: string;
  lines: PipeLine[];
  valves: PipeValve[];
}

const COLOUR: Record<PipeLine['material'], number> = { hdpe: 0x1f2124, steel: 0x3f6d9a, di: 0x2f3a46, ss: 0xb9bec4 };
const RCC = 0xb4b0a6;
const RCC_DARK = 0x8e8a80;
const COVER_STEEL = 0x3a3f44;
const VALVE = 0x2b4a7a;
const WHEEL = 0xc0392b;
const MAX_SEG = 4; // buried lines are cut into pieces of at most this length so they follow the ground

export class SitePipes {
  readonly root = new THREE.Group();
  /** Centre line (3D) of every pipe, by id: for the water / SCADA steps. */
  readonly paths = new Map<string, THREE.Vector3[]>();
  /** valve chambers (the valve key on the cover slab), world positions, for the plant control */
  readonly valves: { tag: string; name: string; kind: string; at: THREE.Vector3 }[] = [];
  private batch: Batch;

  constructor(
    private data: PipesData,
    private t: SiteTerrain,
    physics: PhysicsWorld,
    private site: SiteWtp,
  ) {
    this.root.name = 'pipes';
    const R = physics.RAPIER;
    this.batch = new Batch(physics, physics.world.createRigidBody(R.RigidBodyDesc.fixed()));
    for (const l of data.lines) this.buildLine(l);
    for (const v of data.valves) this.buildValve(v);
    this.batch.finish(this.root);
  }

  private centre(l: PipeLine): THREE.Vector3[] {
    const out: THREE.Vector3[] = [];
    if (!l.buried) {
      for (const [x, y, z] of l.pts) out.push(new THREE.Vector3(x, y, z));
      return out;
    }
    const r = l.od / 2;
    const at = (x: number, z: number, cover: number) => new THREE.Vector3(x, this.t.surfaceAt(x, z) - cover - r, z);
    for (let i = 0; i < l.pts.length; i++) {
      const [x, z, c] = l.pts[i];
      if (i) {
        const [px, pz, pc] = l.pts[i - 1];
        const n = Math.ceil(Math.hypot(x - px, z - pz) / MAX_SEG);
        for (let k = 1; k < n; k++) {
          const f = k / n;
          out.push(at(px + (x - px) * f, pz + (z - pz) * f, pc + (c - pc) * f));
        }
      }
      out.push(at(x, z, c));
    }
    return out;
  }

  private rod(a: THREE.Vector3, b: THREE.Vector3, r: number, color: number, seg = 14): void {
    const d = new THREE.Vector3().subVectors(b, a);
    const len = d.length();
    if (len < 1e-3) return;
    const g = new THREE.CylinderGeometry(r, r, len, seg);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()));
    g.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
    this.batch.mesh(g, color);
  }

  private buildLine(l: PipeLine): void {
    const pts = this.centre(l);
    this.paths.set(l.id, pts);
    const r = l.od / 2;
    const col = COLOUR[l.material];
    for (let i = 1; i < pts.length; i++) this.rod(pts[i - 1], pts[i], r, col);
    // joints: a ball at every bend so the pieces meet without gaps
    for (let i = 1; i < pts.length - 1; i++) this.batch.mesh(new THREE.SphereGeometry(r, 12, 8).translate(pts[i].x, pts[i].y, pts[i].z), col);
  }

  /** Nearest point of a line to (x, z) and the pipe direction there. */
  private onLine(id: string, x: number, z: number): { p: THREE.Vector3; dir: THREE.Vector3; od: number } | null {
    const pts = this.paths.get(id);
    const l = this.data.lines.find((q) => q.id === id);
    if (!pts || !l) return null;
    let best = Infinity;
    const p = new THREE.Vector3();
    const dir = new THREE.Vector3(1, 0, 0);
    const q = new THREE.Vector3();
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const dx = b.x - a.x, dz = b.z - a.z;
      const L2 = dx * dx + dz * dz || 1;
      const f = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / L2));
      q.lerpVectors(a, b, f);
      const d = Math.hypot(q.x - x, q.z - z);
      if (d < best) {
        best = d;
        p.copy(q);
        dir.set(dx, 0, dz).normalize();
      }
    }
    return { p, dir, od: l.od };
  }

  /** RCC valve chamber round the valve (cover slab flush with the ground, manhole), the valve itself on the pipe. */
  private buildValve(v: PipeValve): void {
    const hit = this.onLine(v.line, v.at[0], v.at[1]);
    if (!hit) return;
    const { p, dir, od } = hit;
    const yaw = Math.atan2(-dir.z, dir.x); // chamber model +X along the pipe
    const f = new THREE.Matrix4().compose(new THREE.Vector3(p.x, 0, p.z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw), new THREE.Vector3(1, 1, 1));
    const g = this.t.surfaceAt(p.x, p.z);
    const top = g + 0.03; // flush with the road / ground: the chambers sit in the road edge
    this.valves.push({ tag: v.id, name: v.name, kind: v.kind, at: new THREE.Vector3(p.x, top + 0.2, p.z) });
    const r = od / 2;
    const floor = p.y - r - 0.45;
    const L = v.kind === 'bfv' ? 2.2 : 1.6; // inside sizes along / across the pipe
    const W = v.kind === 'bfv' ? 1.8 : 1.4;
    const T = 0.2;
    const B = this.batch;
    B.box(f, 0, floor - 0.2, 0, L + 2 * T, 0.2, W + 2 * T, RCC_DARK);
    for (const s of [-1, 1]) {
      B.box(f, 0, floor, s * (W / 2 + T / 2), L + 2 * T, top - 0.2 - floor, T, RCC);
      B.box(f, s * (L / 2 + T / 2), floor, 0, T, top - 0.2 - floor, W, RCC);
    }
    // cover slab with a 0.6 m manhole cover, walkable
    B.box(f, 0, top - 0.2, 0, L + 2 * T, 0.2, W + 2 * T, RCC);
    B.box(f, -L / 4, top, 0, 0.66, 0.02, 0.66, COVER_STEEL, false);
    // the valve on the pipe (model frame of the chamber: the pipe runs along +X at height p.y)
    const at = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z).applyMatrix4(f);
    const y = p.y;
    if (v.kind === 'bfv') {
      this.rod(at(-0.12, y, 0), at(0.12, y, 0), r + 0.1, VALVE, 18); // body with flanges
      for (const x of [-0.16, 0.16]) this.rod(at(x - 0.02, y, 0), at(x + 0.02, y, 0), r + 0.14, VALVE, 18);
      B.box(f, 0, y + r + 0.1, 0, 0.35, 0.3, 0.3, VALVE, false); // gearbox
      this.rod(at(0, y + r + 0.4, 0), at(0, top - 0.45, 0), 0.03, 0xb9bec4, 6); // extension spindle
      this.batch.mesh(new THREE.TorusGeometry(0.2, 0.022, 6, 16).rotateX(Math.PI / 2).applyMatrix4(new THREE.Matrix4().makeTranslation(0, top - 0.45, 0)).applyMatrix4(f), WHEEL);
    } else if (v.kind === 'av') {
      this.rod(at(0, y + r, 0), at(0, y + r + 0.5, 0), 0.06, VALVE, 10);
      this.batch.mesh(new THREE.SphereGeometry(0.16, 12, 8).translate(0, y + r + 0.65, 0).applyMatrix4(f), VALVE);
      this.rod(at(0, y + r + 0.8, 0), at(0, y + r + 0.95, 0), 0.04, 0xb9bec4, 8);
    } else {
      // wash out: a DN200 branch down and sideways to the drain, with its valve
      this.rod(at(0, y, 0), at(0, y - r - 0.15, 0), 0.11, VALVE, 12);
      this.rod(at(0, y - r - 0.15, 0), at(0, y - r - 0.15, W / 2 + 0.3), 0.11, VALVE, 12);
      B.box(f, 0, y - r - 0.3, W / 4, 0.3, 0.3, 0.3, VALVE, false);
      this.rod(at(0, y - r, W / 4), at(0, top - 0.45, W / 4), 0.025, 0xb9bec4, 6);
    }
    this.site.label(`${v.id} ${v.name}`, p.x, top + 1.6, p.z);
  }
}
