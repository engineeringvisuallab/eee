import * as THREE from 'three';
import type { PhysicsWorld } from '../physics/PhysicsWorld';
import type { SiteTerrain } from './SiteTerrain';
import { Batch } from './SiteIntake';
import type { SiteWtp, WtpPlan } from './SiteWtp';

/**
 * Clear water reservoir 5000 m3 of the Afil Gate WTP (package 7: KWSP2-AFIL-CWR-A-01 plan / roof plan / stair p94, S-01 plan
 * p95, S-04 section 1-1 p96, S-05 section 2-2 p97; site place from the general layout KWSP2-AWTP-G-01 p93, 1:800).
 *
 * 46.5 x 25.0 m outside, partly buried: base 350 (top +1.00), outer walls 450, roof 250 (top GL + 1.25 = +7.75) with a 300
 * parapet, ventilation shafts and manholes; inside 6.5 m, HWL 6.2 m over the floor (+7.20). Two cells (the 450 middle wall at
 * the expansion joint), each with three 250 baffle walls that stop 5.4 m short of the long wall in turn, so the water winds
 * through the cells to the suction sump (1.7 m deeper, 2.5 m wide) in front of the pump room. Pump room 7.8 x 11.4 m inside, on
 * the road side in the middle of the long wall: floor 6.0 m under the ground (+0.50), RCC walls to the reservoir roof, brick
 * walls with columns up to GL + 4.0, roof slab; the entrance door from the road, a landing (1850) and the stair (5800) down.
 * Stair type 1 from the ground to the reservoir roof at the far end.
 *
 * Frame: origin at the centre on the ground plane y = 0, local x across (+x towards the road / IPR), local z along the WTP strip
 * (+z towards the gate). U (x-ray) shows through the roof slab: the cells, the baffles and the water.
 */
const RCC = 0xb7b3a9;
const ROOF = 0xb7b3aa; // own mesh: see-through with U
const BRICK = 0xe0d8c8;
const DARK = 0x4a4f55;
const STEEL = 0xb9bec4;
const GLASS = 0x355a70;

const HX = 12.5; // half outer width (25.0)
const HZ = 23.25; // half outer length (46.5)
const T = 0.45; // outer wall
const BASE = [0.65, 1.0] as const; // base slab bottom / top (reservoir floor)
const ROOF_Y = [7.5, 7.75] as const;
export const CWR_FLOOR = 1.0;
export const CWR_HWL = 7.2;
// pump room (inside): x 4.325 .. 12.125, z -5.7 .. 5.7, floor +0.50
const PX0 = 4.325;
const PX1 = 12.05;
const PZ = 5.7;
const PFLOOR = 0.5;
const PROOF = 10.5; // GL 6.5 + 4.0

export interface CwrAt {
  x: number;
  z: number;
  yaw: number;
}

/** Place from the general layout (p93): from the IPR centre 104.3 m across the strip and 38.35 m along it, the IPR's yaw. */
export function cwrPlace(plan: WtpPlan): CwrAt | undefined {
  const w = plan.ipr?.water;
  if (!w) return undefined;
  const lx = -104.3;
  const lz = 38.35;
  const c = Math.cos(w.yaw);
  const s = Math.sin(w.yaw);
  return { x: w.x + lx * c + lz * s, z: w.z - lx * s + lz * c, yaw: w.yaw };
}

/** The ground is cut over the reservoir down to its floor (the walls and the roof slab are the structure). */
export function shapeCwrGround(t: SiteTerrain, at: CwrAt): void {
  t.dig({ x: at.x, z: at.z, yaw: at.yaw, w: 2 * HX - 0.2, d: 2 * HZ - 0.2 }, BASE[0]);
}

export class SiteCwr {
  readonly root = new THREE.Group();
  private B: Batch;
  private f: THREE.Matrix4;
  private water: THREE.Mesh;
  readonly frame: THREE.Matrix4;
  /** pumps and valves for the plant control (world positions) and their visual hooks */
  readonly parts: { tag: string; name: string; kind: 'pump' | 'valve'; at: THREE.Vector3; on: boolean; auto: boolean }[] = [];
  readonly hooks: Record<string, (f: number, dt: number) => void> = {};

  constructor(
    readonly at: CwrAt,
    physics: PhysicsWorld,
    site: SiteWtp,
  ) {
    this.root.name = 'cwr';
    this.B = new Batch(physics, physics.world.createRigidBody(physics.RAPIER.RigidBodyDesc.fixed()));
    this.f = new THREE.Matrix4().compose(new THREE.Vector3(at.x, 0, at.z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), at.yaw), new THREE.Vector3(1, 1, 1));
    this.frame = this.f;
    this.reservoir();
    this.roof();
    this.pumpRoom();
    this.stair1();
    this.pumps();
    this.yard();
    this.B.finish(this.root);
    // the ROOF mesh is see-through with U
    this.root.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.MeshLambertMaterial | undefined;
      if (m && m.color && m.color.getHex() === ROOF) m.userData.ground = true;
    });
    this.water = this.buildWater();
    this.root.add(this.water);
    const c = new THREE.Vector3(0, 0, 0).applyMatrix4(this.f);
    site.label('Clear water reservoir 5000 m³', c.x, ROOF_Y[1] + 4, c.z);
    const p = new THREE.Vector3((PX0 + PX1) / 2, 0, 0).applyMatrix4(this.f);
    site.label('Distribution pump house', p.x, PROOF + 2.5, p.z);
  }

  /** box from (x0, y0, z0) to (x1, y1, z1) in the frame */
  private box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, color: number, solid = true): void {
    this.B.box(this.f, (x0 + x1) / 2, y0, (z0 + z1) / 2, x1 - x0, y1 - y0, z1 - z0, color, solid);
  }

  // ------------------------------------------------------------------ cells, baffles, sump (S-01, S-04, S-05)
  private reservoir(): void {
    const [b0, b1] = BASE;
    const top = ROOF_Y[0];
    const IX = HX - T; // inner faces x
    const IZ = HZ - T;
    // base slab (the pump room area is lower, see pumpRoom) and the suction sump
    this.box(-HX, b0, -HZ, PX0 - 0.3, b1, HZ, RCC);
    this.box(PX0 - 0.3, b0, -HZ, HX, b1, -PZ - 0.25, RCC);
    this.box(PX0 - 0.3, b0, PZ + 0.25, HX, b1, HZ, RCC);
    // sump: x 0.525 .. 4.025 (1000 slope + 2500 flat), 1.7 m deeper, in front of the pump room
    const SD = b1 - 1.7;
    this.box(1.525, SD - 0.35, -PZ, PX0 - 0.3, SD, PZ, RCC);
    this.box(0.525, b0, -PZ, 1.525, b1 - 0.85, PZ, RCC); // the slope as a step
    // carve: the floor over the sump is left out by splitting the base slab there
    // outer walls
    this.box(-HX, b1, -HZ, -IX, top, HZ, RCC);
    this.box(IX, b1, -HZ, HX, top, -PZ - 0.25, RCC);
    this.box(IX, b1, PZ + 0.25, HX, top, HZ, RCC);
    this.box(-IX, b1, -HZ, IX, top, -IZ, RCC);
    this.box(-IX, b1, IZ, IX, top, HZ, RCC);
    // baffles (250): centres +-5.825 (the pump room end walls carry on), +-11.525, +-17.225; the gap of 5.4 m on alternate sides
    const gapLow = -IX + 5.4; // wall from here to the +x side (gap at the -x long wall)
    for (const sg of [-1, 1]) {
      this.box(gapLow, b1, sg * 17.225 - 0.125, IX, top, sg * 17.225 + 0.125, RCC);
      this.box(-IX, b1, sg * 11.525 - 0.125, IX - 5.4, top, sg * 11.525 + 0.125, RCC);
      this.box(gapLow, b1, sg * 5.825 - 0.125, PX0 - 0.3, top, sg * 5.825 + 0.125, RCC);
    }
    // middle wall at the expansion joint (450), from the -x wall to the sump
    this.box(-IX, b1, -0.225, 0.525, top, 0.225, RCC);
    // columns under the roof beams B1 in the long cells (300 x 300 every ~5.5 m along the middle line)
    for (const z of [-20.4, -14.4, -8.7, 8.7, 14.4, 20.4]) this.box(-3.0, b1, z - 0.15, -2.7, top, z + 0.15, RCC);
  }

  // ------------------------------------------------------------------ roof (A-01 roof plan, parapet detail)
  private roof(): void {
    const [r0, r1] = ROOF_Y;
    // slab over all but the pump room
    this.box(-HX, r0, -HZ, PX0 - 0.3, r1, HZ, ROOF);
    this.box(PX0 - 0.3, r0, -HZ, HX, r1, -PZ - 0.3, ROOF);
    this.box(PX0 - 0.3, r0, PZ + 0.3, HX, r1, HZ, ROOF);
    // lime terracing / protecting concrete (a thin darker top) and the parapet 150 x 300 all round
    const P = 0.15;
    this.box(-HX, r1, -HZ, -HX + P, r1 + 0.3, HZ, RCC);
    this.box(HX - P, r1, -HZ, HX, r1 + 0.3, -PZ - 0.3, RCC);
    this.box(HX - P, r1, PZ + 0.3, HX, r1 + 0.3, HZ, RCC);
    this.box(-HX, r1, -HZ, HX, r1 + 0.3, -HZ + P, RCC);
    this.box(-HX, r1, HZ - P, HX, r1 + 0.3, HZ, RCC);
    // ventilation shafts (VS) at the corners and the middle of the -x side; manholes (MH) with covers
    const vs = [
      [-HX + 0.9, -HZ + 0.9],
      [HX - 0.9, -HZ + 0.9],
      [-HX + 0.9, HZ - 0.9],
      [HX - 0.9, HZ - 0.9],
      [-HX + 0.9, -8.5],
      [HX - 0.9, 8.5],
    ];
    for (const [x, z] of vs) {
      this.box(x - 0.35, r1, z - 0.35, x + 0.35, r1 + 0.9, z + 0.35, RCC);
      this.box(x - 0.5, r1 + 0.9, z - 0.5, x + 0.5, r1 + 1.0, z + 0.5, RCC, false); // cap
      this.box(x - 0.36, r1 + 0.6, z - 0.36, x + 0.36, r1 + 0.85, z + 0.36, DARK, false); // mesh opening
    }
    for (const [x, z] of [
      [HX - 1.2, -8.5],
      [-HX + 1.2, 8.5],
    ])
      this.box(x - 0.45, r1, z - 0.45, x + 0.45, r1 + 0.05, z + 0.45, 0x3d4247);
    // roof drains (uPVC Ø150) down the outer wall at the corners
    for (const [x, z] of [
      [-HX - 0.1, -HZ + 0.4],
      [HX + 0.1, HZ - 0.4],
    ]) {
      const g = new THREE.CylinderGeometry(0.075, 0.075, r1 - 6.5, 8);
      g.translate(x, (r1 + 6.5) / 2, z);
      this.B.mesh(g.applyMatrix4(this.f), 0xdedede);
    }
  }

  // ------------------------------------------------------------------ pump room (S-05 section 2-2, p100 / p101)
  private pumpRoom(): void {
    const GL = 6.5;
    // floor slab, RCC walls to the reservoir roof (the partition to the sump, the ends, the road side)
    this.box(PX0 - 0.3, PFLOOR - 0.35, -PZ - 0.25, HX, PFLOOR, PZ + 0.25, RCC);
    this.box(PX0 - 0.3, PFLOOR, -PZ - 0.25, PX0, ROOF_Y[1], PZ + 0.25, RCC); // partition (300)
    for (const sg of [-1, 1]) this.box(PX0, PFLOOR, sg > 0 ? PZ : -PZ - 0.25, HX, ROOF_Y[1], sg > 0 ? PZ + 0.25 : -PZ, RCC);
    // road-side wall with the entrance door (1.2 x 2.1) at GL over the landing
    const DZ0 = 3.0;
    const DZ1 = 4.2;
    this.box(PX1, PFLOOR, -PZ, HX, GL, PZ, RCC);
    this.box(PX1, GL, -PZ, HX, ROOF_Y[1], DZ0, RCC);
    this.box(PX1, GL, DZ1, HX, ROOF_Y[1], PZ, RCC);
    this.box(PX1, GL + 2.1, DZ0, HX, ROOF_Y[1], DZ1, RCC);
    this.box(PX1 + 0.1, GL, DZ0 + 0.05, PX1 + 0.14, GL + 2.08, DZ0 + 0.55, 0x6f7a80, false); // door leaves (open)
    this.box(PX1 + 0.1, GL, DZ1 - 0.55, PX1 + 0.14, GL + 2.08, DZ1 - 0.05, 0x6f7a80, false);
    // outside: steps from the road (GL) — the threshold
    this.box(HX, GL - 0.2, DZ0 - 0.3, HX + 1.2, GL + 0.02, DZ1 + 0.3, RCC);
    // superstructure: columns C1 (300) and brick walls from the reservoir roof up to GL + 4.0, windows, roof slab and parapet
    const r1 = ROOF_Y[1];
    for (const x of [PX0 - 0.3, HX - 0.3]) for (const z of [-PZ - 0.25, -0.15, PZ - 0.05]) this.box(x, r1, z, x + 0.3, PROOF, z + 0.3, RCC);
    const brick = (x0: number, z0: number, x1: number, z1: number, alongZ: boolean) => {
      // with two windows 1.2 x 1.0 (sill 1.0 over the reservoir roof)
      const L = alongZ ? z1 - z0 : x1 - x0;
      const a0 = alongZ ? z0 : x0;
      const wins = [a0 + L * 0.25, a0 + L * 0.75];
      let a = a0;
      for (const w of wins) {
        const p = (u0: number, u1: number, y0: number, y1: number) =>
          alongZ ? this.box(x0, y0, u0, x1, y1, u1, BRICK) : this.box(u0, y0, z0, u1, y1, z1, BRICK);
        p(a, w - 0.6, r1, PROOF);
        p(w - 0.6, w + 0.6, r1, r1 + 1.0);
        p(w - 0.6, w + 0.6, r1 + 2.0, PROOF);
        const g = alongZ ? [x0 + 0.1, r1 + 1.0, w - 0.6, x1 - 0.1, r1 + 2.0, w + 0.6] : [w - 0.6, r1 + 1.0, z0 + 0.1, w + 0.6, r1 + 2.0, z1 - 0.1];
        this.box(g[0], g[1], g[2], g[3], g[4], g[5], GLASS, true);
        a = w + 0.6;
      }
      if (alongZ) this.box(x0, r1, a, x1, PROOF, z1, BRICK);
      else this.box(a, r1, z0, x1, PROOF, z1, BRICK);
    };
    brick(PX0 - 0.3, -PZ, PX0 - 0.05, PZ, true);
    brick(HX - 0.25, -PZ, HX, PZ, true);
    brick(PX0 - 0.3, -PZ - 0.25, HX, -PZ, false);
    brick(PX0 - 0.3, PZ, HX, PZ + 0.25, false);
    this.box(PX0 - 0.45, PROOF, -PZ - 0.4, HX + 0.15, PROOF + 0.15, PZ + 0.4, ROOF);
    this.box(PX0 - 0.45, PROOF + 0.15, -PZ - 0.4, HX + 0.15, PROOF + 0.75, -PZ - 0.28, RCC);
    this.box(PX0 - 0.45, PROOF + 0.15, PZ + 0.28, HX + 0.15, PROOF + 0.75, PZ + 0.4, RCC);
    this.box(PX0 - 0.45, PROOF + 0.15, -PZ - 0.4, PX0 - 0.33, PROOF + 0.75, PZ + 0.4, RCC);
    this.box(HX + 0.03, PROOF + 0.15, -PZ - 0.4, HX + 0.15, PROOF + 0.75, PZ + 0.4, RCC);
    // landing at GL inside the door (1850), the stair (5800) down to the floor along -x, railings
    const LX0 = PX1 - 1.85;
    this.box(LX0, GL - 0.2, DZ0 - 0.5, PX1, GL, PZ, RCC);
    const n = 24;
    const run = LX0 - (PX0 + 0.2);
    const SZ0 = DZ0 - 0.5 + 0.1;
    const SZ1 = SZ0 + 1.2;
    for (let i = 0; i < n; i++) {
      const y = GL - ((i + 1) * (GL - PFLOOR)) / n;
      const x1 = LX0 - (i * run) / n;
      this.box(x1 - run / n, Math.max(PFLOOR, y - 0.2), SZ0, x1, y, SZ1, RCC);
    }
    // the stair side rail (GI pipe) and the landing rail over the drop
    const rail = (a: THREE.Vector3, b: THREE.Vector3) => {
      const d = b.clone().sub(a);
      const g = new THREE.CylinderGeometry(0.025, 0.025, d.length(), 6);
      g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()));
      g.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
      this.B.mesh(g.applyMatrix4(this.f), STEEL);
    };
    rail(new THREE.Vector3(LX0, GL + 1.0, SZ0 - 0.05), new THREE.Vector3(PX0 + 0.2, PFLOOR + 1.0, SZ0 - 0.05));
    rail(new THREE.Vector3(LX0, GL + 1.0, SZ0 - 0.05), new THREE.Vector3(LX0, GL + 1.0, PZ - 0.05));
    this.B.collider(this.f, LX0 - 0.03, GL, (SZ1 + PZ) / 2, 0.06, 1.0, PZ - SZ1);
    rail(new THREE.Vector3(LX0, GL + 1.0, SZ1 + 0.02), new THREE.Vector3(LX0, GL + 1.0, PZ - 0.05));
    rail(new THREE.Vector3(LX0, GL + 1.0, DZ0 - 0.45), new THREE.Vector3(PX1, GL + 1.0, DZ0 - 0.45));
    this.B.collider(this.f, (LX0 + PX1) / 2, GL, DZ0 - 0.45, PX1 - LX0, 1.0, 0.06);
    // cable trench (chequered plate) along the room
    this.box(PX0 + 2.5, PFLOOR, -PZ + 0.3, PX0 + 3.1, PFLOOR + 0.02, PZ - 0.3, DARK, false);
  }

  // ------------------------------------------------------------------ stair type 1 (A-01): from the ground up to the roof, + z end
  private stair1(): void {
    const GL = 6.5;
    const x0 = HX;
    const x1 = HX + 1.2;
    const z0 = 14.0;
    // 1575 landing at the roof, 5 risers of 250, 1575 at the ground (p94 plan: 1575 | 4 x 250 | 1575)
    this.box(x0, ROOF_Y[1] - 0.15, z0, x1, ROOF_Y[1], z0 + 1.575, RCC);
    for (let i = 0; i < 5; i++) {
      const y = ROOF_Y[1] - (i + 1) * 0.25;
      this.box(x0, GL - 0.1, z0 + 1.575 + i * 0.25, x1, Math.max(GL, y + 0.25), z0 + 1.575 + (i + 1) * 0.25, RCC);
    }
    this.box(x0, GL - 0.1, z0 + 2.825, x1, GL + 0.02, z0 + 4.4, RCC);
  }

  // ------------------------------------------------------------------ distribution pumps (M-02 plan p108, M-03 section A-A p109)
  private v(x: number, y: number, z: number): THREE.Vector3 {
    return new THREE.Vector3(x, y, z);
  }

  /** pipe through local points, radius r, a ball at each bend; flanges every `fl` m when given */
  private pipe(pts: THREE.Vector3[], r: number, color: number, fl = 0): void {
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      const d = b.clone().sub(a);
      const L = d.length();
      if (L < 1e-3) continue;
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.clone().normalize());
      const g = new THREE.CylinderGeometry(r, r, L, 14, 1, true);
      g.applyQuaternion(q);
      g.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
      this.B.mesh(g.applyMatrix4(this.f), color);
      if (fl > 0)
        for (let t = fl; t < L - 0.2; t += fl) {
          const c = a.clone().addScaledVector(d, t / L);
          const fg = new THREE.CylinderGeometry(r * 1.3, r * 1.3, 0.05, 14);
          fg.applyQuaternion(q);
          fg.translate(c.x, c.y, c.z);
          this.B.mesh(fg.applyMatrix4(this.f), color);
        }
      if (i > 1) {
        const sg = new THREE.SphereGeometry(r * 1.02, 12, 8);
        sg.translate(a.x, a.y, a.z);
        this.B.mesh(sg.applyMatrix4(this.f), color);
      }
    }
  }

  /** in-line valve body (a wider ring) on a pipe running along `ax` at c */
  private valveBody(c: THREE.Vector3, r: number, ax: 'x' | 'z', color: number): void {
    const g = new THREE.CylinderGeometry(r * 1.45, r * 1.45, r * 0.9, 16);
    if (ax === 'x') g.rotateZ(Math.PI / 2);
    else g.rotateX(Math.PI / 2);
    g.translate(c.x, c.y, c.z);
    this.B.mesh(g.applyMatrix4(this.f), color);
  }

  private pumps(): void {
    const RED = 0xc0302a; // the pump house piping is painted (MS, HDG + epoxy): suction red, delivery magenta in the drawing
    const PUMP = 0x2f5d8a;
    const MOTOR = 0x3a7fc0;
    const ACT = 0xc8a020;
    const F = PFLOOR;
    const ys = F + 0.55; // suction header centre
    const yp = F + 0.95; // pump axis
    const XS = 5.0; // suction header (DN400)
    const XP = 7.4; // volute
    const XD = 11.1; // delivery header (DN400)
    const ZP = [-3.5, 0.2, 3.9];
    // two bell mouths DN400 x 750 in the sump, short pieces with puddle flanges through the partition, manual BFV, header
    for (const z of [-4.2, 4.6]) {
      const bm = new THREE.CylinderGeometry(0.375, 0.2, 0.35, 16);
      bm.translate(2.9, CWR_FLOOR - 1.7 + 0.5, z);
      this.B.mesh(bm.applyMatrix4(this.f), RED);
      this.pipe([this.v(2.9, CWR_FLOOR - 1.7 + 0.67, z), this.v(2.9, ys, z), this.v(XS, ys, z)], 0.21, RED);
      this.valveBody(this.v(PX0 + 0.35, ys, z), 0.21, 'x', 0x2b3a4a);
    }
    this.pipe([this.v(XS, ys, -5.3), this.v(XS, ys, 5.3)], 0.21, RED, 1.5); // common suction header (blind flanges at the ends)
    ZP.forEach((z, i) => {
      const n = i + 1;
      // suction DN300: tee off the header, 90 deg bend up, dismantling joint, manual BFV, reducer into the pump
      this.pipe([this.v(XS, ys, z), this.v(XS + 0.9, ys, z), this.v(XS + 0.9, yp, z), this.v(XP - 0.45, yp, z)], 0.16, RED);
      this.valveBody(this.v(XS + 1.4, yp, z), 0.16, 'x', 0x2b3a4a);
      this.B.box(this.f, XS + 1.4, yp + 0.22, z, 0.04, 0.3, 0.04, 0x8c939a, false);
      this.B.box(this.f, XS + 1.4, yp + 0.5, z, 0.35, 0.04, 0.04, 0xc0392b, false); // lever
      this.parts.push({ tag: `SV-${n}`, name: 'Pump suction BFV DN300 (manual)', kind: 'valve', at: this.v(XS + 1.4, yp + 0.3, z).applyMatrix4(this.f), on: true, auto: false });
      // horizontal split-case double-suction pump on its base frame, coupling, motor on the -z side (p108)
      this.B.box(this.f, XP - 0.2, F, z - 2.0, 1.3, 0.25, 2.8, 0x3a3f44, true); // base frame + plinth
      const vol = new THREE.CylinderGeometry(0.55, 0.55, 0.7, 20);
      vol.rotateX(Math.PI / 2);
      vol.translate(XP, yp, z);
      this.B.mesh(vol.applyMatrix4(this.f), PUMP);
      this.B.box(this.f, XP - 0.45, yp - 0.2, z - 0.35, 0.9, 0.4, 0.7, PUMP, false); // split casing flange
      const sh = new THREE.CylinderGeometry(0.06, 0.06, 0.6, 10);
      sh.rotateX(Math.PI / 2);
      sh.translate(XP, yp, z - 0.65);
      this.B.mesh(sh.applyMatrix4(this.f), 0x8c939a);
      const mo = new THREE.CylinderGeometry(0.36, 0.36, 1.3, 18);
      mo.rotateX(Math.PI / 2);
      mo.translate(XP, yp, z - 1.65);
      this.B.mesh(mo.applyMatrix4(this.f), MOTOR);
      this.B.box(this.f, XP - 0.3, F + 0.25, z - 2.2, 0.6, yp - F - 0.6, 1.0, MOTOR, false); // motor feet
      // running: the coupling guard (its own mesh) spins
      const cg = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.25, 8), new THREE.MeshLambertMaterial({ color: 0xe0b020, flatShading: true }));
      const cp = this.v(XP, yp, z - 0.75).applyMatrix4(this.f);
      cg.position.copy(cp);
      cg.quaternion.setFromRotationMatrix(this.f).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2));
      this.root.add(cg);
      this.hooks[`DPU-${n}`] = (f, dt) => cg.rotateY(dt * 40 * f);
      this.parts.push({ tag: `DPU-${n}`, name: 'Distribution pump (split case, 450 m3/h)', kind: 'pump', at: this.v(XP, yp + 0.8, z - 0.9).applyMatrix4(this.f), on: false, auto: true });
      // delivery DN250: enlarger, pressure gauge, check valve, dismantling joint, motorized BFV, tee into the header
      this.pipe([this.v(XP + 0.5, yp, z), this.v(XD, yp, z)], 0.135, 0xb0308a);
      this.valveBody(this.v(XP + 1.6, yp, z), 0.135, 'x', 0x2b3a4a); // check valve
      this.B.box(this.f, XP + 1.1, yp + 0.14, z, 0.03, 0.25, 0.03, 0x8c939a, false);
      const pg = new THREE.CylinderGeometry(0.07, 0.07, 0.04, 12);
      pg.rotateX(Math.PI / 2);
      pg.translate(XP + 1.1, yp + 0.42, z);
      this.B.mesh(pg.applyMatrix4(this.f), 0xeeeeee);
      this.valveBody(this.v(XP + 2.6, yp, z), 0.135, 'x', 0x2b3a4a); // motorized BFV
      this.B.box(this.f, XP + 2.6, yp + 0.2, z, 0.25, 0.2, 0.25, 0x2b3a4a, false);
      this.B.box(this.f, XP + 2.6, yp + 0.4, z, 0.32, 0.3, 0.32, ACT, false);
      this.parts.push({ tag: `MV-${n}`, name: 'Pump delivery motorized BFV DN250', kind: 'valve', at: this.v(XP + 2.6, yp + 0.6, z).applyMatrix4(this.f), on: false, auto: true });
    });
    // common delivery header DN400 along the road-side wall, out through it at the +z end (RL +2.10 top) to the yard
    this.pipe([this.v(XD, yp, -5.3), this.v(XD, yp, 5.0), this.v(XD, 1.9, 5.0), this.v(HX + 1.0, 1.9, 5.0)], 0.21, 0xb0308a, 1.5);
    // monorail with the 2 t electric hoist over the pumps; air supply fans with ducts; exhaust fans in the walls
    this.B.box(this.f, XP, PROOF - 0.45, -PZ + 0.3, 0.16, 0.3, 2 * PZ - 0.6, 0x3a3f44, false);
    this.B.box(this.f, XP, PROOF - 1.1, 0.2, 0.4, 0.5, 0.5, ACT, false);
    this.pipe([this.v(XP, PROOF - 1.1, 0.2), this.v(XP, yp + 1.5, 0.2)], 0.008, 0x222222);
    for (const z of ZP) {
      this.B.box(this.f, XP + 1.6, F, z + 1.0, 0.6, 1.0, 0.6, 0x2f8a4a, false); // air supply fan
      this.B.box(this.f, PX1 - 0.35, F + 1.0, z + 1.0, 0.6, 6.5, 0.6, 0x9aa2a8, false); // duct up the wall to the louvre
      this.B.box(this.f, PX1 - 0.35, F + 1.0, z + 1.0, 1.9, 0.6, 0.6, 0x9aa2a8, false);
      this.B.box(this.f, PX0 - 0.32, ROOF_Y[1] + 2.4, z, 0.36, 0.5, 0.5, 0x6d7378, false); // exhaust fan
    }
  }

  // ------------------------------------------------------------------ yard piping (M-06 p112): buried, U shows it
  private yard(): void {
    const CL = 0x3f6d9a;
    const DEL = 0x7a3a8a;
    // drawing p112 (110 dpi): x along the strip (gate left), y across (road at the bottom): local z = (880 - px) / 14.6,
    // local x = (py - 295) / 14.6; levels are the top of the pipe (RL)
    const P = (px: number, py: number, top: number, r: number) => this.v((py - 295) / 14.6, top - r, (880 - px) / 14.6);
    const r85 = 0.43; // DN850 from the clear water channel
    const r4 = 0.21;
    // treated water from the WTP (clear water channel, TOP 6.125) to both compartments (inlets TOP 5.45 through the end walls)
    const inl = [P(1665, 345, 6.125, r85), P(1325, 345, 3.7, r85), P(1325, 520, 3.7, r85), P(465, 520, 3.7, r85)];
    this.pipe(inl, r85, CL, 6);
    this.pipe([P(1325, 437, 3.7, r85), P(1245, 437, 5.45, r85), this.v(9.7, 5.45 - r85, -HZ + 0.3)], r85, CL);
    this.pipe([P(465, 520, 3.7, r85), P(465, 465, 3.7, r85), P(525, 465, 5.45, r85), this.v(11.6, 5.45 - r85, HZ - 0.3)], r85, CL);
    // distribution main DN400 from the pump house (TOP 2.10) along the road: to the OHT / network (gate end) and to the
    // backwash tank of the WTP (motorized BFV at +5.70, up to TOP 18.37)
    const out = this.v(HX + 1.0, 1.9, 5.0);
    const m0 = P(960, 545, 2.7, r4);
    this.pipe([out, this.v(m0.x, 1.9, 5.0), m0], r4, DEL);
    this.pipe([m0, P(460, 545, 3.7, r4), P(460, 300, 3.7, r4), P(380, 300, 3.7, r4), P(380, 215, 3.7, r4), P(300, 215, 3.7, r4)], r4, DEL, 6);
    this.pipe([P(460, 300, 3.7, r4), P(215, 300, 3.7, r4)], r4, DEL, 6); // to the distribution network (flow meter on the way)
    this.pipe([m0, P(1355, 545, 3.7, r4), P(1355, 400, 3.7, r4), P(1650, 400, 3.7, r4), P(1650, 400, 5.7, r4)], r4, DEL, 6);
    const bw = P(1650, 400, 5.7, r4);
    this.valveBody(bw, r4, 'z', 0x2b3a4a);
    this.B.box(this.f, bw.x, bw.y + 0.2, bw.z, 0.35, 0.35, 0.35, 0xc8a020, false);
    this.parts.push({ tag: 'BWV-1', name: 'Motorized BFV to the backwash tank', kind: 'valve', at: bw.clone().setY(bw.y + 0.6).applyMatrix4(this.f), on: true, auto: false });
    // flow meter chamber with by-pass on the network line
    const fm = P(350, 300, 3.7, r4);
    this.B.box(this.f, fm.x - 0.9, fm.y - 0.6, fm.z - 1.6, 1.8, 0.15, 3.2, RCC, false);
    this.valveBody(fm, r4, 'z', 0xdddddd);
  }

  // ------------------------------------------------------------------ water (level from the plant balance)
  private buildWater(): THREE.Mesh {
    const IX = HX - T;
    const IZ = HZ - T;
    const rects = [
      [-IX, -IZ, IX, -PZ - 0.25],
      [-IX, PZ + 0.25, IX, IZ],
      [-IX, -PZ - 0.25, PX0 - 0.3, PZ + 0.25],
    ];
    const geos = rects.map(([x0, z0, x1, z1]) => {
      const g = new THREE.PlaneGeometry(x1 - x0, z1 - z0);
      g.rotateX(-Math.PI / 2);
      g.translate((x0 + x1) / 2, 0, (z0 + z1) / 2);
      return g;
    });
    const pos: number[] = [];
    for (const g of geos) {
      const n = g.toNonIndexed();
      pos.push(...(n.attributes.position.array as Float32Array));
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: 0x2a6f95, roughness: 0.15, metalness: 0.1, transparent: true, opacity: 0.85 }));
    m.matrixAutoUpdate = false;
    m.name = 'cwr-water';
    this.setLevel(5.5, m);
    return m;
  }

  /** Water level, m RL (floor +1.00 .. HWL +7.20). */
  setLevel(level: number, m = this.water): void {
    const y = Math.max(CWR_FLOOR + 0.02, Math.min(CWR_HWL + 0.1, level));
    m.matrix.copy(this.f).multiply(new THREE.Matrix4().makeTranslation(0, y, 0));
    m.matrixWorldNeedsUpdate = true;
  }
}
