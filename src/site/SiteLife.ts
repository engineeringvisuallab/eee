import * as THREE from 'three';
import type { PhysicsWorld } from '../physics/PhysicsWorld';
import { VehicleModel } from '../vehicles/VehicleModel';
import { AUTO, BUS, PICKUP, RICKSHAW, SEDAN, TRUCK, groundY, type VehicleSpec } from '../vehicles/VehicleSpec';
import { PersonModel, randomAppearance, ENGINEER_LOOK, BIKE_RIDER_POSE, type Appearance } from '../people/PersonModel';
import type { SiteTerrain } from './SiteTerrain';

/** A road the AI traffic drives on (local x, z points, width m). */
export interface LifeRoad {
  pts: [number, number][];
  width: number;
  /** 'bazar' = the Jute Mill road: rickshaw vans, rickshaws and CNG autos only. */
  kind?: string;
}

/** Where the plant staff walk: the internal roads of a plant (local x, z points). */
export interface LifeSite {
  name: string;
  paths: [number, number][][];
  staff: number;
  /** Ordinary people (bazar shoppers / passers-by) instead of plant staff in helmets and vests. */
  plain?: boolean;
}

class Path {
  readonly cum: number[] = [0];
  readonly len: number;
  constructor(readonly pts: [number, number][]) {
    for (let i = 1; i < pts.length; i++) this.cum.push(this.cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    this.len = this.cum[this.cum.length - 1];
  }

  /** Point and unit direction at distance `s` along the path. */
  at(s: number, out: { x: number; z: number; tx: number; tz: number }): void {
    s = Math.max(0, Math.min(this.len, s));
    let i = 1;
    while (i < this.pts.length - 1 && this.cum[i] < s) i++;
    const [ax, az] = this.pts[i - 1];
    const [bx, bz] = this.pts[i];
    const L = this.cum[i] - this.cum[i - 1] || 1;
    const t = (s - this.cum[i - 1]) / L;
    out.x = ax + (bx - ax) * t;
    out.z = az + (bz - az) * t;
    out.tx = (bx - ax) / L;
    out.tz = (bz - az) / L;
  }
}

interface Car {
  id: number;
  spec: VehicleSpec;
  model: VehicleModel;
  body: import('@dimforge/rapier3d-compat').RigidBody;
  road: number;
  s: number;
  dir: 1 | -1;
  v: number;
  vmax: number;
  /** Lateral offset (m, + = left of the travel direction); eases across at a turn-round. */
  lane: number;
  x: number;
  z: number;
  yaw: number;
  wait: number;
  /** smoothed height and nose-up pitch (the ground under the wheels can step at a road edge) */
  y: number;
  pitch: number;
}

const COLOURS = [0xb8302a, 0xe8e6df, 0x2c4f86, 0x1f1f22, 0x9aa3a8, 0x3b7a45, 0xd2a12b, 0x6b2b2b];
const TYPES: { spec: VehicleSpec; vmax: number; w: number }[] = [
  { spec: SEDAN, vmax: 11, w: 4 },
  { spec: PICKUP, vmax: 10, w: 2 },
  { spec: TRUCK, vmax: 8, w: 1 },
  { spec: BUS, vmax: 9, w: 1 },
  { spec: AUTO, vmax: 7, w: 3 },
  { spec: RICKSHAW, vmax: 3.5, w: 2 },
];

/**
 * AI traffic on the site roads: cars, pickups, trucks, buses, CNG autos and rickshaws drive on the left lane, keep their
 * distance, stop for the player / the Jeep and turn round at the road ends. Each one has a driver and a kinematic collider.
 * Positions are kept in local (absolute) metres; the physics bodies get local - floating origin.
 */
export class SiteTraffic {
  readonly root = new THREE.Group();
  private paths: Path[];
  private widths: number[];
  private cars: Car[] = [];
  private p = { x: 0, z: 0, tx: 0, tz: 0 };
  private q = new THREE.Quaternion();
  private e = new THREE.Euler(0, 0, 0, 'YXZ');

  constructor(
    roads: LifeRoad[],
    private terrain: SiteTerrain,
    private physics: PhysicsWorld,
  ) {
    this.root.name = 'site-traffic';
    const usable = roads.filter((r) => r.width >= 3 && r.pts.length >= 2);
    this.paths = usable.map((r) => new Path(r.pts));
    this.widths = usable.map((r) => r.width);
    const kinds = usable.map((r) => r.kind);
    const R = physics.RAPIER;
    let id = 0;
    let rnd = 12345;
    const rand = () => ((rnd = (rnd * 16807) % 2147483647) / 2147483647);
    const bag: { spec: VehicleSpec; vmax: number }[] = [];
    for (const t of TYPES) for (let k = 0; k < t.w; k++) bag.push(t);
    const bazarBag = bag.filter((t) => t.spec.look.kind === 'rickshaw' || t.spec.look.kind === 'auto');
    this.paths.forEach((path, ri) => {
      // light traffic (user: fewer vehicles, twice): about one vehicle per 900 m of road (bazar road: one per 600 m, slow); a
      // short road gets one only every other time
      const bazar = kinds[ri] === 'bazar';
      const n = Math.round(path.len / (bazar ? 600 : 900));
      for (let k = 0; k < n; k++) {
        const pickFrom = bazar ? bazarBag : bag;
        const t = pickFrom[Math.floor(rand() * pickFrom.length)];
        const spec: VehicleSpec = t.spec.look.kind === 'bus' || t.spec.look.kind === 'rickshaw' || t.spec.look.kind === 'auto'
          ? t.spec
          : { ...t.spec, look: { ...t.spec.look, body: COLOURS[Math.floor(rand() * COLOURS.length)] } };
        const model = new VehicleModel(spec);
        model.root.traverse((o) => {
          if ((o as THREE.Mesh).isMesh) o.castShadow = true;
        });
        // the driver
        const look: Appearance = randomAppearance(rand);
        const drv = new PersonModel(look);
        drv.setSeated(true, spec.balance ? BIKE_RIDER_POSE : undefined);
        drv.root.position.set(spec.seat.x, spec.seat.y, spec.seat.z);
        drv.root.scale.setScalar(spec.seat.scale * look.scale);
        model.root.add(drv.root);
        this.root.add(model.root);
        const body = physics.world.createRigidBody(R.RigidBodyDesc.kinematicPositionBased().setTranslation(0, -100, 0));
        physics.world.createCollider(R.ColliderDesc.cuboid(spec.half.x, spec.half.y, spec.half.z).setTranslation(0, spec.colliderY ?? 0, 0), body);
        const dir: 1 | -1 = k % 2 ? -1 : 1;
        this.cars.push({
          id: id++, spec, model, body, road: ri, s: ((k + 0.5) / n) * path.len, dir, v: t.vmax * 0.6, vmax: t.vmax * (0.85 + 0.3 * rand()),
          lane: this.laneOf(ri), x: 0, z: 0, yaw: 0, wait: 0, y: 0, pitch: 0,
        });
      }
    });
    for (const c of this.cars) this.place(c, 0, 0, 0);
  }

  private laneOf(ri: number): number {
    return Math.min(1.8, this.widths[ri] / 4);
  }

  /** `others` = absolute positions the traffic stops for (player, Jeep); `ox`, `oz` = floating origin. */
  update(dt: number, others: THREE.Vector3[], ox: number, oz: number, eye?: THREE.Vector3): void {
    dt = Math.min(dt, 0.1);
    for (const c of this.cars) {
      // far away (fog): not drawn (they keep driving)
      if (eye) c.model.root.visible = Math.hypot(c.x - eye.x, c.z - eye.z) < 500;
      const path = this.paths[c.road];
      const hx = Math.sin(c.yaw);
      const hz = Math.cos(c.yaw);
      // free road ahead?
      let gap = Infinity;
      const look = (x: number, z: number, wide: number) => {
        const dx = x - c.x;
        const dz = z - c.z;
        const ahead = dx * hx + dz * hz;
        const side = Math.abs(-dx * hz + dz * hx);
        if (ahead > 0 && ahead < 30 && side < wide) gap = Math.min(gap, ahead);
      };
      for (const o of this.cars) {
        if (o === c) continue;
        // two cars that see each other at a crossing: the lower id goes first
        const dx = c.x - o.x;
        const dz = c.z - o.z;
        const seesMe = dx * Math.sin(o.yaw) + dz * Math.cos(o.yaw) > 0 && Math.abs(-dx * Math.cos(o.yaw) + dz * Math.sin(o.yaw)) < 2.2;
        if (seesMe && o.dir !== c.dir && o.road !== c.road && c.id < o.id) continue;
        if (o.road === c.road && o.dir !== c.dir) continue; // the other lane
        look(o.x, o.z, 2.2);
      }
      for (const p of others) look(p.x, p.z, 2.6);
      const len = c.spec.half.z * 2;
      const want = c.wait > 0 ? 0 : Math.max(0, Math.min(c.vmax, (gap - len - 4) * 0.7));
      c.v += Math.max(-6 * dt, Math.min(2 * dt, want - c.v));
      c.wait = Math.max(0, c.wait - dt);
      c.s += c.dir * c.v * dt;
      // the road end (a few metres short of it: the end is often a junction): stop and turn round into the other lane. The
      // lane offset is measured from the travel direction, so it changes sign with `dir`: the car does not jump across, it
      // eases over while it turns (yaw rate limited)
      const end = Math.min(6, path.len * 0.1);
      if (c.s >= path.len - end || c.s <= end) {
        c.s = Math.max(end, Math.min(path.len - end, c.s));
        c.dir = c.dir === 1 ? -1 : 1;
        c.lane = -c.lane;
        c.v = 0;
        c.wait = 3.5;
      }
      this.place(c, dt, ox, oz);
    }
  }

  private place(c: Car, dt: number, ox: number, oz: number): void {
    const path = this.paths[c.road];
    const p = this.p;
    // aim a few metres ahead so the corners are rounded
    path.at(c.s + c.dir * 5, p);
    const tx = p.tx * c.dir;
    const tz = p.tz * c.dir;
    const lane = this.laneOf(c.road);
    c.lane += (lane - c.lane) * Math.min(1, dt * 1.5);
    path.at(c.s, p);
    const ptx = p.tx * c.dir;
    const ptz = p.tz * c.dir;
    // left of the travel direction (x east, z south): (tz, -tx)
    c.x = p.x + ptz * c.lane;
    c.z = p.z - ptx * c.lane;
    const yaw = Math.atan2(tx, tz);
    let d = yaw - c.yaw;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    // turn rate limited: a slow U-turn at the road end (about 3.5 s for half a turn, while it eases into the other lane),
    // no snapping round
    const rate = Math.max(0.9, c.v / 4);
    c.yaw = dt > 0 ? c.yaw + Math.max(-rate * dt, Math.min(rate * dt, d * Math.min(1, dt * 3))) : yaw;
    const t = this.terrain;
    const wb = c.spec.wheelbaseHalf;
    const sx = Math.sin(c.yaw);
    const sz = Math.cos(c.yaw);
    const hf = t.heightAt(c.x + sx * wb, c.z + sz * wb);
    const hb = t.heightAt(c.x - sx * wb, c.z - sz * wb);
    const y0 = (hf + hb) / 2 - groundY(c.spec);
    const p0 = Math.max(-0.18, Math.min(0.18, -Math.atan2(hf - hb, 2 * wb)));
    // eased: a step in the ground (road edge, drain) tips the car a little, it does not jump
    const k = dt > 0 ? Math.min(1, dt * 6) : 1;
    c.y += (y0 - c.y) * k;
    c.pitch += (p0 - c.pitch) * k;
    const y = c.y;
    this.e.set(c.pitch, c.yaw, 0);
    const m = c.model.root;
    m.position.set(c.x, y, c.z);
    m.rotation.copy(this.e);
    for (const w of c.model.wheels) w.spin.rotation.x += (c.v * dt) / c.spec.wheelRadius;
    this.q.setFromEuler(this.e);
    c.body.setNextKinematicTranslation({ x: c.x - ox, y, z: c.z - oz });
    c.body.setNextKinematicRotation({ x: this.q.x, y: this.q.y, z: this.q.z, w: this.q.w });
  }
}

interface Walker {
  model: PersonModel;
  site: number;
  node: number;
  prev: number;
  next: number;
  x: number;
  z: number;
  wait: number;
  pace: number;
}

/**
 * Plant staff: engineers (white helmet, orange vest) and operators walk along the internal roads of the WTP and the intake,
 * stopping now and then. What they do at each unit comes later.
 */
export class SiteStaff {
  readonly root = new THREE.Group();
  private nodes: { x: number; z: number; nb: number[] }[][] = [];
  private walkers: Walker[] = [];

  constructor(
    sites: LifeSite[],
    private terrain: SiteTerrain,
  ) {
    this.root.name = 'site-staff';
    let rnd = 777;
    const rand = () => ((rnd = (rnd * 16807) % 2147483647) / 2147483647);
    sites.forEach((site, si) => {
      // a walking graph: the road points every ~8 m, joined along each road and where roads meet (< 6 m)
      const nodes: { x: number; z: number; nb: number[] }[] = [];
      for (const pts of site.paths) {
        let last = -1;
        for (let i = 1; i < pts.length; i++) {
          const [ax, az] = pts[i - 1];
          const [bx, bz] = pts[i];
          const n = Math.max(1, Math.round(Math.hypot(bx - ax, bz - az) / 8));
          for (let k = i === 1 ? 0 : 1; k <= n; k++) {
            nodes.push({ x: ax + ((bx - ax) * k) / n, z: az + ((bz - az) * k) / n, nb: [] });
            const cur = nodes.length - 1;
            if (last >= 0) {
              nodes[cur].nb.push(last);
              nodes[last].nb.push(cur);
            }
            last = cur;
          }
        }
      }
      for (let a = 0; a < nodes.length; a++) {
        for (let b = a + 1; b < nodes.length; b++) {
          if (nodes[a].nb.includes(b)) continue;
          if (Math.hypot(nodes[a].x - nodes[b].x, nodes[a].z - nodes[b].z) < 6) {
            nodes[a].nb.push(b);
            nodes[b].nb.push(a);
          }
        }
      }
      this.nodes.push(nodes);
      if (!nodes.length) return;
      for (let k = 0; k < site.staff; k++) {
        const look: Appearance = site.plain
          ? randomAppearance(rand)
          : k % 3 === 0 ? ENGINEER_LOOK : { ...randomAppearance(rand), headwear: 'helmet', headwearColor: k % 2 ? 0xf2c230 : 0xf4f2ea, vest: true };
        const model = new PersonModel(look);
        model.root.traverse((o) => {
          if ((o as THREE.Mesh).isMesh) o.castShadow = true;
        });
        this.root.add(model.root);
        const node = Math.floor(rand() * nodes.length);
        this.walkers.push({ model, site: si, node, prev: -1, next: node, x: nodes[node].x, z: nodes[node].z, wait: 1 + rand() * 6, pace: 1.0 + rand() * 0.4 });
      }
    });
  }

  update(dt: number, eye?: THREE.Vector3): void {
    dt = Math.min(dt, 0.1);
    for (const w of this.walkers) {
      // people further than 200 m are too small to see: not drawn, not animated (they keep walking)
      const seen = !eye || Math.hypot(w.x - eye.x, w.z - eye.z) < 200;
      w.model.root.visible = seen;
      const nodes = this.nodes[w.site];
      let speed = 0;
      if (w.wait > 0) w.wait -= dt;
      else {
        const goal = nodes[w.next];
        const dx = goal.x - w.x;
        const dz = goal.z - w.z;
        const d = Math.hypot(dx, dz);
        if (d < 0.3) {
          // at a node: sometimes stop for a while, then carry on (not straight back unless it is a dead end)
          w.prev = w.node;
          w.node = w.next;
          const nb = nodes[w.node].nb;
          const fwd = nb.filter((n) => n !== w.prev);
          const pick = fwd.length ? fwd : nb;
          w.next = pick.length ? pick[Math.floor(Math.random() * pick.length)] : w.node;
          if (Math.random() < 0.12) w.wait = 3 + Math.random() * 9;
        } else {
          const step = Math.min(d, w.pace * dt);
          w.x += (dx / d) * step;
          w.z += (dz / d) * step;
          speed = w.pace;
          w.model.setHeading(Math.atan2(dx, dz), dt);
        }
      }
      if (!seen) continue;
      w.model.root.position.set(w.x, this.terrain.heightAt(w.x, w.z), w.z);
      w.model.update(dt, speed, speed > 0 ? 'walk' : 'idle');
    }
  }
}
