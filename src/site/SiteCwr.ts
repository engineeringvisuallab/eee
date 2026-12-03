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
  /** distribution pump room floor / suction header etc. are added by the pump house step */
  readonly frame: THREE.Matrix4;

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
