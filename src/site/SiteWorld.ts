import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { PhysicsWorld } from '../physics/PhysicsWorld';
import { WaterMaterial, type SkyUniforms } from '../water/WaterMaterial';
import { TreeAssets } from '../vegetation/TreeAssets';
import { TREE_TRUNK } from '../vegetation/TreeTypes';
import { buildTinHouse } from '../buildings/models/rural';
import { buildBrickHouse } from '../buildings/models/urban';
import type { BuiltBuilding } from '../buildings/models/BuildingKit';
import { APRON, RIVER_FLOW, SURROUND, type SiteTerrain } from './SiteTerrain';

/** Brightness of the satellite drape under the game's sun + sky light. */
const TERRAIN_GAIN = 0.42;

export interface SiteLayout {
  tiles: { file: string; u0: number; u1: number; v0: number; v1: number }[];
  houses: { x: number; z: number; yaw: number; v: 'tin' | 'semi' | 'brick2' | 'brick3'; seed: number }[];
  trees: { x: number; z: number; k: number; s: number; r: number }[];
  roads: Record<string, [number, number][]>;
}

/** Everything drawn in the site: satellite-draped DEM terrain, the Bhairab water, roadside trees and houses (+ their colliders). */
export class SiteWorld {
  readonly root = new THREE.Group();
  private water: WaterMaterial;
  private trees: TreeAssets;
  /** Trunks the player can climb (Player.findTree). */
  private trunks: { x: number; z: number; y: number; r: number; top: number; kind: number }[] = [];

  constructor(
    private terrain: SiteTerrain,
    private layout: SiteLayout,
    private physics: PhysicsWorld,
    sky: SkyUniforms,
    private base: string,
    renderer: THREE.WebGLRenderer,
  ) {
    this.root.name = 'site';
    this.buildTerrain(renderer);
    this.buildSurround();
    this.water = new WaterMaterial(sky);
    this.buildWater();
    this.buildTerrainCollider();
    this.trees = new TreeAssets();
    this.buildTrees();
    this.buildHouses();
  }

  // ------------------------------------------------------------------ terrain
  private buildTerrain(renderer: THREE.WebGLRenderer): void {
    const t = this.terrain;
    const loader = new THREE.TextureLoader();
    const aniso = renderer.capabilities.getMaxAnisotropy();
    const STEP = 2;
    for (const tile of this.layout.tiles) {
      const xa = t.x0 + tile.u0 * (t.x1 - t.x0);
      const xb = t.x0 + tile.u1 * (t.x1 - t.x0);
      const za = t.z0 + tile.v0 * (t.z1 - t.z0);
      const zb = t.z0 + tile.v1 * (t.z1 - t.z0);
      const nx = Math.max(2, Math.ceil((xb - xa) / STEP));
      const nz = Math.max(2, Math.ceil((zb - za) / STEP));
      const pos = new Float32Array((nx + 1) * (nz + 1) * 3);
      const uv = new Float32Array((nx + 1) * (nz + 1) * 2);
      let p = 0;
      let q = 0;
      for (let j = 0; j <= nz; j++) {
        const z = za + ((zb - za) * j) / nz;
        for (let i = 0; i <= nx; i++) {
          const x = xa + ((xb - xa) * i) / nx;
          pos[p++] = x;
          pos[p++] = t.heightAt(x, z);
          pos[p++] = z;
          uv[q++] = i / nx;
          uv[q++] = 1 - j / nz;
        }
      }
      const idx = new Uint32Array(nx * nz * 6);
      let k = 0;
      for (let j = 0; j < nz; j++) {
        for (let i = 0; i < nx; i++) {
          const a = j * (nx + 1) + i;
          const b = a + 1;
          const c = a + nx + 1;
          const d = c + 1;
          idx[k++] = a; idx[k++] = c; idx[k++] = b;
          idx[k++] = b; idx[k++] = c; idx[k++] = d;
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      g.setIndex(new THREE.BufferAttribute(idx, 1));
      g.computeVertexNormals();
      g.computeBoundingSphere();
      const tex = loader.load(this.base + tile.file);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = aniso;
      tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
      // the photo already has the sun in it: light it softly so it keeps its own colours (hemi + sun would wash it out)
      const mat = new THREE.MeshLambertMaterial({ map: tex, color: new THREE.Color().setScalar(TERRAIN_GAIN) });
      const mesh = new THREE.Mesh(g, mat);
      mesh.receiveShadow = true;
      mesh.name = 'terrain-' + tile.file;
      this.root.add(mesh);
    }
  }

  /** Land round the image (the camera stays inside, but you can see out): the DEM edge fades into flat land, the river runs on a little. */
  private buildSurround(): void {
    const t = this.terrain;
    const E = APRON + 60;
    const S = 8;
    const nx = Math.ceil((t.x1 - t.x0 + 2 * E) / S);
    const nz = Math.ceil((t.z1 - t.z0 + 2 * E) / S);
    const ax = t.x0 - E;
    const az = t.z0 - E;
    const pos: number[] = [];
    const index: number[] = [];
    for (let j = 0; j <= nz; j++) {
      for (let i = 0; i <= nx; i++) {
        const x = ax + i * S;
        const z = az + j * S;
        const inside = t.inside(x, z, 0.01);
        pos.push(x, t.farHeight(x, z) - (inside ? 0.6 : 0.05), z);
      }
    }
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        // skip cells that lie wholly inside the image (the draped terrain is there)
        const xa = ax + i * S;
        const za = az + j * S;
        if (t.inside(xa, za) && t.inside(xa + S, za + S)) continue;
        const a = j * (nx + 1) + i;
        const b = a + 1;
        const c = a + nx + 1;
        const d = c + 1;
        index.push(a, c, b, b, c, d);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(index);
    g.computeVertexNormals();
    const mat = new THREE.MeshLambertMaterial({ color: new THREE.Color(0.16, 0.24, 0.13) });
    const apron = new THREE.Mesh(g, mat);
    apron.receiveShadow = true;
    apron.name = 'apron';
    this.root.add(apron);
    // far land: a big frame round the apron
    const W = 9000;
    const ox0 = ax;
    const ox1 = ax + nx * S;
    const oz0 = az;
    const oz1 = az + nz * S;
    const rects: [number, number, number, number][] = [
      [-W, W, -W, oz0], [-W, W, oz1, W], [-W, ox0, oz0, oz1], [ox1, W, oz0, oz1],
    ];
    for (const [x0, x1, z0, z1] of rects) {
      const pg = new THREE.PlaneGeometry(x1 - x0 + 2, z1 - z0 + 2);
      pg.rotateX(-Math.PI / 2);
      const m = new THREE.Mesh(pg, mat);
      m.position.set((x0 + x1) / 2, SURROUND - 0.05, (z0 + z1) / 2);
      m.receiveShadow = true;
      this.root.add(m);
    }
  }

  // ------------------------------------------------------------------ water
  private buildWater(): void {
    const t = this.terrain;
    const S = 4;
    // the river runs on outside the image (over the apron) until the land closes it
    const E = APRON;
    const X0 = t.x0 - E;
    const Z0 = t.z0 - E;
    const nx = Math.ceil((t.x1 - t.x0 + 2 * E) / S);
    const nz = Math.ceil((t.z1 - t.z0 + 2 * E) / S);
    const wet = (x: number, z: number) => (t.inside(x, z) && t.riverAt(x, z) > 0.01) || t.farHeight(x, z) < t.water + 0.15;
    const vid = new Int32Array((nx + 1) * (nz + 1)).fill(-1);
    const pos: number[] = [];
    const depth: number[] = [];
    const flow: number[] = [];
    const step: number[] = [];
    const index: number[] = [];
    // Bhairab flows south-east here (towards Khulna): ~0.8 m/s on the surface (a river, not the sea: small ripples, no swell)
    const FX = RIVER_FLOW.x;
    const FZ = RIVER_FLOW.z;
    const vert = (i: number, j: number): number => {
      const key = j * (nx + 1) + i;
      if (vid[key] >= 0) return vid[key];
      const x = X0 + i * S;
      const z = Z0 + j * S;
      vid[key] = pos.length / 3;
      pos.push(x, t.water, z);
      depth.push(Math.max(0, t.water - t.farHeight(x, z)));
      flow.push(FX, FZ);
      step.push(S);
      return vid[key];
    };
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        const x = X0 + (i + 0.5) * S;
        const z = Z0 + (j + 0.5) * S;
        if (!(wet(x, z) || wet(x - S / 2, z - S / 2) || wet(x + S / 2, z + S / 2) || wet(x - S / 2, z + S / 2) || wet(x + S / 2, z - S / 2))) continue;
        const a = vert(i, j);
        const b = vert(i + 1, j);
        const c = vert(i, j + 1);
        const d = vert(i + 1, j + 1);
        index.push(a, c, b, b, c, d);
      }
    }
    if (!index.length) return;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(new Array(pos.length).fill(0).map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
    g.setAttribute('aDepth', new THREE.Float32BufferAttribute(depth, 1));
    g.setAttribute('aFlow', new THREE.Float32BufferAttribute(flow, 2));
    g.setAttribute('aStep', new THREE.Float32BufferAttribute(step, 1));
    g.setIndex(index);
    g.computeBoundingSphere();
    const mesh = new THREE.Mesh(g, this.water.material);
    mesh.name = 'bhairab-water';
    mesh.renderOrder = 2;
    mesh.frustumCulled = false;
    this.root.add(mesh);
  }

  // ------------------------------------------------------------------ physics
  private buildTerrainCollider(): void {
    const R = this.physics.RAPIER;
    const m = this.terrain.meta;
    const nrows = m.nz - 1;
    const ncols = m.nx - 1;
    // Rapier heightfield: column-major, rows along z, columns along x
    const col = new Float32Array(m.nx * m.nz);
    for (let iz = 0; iz < m.nz; iz++) for (let ix = 0; ix < m.nx; ix++) col[iz + ix * m.nz] = this.terrain.heights[iz * m.nx + ix];
    const sx = ncols * m.step;
    const sz = nrows * m.step;
    const body = this.physics.world.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(m.x0 + sx / 2, 0, m.z0 + sz / 2));
    this.physics.world.createCollider(R.ColliderDesc.heightfield(nrows, ncols, col, { x: sx, y: 1, z: sz }), body);
  }

  // ------------------------------------------------------------------ trees
  private buildTrees(): void {
    const byKind = new Map<number, SiteLayout['trees']>();
    for (const tr of this.layout.trees) {
      if (!byKind.has(tr.k)) byKind.set(tr.k, []);
      byKind.get(tr.k)!.push(tr);
    }
    const R = this.physics.RAPIER;
    const body = this.physics.world.createRigidBody(R.RigidBodyDesc.fixed());
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    for (const [kind, list] of byKind) {
      const geo = this.trees.geometries[kind][0];
      const mesh = new THREE.InstancedMesh(geo, this.trees.materialFor(kind), list.length);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      list.forEach((tr, i) => {
        const y = this.terrain.heightAt(tr.x, tr.z) - 0.15;
        q.setFromAxisAngle(up, tr.r);
        m.compose(new THREE.Vector3(tr.x, y, tr.z), q, new THREE.Vector3(tr.s, tr.s, tr.s));
        mesh.setMatrixAt(i, m);
        const tk = TREE_TRUNK[kind];
        if (tk && tk.r > 0.1) {
          const r = tk.r * tr.s;
          const h = tk.h * Math.max(1, tr.s);
          this.physics.world.createCollider(R.ColliderDesc.cylinder(h / 2, r).setTranslation(tr.x, y + h / 2, tr.z), body);
          if (tk.climb > 0) this.trunks.push({ x: tr.x, z: tr.z, y, r, top: tk.climb * tr.s, kind });
        }
      });
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
      mesh.name = 'trees-' + kind;
      this.root.add(mesh);
    }
  }

  /** Nearest climbable trunk within `reach` m of the trunk surface (Player tree climbing). */
  findTree(wx: number, wz: number, reach: number): { x: number; z: number; y: number; r: number; top: number; kind: number } | null {
    let best = null;
    let bd = Infinity;
    for (const t of this.trunks) {
      const d = Math.hypot(t.x - wx, t.z - wz) - t.r;
      if (d < reach && d < bd) {
        bd = d;
        best = t;
      }
    }
    return best;
  }

  // ------------------------------------------------------------------ houses
  private buildHouses(): void {
    const makers: Record<string, (seed: number) => BuiltBuilding> = {
      tin: (s) => buildTinHouse({ walls: 'tin' }, s),
      semi: (s) => buildTinHouse({ walls: 'semi' }, s),
      brick2: (s) => buildBrickHouse(2, s),
      brick3: (s) => buildBrickHouse(3, s),
    };
    // a few looks per type (seed), every house of one look is one instanced draw per material
    const LOOKS = 3;
    const groups = new Map<string, SiteLayout['houses']>();
    for (const h of this.layout.houses) {
      const key = `${h.v}:${h.seed % LOOKS}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(h);
    }
    const R = this.physics.RAPIER;
    const body = this.physics.world.createRigidBody(R.RigidBodyDesc.fixed());
    const up = new THREE.Vector3(0, 1, 0);
    const q = new THREE.Quaternion();
    const qb = new THREE.Quaternion();
    const m = new THREE.Matrix4();
    const v = new THREE.Vector3();
    for (const [key, list] of groups) {
      const [type, look] = key.split(':');
      const built = makers[type](Number(look) * 17 + 3);
      if (built.interior) built.interior.removeFromParent();
      const parts = mergeByMaterial(built.root);
      // placement: ground under the lowest corner so the plinth never floats
      const mats: THREE.Matrix4[] = list.map((h) => {
        let y = Infinity;
        for (const [cx, cz] of [[-1, -1], [1, -1], [-1, 1], [1, 1], [0, 0]]) {
          const ox = (cx * built.width) / 2;
          const oz = (cz * built.depth) / 2;
          const c = Math.cos(h.yaw);
          const s = Math.sin(h.yaw);
          y = Math.min(y, this.terrain.heightAt(h.x + ox * c + oz * s, h.z - ox * s + oz * c));
        }
        q.setFromAxisAngle(up, h.yaw);
        const mm = new THREE.Matrix4().compose(new THREE.Vector3(h.x, y, h.z), q, new THREE.Vector3(1, 1, 1));
        // colliders: the model's own solid boxes (walls, plinth, roof)
        for (const sb of built.info.solids) {
          v.set(sb.x, sb.y, sb.z).applyMatrix4(mm);
          qb.setFromAxisAngle(up, h.yaw + sb.yaw);
          this.physics.world.createCollider(
            R.ColliderDesc.cuboid(sb.hx, sb.hy, sb.hz).setTranslation(v.x, v.y, v.z).setRotation({ x: qb.x, y: qb.y, z: qb.z, w: qb.w }),
            body,
          );
        }
        return mm;
      });
      for (const p of parts) {
        const mesh = new THREE.InstancedMesh(p.geometry, p.material, list.length);
        mats.forEach((mm, i) => {
          m.copy(mm);
          mesh.setMatrixAt(i, m);
        });
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.instanceMatrix.needsUpdate = true;
        mesh.computeBoundingSphere();
        this.root.add(mesh);
      }
    }
  }

  update(time: number): void {
    this.water.update(time, 0, 0);
    this.trees.update(time);
  }
}

/** Bake every mesh of a model into its model frame and merge those that share a material and attribute layout. */
function mergeByMaterial(root: THREE.Object3D): { geometry: THREE.BufferGeometry; material: THREE.Material }[] {
  root.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const buckets = new Map<string, { material: THREE.Material; geos: THREE.BufferGeometry[] }>();
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || !mesh.visible) return;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    if (mats.length !== 1) return;
    let g = mesh.geometry.clone();
    if (g.index) g = g.toNonIndexed();
    g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, mesh.matrixWorld));
    for (const name of Object.keys(g.attributes)) if (!['position', 'normal', 'uv', 'color'].includes(name)) g.deleteAttribute(name);
    if (!g.attributes.normal) g.computeVertexNormals();
    g.morphAttributes = {};
    g.clearGroups();
    const key = mats[0].uuid + '|' + Object.keys(g.attributes).sort().join(',');
    if (!buckets.has(key)) buckets.set(key, { material: mats[0], geos: [] });
    buckets.get(key)!.geos.push(g);
  });
  const out: { geometry: THREE.BufferGeometry; material: THREE.Material }[] = [];
  for (const b of buckets.values()) {
    const merged = mergeGeometries(b.geos, false);
    if (merged) out.push({ geometry: merged, material: b.material });
    for (const g of b.geos) g.dispose();
  }
  return out;
}
