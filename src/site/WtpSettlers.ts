import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { vNotchHead, type Notch } from './WtpWeirs';

/**
 * Plate settlers and V-notch launders of the sedimentation basins (KWSP2-AWTP-SED-C-01 plan p91, SED-C-02 section 1-1 p92).
 *
 * Model coordinates (y = 0 at RL +6.80). Each sedimentation basin (x 20.47 .. 32.07, a middle wall at 26.12 .. 26.42) holds six
 * plate packs 1200 wide on 200 support beams; a pack is plates 1200 x 1500 x 3 mm, inclined 60 deg, 75 mm c/c across the
 * basin (z). Over every pack edge a 200 launder runs across the basin to the collection channel in the middle of the block:
 * its sides are cut with 90 deg V-notches (150 c/c), the basin water stands just above the notch bottoms and pours through
 * them, so the launders carry the settled water at a lower level (they are not full) to the collection channel.
 */
export const PACKS: [number, number][] = [
  [20.79, 21.99], [22.74, 23.94], [24.69, 25.89],
  [26.64, 27.84], [28.59, 29.79], [30.54, 31.74],
];
/** launder centre x and inner width */
export const LAUNDERS: [number, number][] = [
  [20.62, 0.15], [22.365, 0.2], [24.315, 0.2], [26.0, 0.18],
  [26.53, 0.18], [28.215, 0.2], [30.165, 0.2], [31.9, 0.15],
];
export const PLATE_TOP = 6.37; // 754 under the wall top
export const NOTCH_BOTTOM = 6.95;
export const NOTCH_TOP = 7.03;
export const LAUNDER_WATER = 6.8;
export const LAUNDER_FLOOR = 6.55;
/** collection channel water (the 1200 channels in the middle), lower than the launders: the launders spill into it freely,
 * and it stands higher than the filter inlet channel it feeds (+6.66 > +6.60 > distribution channel +6.55, see WtpFlow) */
export const COLLECT_DROP = 0.3;

/** Basin z ranges and which end is the collection channel (the side towards z -16.4). */
export interface SedBasin {
  z0: number;
  z1: number;
}

const PITCH = 0.15;
const WALL = 0.03;

export function buildSettlers(basins: SedBasin[]): THREE.Group {
  const g = new THREE.Group();
  g.name = 'plate-settlers';
  // ---- plates: one instanced mesh
  const plate = new THREE.BoxGeometry(1.2, 1.5, 0.003);
  const per = basins.map((b) => Math.floor((b.z1 - b.z0 - 0.3) / 0.075));
  const count = per.reduce((a, n) => a + n * PACKS.length, 0);
  const pm = new THREE.InstancedMesh(plate, new THREE.MeshStandardMaterial({ color: 0xdfe4e6, roughness: 0.6, metalness: 0.1 }), count);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 6); // 60 deg from the horizontal
  const yc = PLATE_TOP - 0.75 * Math.sin(Math.PI / 3);
  let k = 0;
  basins.forEach((b, bi) => {
    for (const [a, c] of PACKS) {
      for (let i = 0; i < per[bi]; i++) {
        const z = b.z0 + 0.15 + 0.375 + i * 0.075;
        m.compose(new THREE.Vector3((a + c) / 2, yc, Math.min(z, b.z1 - 0.53)), q, new THREE.Vector3(1, 1, 1));
        pm.setMatrixAt(k++, m);
      }
    }
  });
  pm.count = k;
  pm.instanceMatrix.needsUpdate = true;
  g.add(pm);

  // ---- launders: floor, V-notched sides, end plates
  const steel: THREE.BufferGeometry[] = [];
  const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => {
    const b = new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0).toNonIndexed();
    b.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    b.deleteAttribute('uv');
    steel.push(b);
  };
  const notch: number[] = [];
  for (const b of basins) {
    for (const [cx, w] of LAUNDERS) {
      const za = b.z0 + 0.05;
      const zb = b.z1 - 0.05;
      box(cx - w / 2 - WALL, LAUNDER_FLOOR - 0.04, za, cx + w / 2 + WALL, LAUNDER_FLOOR, zb); // floor
      for (const s of [-1, 1]) {
        const x = cx + s * (w / 2 + WALL / 2);
        box(x - WALL / 2, LAUNDER_FLOOR, za, x + WALL / 2, NOTCH_BOTTOM, zb); // side up to the notch bottoms
        // the notched strip: a zigzag face from the notch bottoms up to the top between the notches
        for (let z = za; z + PITCH <= zb + 1e-6; z += PITCH) {
          const zm = z + PITCH / 2;
          notch.push(x, NOTCH_BOTTOM, z, x, NOTCH_TOP, z, x, NOTCH_BOTTOM, zm);
          notch.push(x, NOTCH_BOTTOM, zm, x, NOTCH_TOP, z + PITCH, x, NOTCH_BOTTOM, z + PITCH);
        }
      }
      // closed at the outer end
      const outer = Math.abs(za + 16.4) > Math.abs(zb + 16.4) ? za : zb;
      box(cx - w / 2, LAUNDER_FLOOR, outer - WALL / 2, cx + w / 2, NOTCH_TOP, outer + WALL / 2);
    }
  }
  const ng = new THREE.BufferGeometry();
  ng.setAttribute('position', new THREE.Float32BufferAttribute(notch, 3));
  ng.computeVertexNormals();
  const sm = mergeGeometries(steel.map((s) => {
    for (const a of Object.keys(s.attributes)) if (a !== 'position' && a !== 'normal') s.deleteAttribute(a);
    return s;
  }), false)!;
  const lm = new THREE.MeshStandardMaterial({ color: 0xb9bec4, metalness: 0.6, roughness: 0.45, side: THREE.DoubleSide });
  g.add(new THREE.Mesh(sm, lm), new THREE.Mesh(ng, lm));
  // (the water pouring through the notches is drawn by WtpFlow, launderNotches + WtpWeirs, so it follows the plant flow)
  return g;
}

/** Basin walls the launders stand against (model x): the basin ends and the middle wall. A launder side closer than 0.12 m
 * to one has no water in front of it, so no water pours through its notches. */
const WALLS: [number, number][] = [[20.0, 20.47], [26.12, 26.42], [32.07, 32.5]];

/**
 * Every V-notch with water pouring through it, on both sides of every launder (the sides against a wall excepted): the notch
 * bottom on the side plate, the water leaving towards the launder centre. `h` is the head at the design flow 1560 m3/h, the
 * flow shared evenly over all the notches of both basins.
 */
export function launderNotches(basins: SedBasin[], q = 1560 / 3600): Notch[] {
  const out: Notch[] = [];
  for (const b of basins) {
    for (const [cx, w] of LAUNDERS) {
      const za = b.z0 + 0.05;
      const zb = b.z1 - 0.05;
      for (const s of [-1, 1]) {
        const x = cx + s * (w / 2 + WALL / 2);
        const face = x + s * (WALL / 2);
        // gap from this side to the next wall the way it faces
        const gap = (a: number, c: number) => (s > 0 ? a - face : face - c);
        if (WALLS.some(([a, c]) => gap(a, c) > -0.05 && gap(a, c) < 0.12)) continue;
        for (let z = za; z + PITCH <= zb + 1e-6; z += PITCH) out.push({ x: x - s * (WALL / 2), y: NOTCH_BOTTOM, z: z + PITCH / 2, nx: -s, nz: 0, h: 0 });
      }
    }
  }
  const h = vNotchHead(q / Math.max(1, out.length));
  for (const n of out) n.h = h;
  return out;
}
