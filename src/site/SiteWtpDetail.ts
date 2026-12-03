import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { PhysicsWorld } from '../physics/PhysicsWorld';
import type { SkyUniforms } from '../water/WaterMaterial';
import { Batch } from './SiteIntake';
import type { SiteWtp } from './SiteWtp';
import { WtpFlow } from './WtpFlow';
import { GRATINGS, UNDER_WATER } from './WtpGratings';
import { buildSettlers } from './WtpSettlers';

/**
 * Details on the SketchUp treatment block (all in model coordinates: y = 0 at RL +6.80, x from the filter end to the chemical
 * building, z across), from public/site/wtp_detail.json (tools/wtp/make_wtp_detail.py):
 *  - SS-304 hand rails (KWSP2-AWTP-C-05 typical hand rail: 900 high, Ø50 top rail, Ø40 bottom rail, Ø25 balusters, Ø50 posts at
 *    1200 on 100 x 100 x 6 plates) round the block and along every walkway edge over the open basins (C-02 top plan);
 *  - water in the open basins: flocculation +13.80 (turbid, flocs forming), sedimentation +13.78, launders +13.76;
 *  - the eight rapid sand filters (KWSP2-AWTP-FIL-C-02/03, C-06): 175 mm under-drain slab, 450 mm gravel (single pebbles,
 *    seen with U), 1250 mm sand (a grained, uneven bed), two wash-water troughs per filter (1056 wide, bottom +10.05, lip +10.77),
 *    and the backwash cycle: filtering (max WL +11.96) -> drain down to +9.75 -> air scour (bubbles boil through the bed) ->
 *    water wash from the backwash overhead tank (bed expands, dirty water over the trough lips) -> refill -> filtering.
 *    One filter at a time is washed automatically, in turn; `backwash(i)` starts one (for SCADA later).
 */

export interface WtpDetailData {
  top: number;
  /** Rail lines x0, z0, x1, z1 [, walkway level (default `top`)]. */
  rails: number[][];
  /** Tops of the floc baffle walls (x0, z0, x1, z1) at `top`: the deck clip took them off the model. */
  caps?: [number, number, number, number][];
  /** Walkway slabs added to the model: x0, z0, x1, z1, top level, thickness. */
  slabs?: [number, number, number, number, number, number][];
  /** Columns under the Parshall walkways: x, z, underside (down to the chemical building roof +4.25). */
  posts?: [number, number, number][];
  filters: { name: string; x0: number; z0: number; x1: number; z1: number; gallery: 1 | -1 }[];
  basins: { name: string; kind: 'floc' | 'sed' | 'clear'; r: [number, number, number, number]; y: number }[];
}

const SS304 = 0xc9ced3;
const RCC = 0xb7b2a6;
const GRAVEL_PALETTE = [0x8a7f6e, 0x6f675a, 0x9b9282, 0x5d564c, 0xa39985, 0x7a6f5f, 0x8f8576, 0x4f4a43];

// filter levels (model y = RL - 6.80), KWSP2-AWTP-C-06 / FIL-C-02
const SLAB_TOP = 1.175; // under-drain slab 1.000 .. 1.175
const GRAVEL_TOP = 1.625; // 450 mm gravel
const SAND_TOP = 2.875; // 1250 mm sand
const WL_MAX = 5.16; // +11.96
const WL_MIN = 2.95; // +9.75
const TROUGH_BOT = 3.25; // +10.05
const TROUGH_LIP = 3.97; // +10.77
const EXPAND = 0.25; // bed expansion in the water wash (20 %)
// filter run (declining head over the bed shown as the rising water level: constant rate, rising level control)
const WL_START = 4.2; // clean bed level (+11.00)
const HL_CLEAN = 0.35; // m, clean bed headloss
const HL_MAX = 1.8; // m, terminal headloss: backwash (the level is then at the max +11.96)
const RUN_DESIGN = 1800; // s of game time from clean to the terminal headloss at the design rate (about a day pressed)
const RUN_MAX = 2100; // s: backwash by the clock even if the headloss is lower
const Q_DESIGN = 1560 / 8; // m3/h a filter
const NTU_LIMIT = 0.9; // filtrate turbidity: backwash on a breakthrough

export type FilterState = 'filtering' | 'draining' | 'air scour' | 'water wash' | 'refill';
const DURATION: Record<FilterState, number> = { filtering: Infinity, draining: 35, 'air scour': 50, 'water wash': 80, refill: 45 };
const NEXT: Record<FilterState, FilterState> = { filtering: 'draining', draining: 'air scour', 'air scour': 'water wash', 'water wash': 'refill', refill: 'filtering' };

// ------------------------------------------------------------------ tank water (procedural ripples, no texture)
const WATER_VERT = /* glsl */ `
#include <fog_pars_vertex>
varying vec3 vW;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vW = w.xyz;
  vec4 mvPosition = viewMatrix * w;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;
const WATER_FRAG = /* glsl */ `
#include <fog_pars_fragment>
uniform float uTime, uTurb, uChurn, uOpacity;
uniform vec2 uFlow;
uniform vec3 uClear, uDirty, uHorizon, uZenith, uSunColor, uSunDir;
varying vec3 vW;
float h(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float n(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h(i), h(i + vec2(1.0, 0.0)), f.x), mix(h(i + vec2(0.0, 1.0)), h(i + vec2(1.0, 1.0)), f.x), f.y);
}
float wave(vec2 p) {
  vec2 q = p - uFlow * uTime;
  float a = n(q * 2.5 + uTime * 0.25) * 0.5 + n(q * 6.0 - uTime * 0.4) * 0.3 + n(q * 13.0 + uTime * 0.9) * 0.2;
  a += uChurn * (n(p * 5.0 + vec2(0.0, uTime * 3.0)) * 0.8 + n(p * 12.0 - uTime * 5.0) * 0.6);
  return a;
}
void main() {
  vec2 p = vW.xz;
  float e = 0.03;
  float dx = (wave(p + vec2(e, 0.0)) - wave(p - vec2(e, 0.0))) / (2.0 * e);
  float dz = (wave(p + vec2(0.0, e)) - wave(p - vec2(0.0, e))) / (2.0 * e);
  float amp = 0.012 + uChurn * 0.08;
  vec3 N = normalize(vec3(-dx * amp, 1.0, -dz * amp));
  vec3 V = normalize(cameraPosition - vW);
  float fr = 0.02 + 0.98 * pow(1.0 - max(dot(N, V), 0.0), 5.0);
  vec3 R = reflect(-V, N);
  vec3 sky = mix(uHorizon, uZenith, clamp(R.y, 0.0, 1.0));
  vec3 body = mix(uClear, uDirty, uTurb);
  float dayK = clamp(dot(uZenith, vec3(0.3, 0.59, 0.11)) * 2.5, 0.06, 1.0); // dark water at night
  body *= dayK;
  float foam = uChurn * smoothstep(0.5, 0.85, n(p * 7.0 + vec2(uTime * 2.0, -uTime * 1.3)) * 0.6 + n(p * 19.0 - uTime * 4.0) * 0.4);
  vec3 col = mix(body, sky, fr * 0.65);
  col += uSunColor * pow(max(dot(R, normalize(uSunDir)), 0.0), 180.0) * 1.5;
  col = mix(col, vec3(0.86, 0.84, 0.78) * dayK, foam * 0.85);
  float a = max(mix(uOpacity, 0.97, uTurb), foam);
  gl_FragColor = vec4(col, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}`;

function tankWater(sky: SkyUniforms, time: { value: number }, clear: number, dirty: number, turb: number, opacity: number): THREE.ShaderMaterial {
  const m = new THREE.ShaderMaterial({
    vertexShader: WATER_VERT,
    fragmentShader: WATER_FRAG,
    uniforms: THREE.UniformsUtils.merge([
      THREE.UniformsLib.fog,
      {
        uTurb: { value: turb },
        uChurn: { value: 0 },
        uOpacity: { value: opacity },
        uFlow: { value: new THREE.Vector2(0, 0) },
        uClear: { value: new THREE.Color(clear) },
        uDirty: { value: new THREE.Color(dirty) },
      },
    ]),
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: true,
  });
  m.uniforms.uTime = time;
  m.uniforms.uHorizon = sky.uHorizon;
  m.uniforms.uZenith = sky.uZenith;
  m.uniforms.uSunColor = sky.uSunColor;
  m.uniforms.uSunDir = sky.uSunDir;
  return m;
}

// ------------------------------------------------------------------ sand: a grained, uneven bed (geometry + per-grain colour)
function sandMaterial(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.97, metalness: 0 });
  m.userData.ground = true; // U: see the gravel through it
  m.userData.uExpand = { value: 0 };
  m.userData.uFluid = { value: 0 };
  m.userData.uTime = { value: 0 };
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uExpand = m.userData.uExpand;
    sh.uniforms.uFluid = m.userData.uFluid;
    sh.uniforms.uTime = m.userData.uTime;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uExpand, uFluid, uTime;\nvarying vec3 vSand;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vSand = position;
        transformed.y += uExpand + uFluid * 0.035 * (sin(position.x * 7.0 + uTime * 5.0) * sin(position.z * 6.0 - uTime * 4.3));`,
      );
    // grains of 0.6 .. 1.2 mm: each cell its own shade (quartz light, some dark), drawn from the position, no image texture
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSand;\nfloat gh(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }')
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        vec2 gp = vSand.xz / 0.0009;
        vec2 gc = floor(gp);
        float g1 = gh(gc), g2 = gh(gc + 17.3);
        vec2 gf = fract(gp) - 0.5;
        float edge = smoothstep(0.5, 0.32, max(abs(gf.x), abs(gf.y)));
        float shade = mix(0.72, 1.18, g1) * mix(0.85, 1.0, edge);
        if (g2 > 0.93) shade *= 0.45;
        diffuseColor.rgb *= shade;`,
      );
  };
  return m;
}

function sandGeometry(w: number, d: number, seed: number): THREE.BufferGeometry {
  const sx = Math.round(w / 0.05);
  const sz = Math.round(d / 0.05);
  const g = new THREE.PlaneGeometry(w, d, sx, sz);
  g.rotateX(-Math.PI / 2);
  const p = g.attributes.position;
  const col = new Float32Array(p.count * 3);
  const r = rng(seed);
  // craters left by the last wash and a gentle undulation (a few cm), colour of filter sand (light brown-grey) varying
  const craters = Array.from({ length: 14 }, () => [(r() - 0.5) * w, (r() - 0.5) * d, 0.12 + r() * 0.25, 0.01 + r() * 0.025]);
  const base = new THREE.Color(0xc2ab84);
  const c = new THREE.Color();
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const z = p.getZ(i);
    let y = 0.012 * Math.sin(x * 2.3 + seed) * Math.sin(z * 1.9 - seed) + 0.006 * Math.sin(x * 7.1 + z * 5.3) + (r() - 0.5) * 0.004;
    for (const [cx, cz, cr, cd] of craters) {
      const q = Math.hypot(x - cx, z - cz) / cr;
      if (q < 1.4) y += q < 1 ? -cd * (1 - q * q) : cd * 0.4 * (1.4 - q) * (q - 1) * 6;
    }
    p.setY(i, y);
    c.copy(base).offsetHSL((r() - 0.5) * 0.02, (r() - 0.5) * 0.06, (r() - 0.5) * 0.06 - y * 1.5);
    col[i * 3] = c.r;
    col[i * 3 + 1] = c.g;
    col[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}

/** One tile of the gravel bed top (0.75 x 0.55 m): single pebbles 18 .. 45 mm, packed, each its own colour. */
function gravelTile(seed: number): THREE.BufferGeometry {
  const r = rng(seed);
  const parts: THREE.BufferGeometry[] = [];
  const W = 0.75;
  const D = 0.55;
  const step = 0.03;
  const c = new THREE.Color();
  for (let x = step / 2; x < W; x += step) {
    for (let z = step / 2; z < D; z += step) {
      const s = 0.009 + r() * 0.0135;
      const g = new THREE.OctahedronGeometry(1, 0);
      g.scale(s * (0.9 + r() * 0.5), s * (0.55 + r() * 0.3), s * (0.9 + r() * 0.4));
      g.rotateY(r() * Math.PI);
      g.rotateX((r() - 0.5) * 0.6);
      g.translate(x - W / 2 + (r() - 0.5) * step * 0.8, -s * 0.3 + (r() - 0.5) * 0.012, z - D / 2 + (r() - 0.5) * step * 0.8);
      const n = g.attributes.position.count;
      const col = new Float32Array(n * 3);
      c.setHex(GRAVEL_PALETTE[Math.floor(r() * GRAVEL_PALETTE.length)]).offsetHSL(0, 0, (r() - 0.5) * 0.08);
      for (let i = 0; i < n; i++) col.set([c.r, c.g, c.b], i * 3);
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      g.deleteAttribute('uv');
      parts.push(g);
    }
  }
  const m = mergeGeometries(parts, false)!;
  m.computeVertexNormals();
  return m;
}

function rng(seed: number): () => number {
  let s = (seed * 2654435761) >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) % 100000) / 100000;
  };
}

// ------------------------------------------------------------------ one rapid sand filter
class FilterBay {
  state: FilterState = 'filtering';
  t = 0;
  level = WL_START;
  /** headloss over the bed, m; run time since the last wash, s; flow through the bed, m3/h; filtrate turbidity, NTU */
  hl = HL_CLEAN;
  run = 0;
  q = 0;
  ntu = 0.2;
  /** why a backwash is due ('' = not due) and since when (s of game time) */
  due = '';
  dueAt = 0;
  washes = 0;
  private level0 = WL_START;
  private since = 999; // s since the filter came back to filtering (ripening)
  turb = 0.03;
  expand = 0;
  churn = 0;
  readonly water: THREE.Mesh;
  readonly troughWater: THREE.Mesh[] = [];
  private bubbles: THREE.Points;
  private bub: Float32Array;
  private bubV: Float32Array;
  readonly sandMat: THREE.MeshStandardMaterial;
  private wmat: THREE.ShaderMaterial;

  constructor(
    readonly name: string,
    readonly b: WtpDetailData['filters'][number],
    group: THREE.Group,
    sky: SkyUniforms,
    time: { value: number },
    seed: number,
    gravel: THREE.BufferGeometry[],
    gravelMat: THREE.Material,
    readonly gravelMeshes: THREE.Object3D[],
  ) {
    const w = b.x1 - b.x0;
    const d = b.z1 - b.z0;
    const cx = (b.x0 + b.x1) / 2;
    const cz = (b.z0 + b.z1) / 2;
    // sand bed
    this.sandMat = sandMaterial();
    const sand = new THREE.Mesh(sandGeometry(w, d, seed), this.sandMat);
    sand.position.set(cx, SAND_TOP, cz);
    sand.receiveShadow = true;
    group.add(sand);
    // gravel top: tiles of single pebbles (seen through the sand with U)
    const tw = 0.75;
    const td = 0.55;
    const nx = Math.round(w / tw);
    const nz = Math.round(d / td);
    const per = gravel.map(() => [] as THREE.Matrix4[]);
    const r = rng(seed + 99);
    for (let i = 0; i < nx; i++)
      for (let k = 0; k < nz; k++) {
        const m = new THREE.Matrix4().makeRotationY(r() < 0.5 ? 0 : Math.PI);
        m.setPosition(b.x0 + (i + 0.5) * (w / nx), GRAVEL_TOP, b.z0 + (k + 0.5) * (d / nz));
        m.scale(new THREE.Vector3(w / nx / tw, 1, d / nz / td));
        per[Math.floor(r() * gravel.length)].push(m);
      }
    gravel.forEach((g, gi) => {
      if (!per[gi].length) return;
      const im = new THREE.InstancedMesh(g, gravelMat, per[gi].length);
      per[gi].forEach((m, j) => im.setMatrixAt(j, m));
      im.visible = false;
      group.add(im);
      gravelMeshes.push(im);
    });
    // the water in the filter box
    this.wmat = tankWater(sky, time, 0x6f9590, 0x6b5638, this.turb, 0.2);
    const wg = new THREE.PlaneGeometry(w, d);
    wg.rotateX(-Math.PI / 2);
    this.water = new THREE.Mesh(wg, this.wmat);
    this.water.position.set(cx, this.level, cz);
    this.water.renderOrder = 3;
    group.add(this.water);
    // dirty water running in the two wash-water troughs (only in the wash)
    for (const tx of troughXs(b)) {
      const tg = new THREE.PlaneGeometry(0.756, d - 0.15);
      tg.rotateX(-Math.PI / 2);
      const m = new THREE.Mesh(tg, this.wmat);
      m.position.set(tx, TROUGH_LIP - 0.12, cz + b.gallery * 0.075);
      m.visible = false;
      m.renderOrder = 3;
      group.add(m);
      this.troughWater.push(m);
    }
    // air-scour bubbles: rising from the bed to the surface
    const N = 900;
    this.bub = new Float32Array(N * 3);
    this.bubV = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      this.bub.set([b.x0 + 0.1 + r() * (w - 0.2), SAND_TOP + r() * (WL_MIN + 0.2 - SAND_TOP), b.z0 + 0.1 + r() * (d - 0.2)], i * 3);
      this.bubV[i] = 0.5 + r() * 0.6;
    }
    const bg = new THREE.BufferGeometry();
    bg.setAttribute('position', new THREE.BufferAttribute(this.bub, 3));
    this.bubbles = new THREE.Points(bg, bubbleMaterial());
    this.bubbles.visible = false;
    this.bubbles.frustumCulled = false;
    this.bubbles.renderOrder = 4;
    group.add(this.bubbles);
  }

  start(): boolean {
    if (this.state !== 'filtering') return false;
    this.state = 'draining';
    this.t = 0;
    this.level0 = this.level;
    return true;
  }

  /** seconds left in the wash (all steps after this one) */
  get washLeft(): number {
    let t = DURATION[this.state] - this.t;
    for (let s = NEXT[this.state]; s !== 'filtering'; s = NEXT[s]) t += DURATION[s];
    return Math.max(0, t);
  }

  /** Start the run part way (so the filters do not all come due together). */
  preRun(run: number): void {
    this.run = run;
    this.hl = HL_CLEAN + ((HL_MAX - HL_CLEAN) * run) / RUN_DESIGN;
    this.level = this.levelFor(this.hl);
  }

  private levelFor(hl: number): number {
    return WL_START + ((WL_MAX - WL_START) * Math.max(0, hl - HL_CLEAN)) / (HL_MAX - HL_CLEAN);
  }

  /** The filtering part of the run: headloss up with the load, the level with it, the filtrate turbidity; the reason a wash is due. */
  private filter(dt: number, inTurb: number, now: number): void {
    const load = this.q / Q_DESIGN;
    if (this.q > 1) {
      this.run += dt;
      this.hl += (((HL_MAX - HL_CLEAN) / RUN_DESIGN) * load ** 1.5 * (0.6 + 0.8 * inTurb)) * dt;
    }
    this.since += dt;
    const end = Math.max(0, (this.run / RUN_MAX - 0.8) / 0.2);
    const ripen = 0.7 * Math.exp(-this.since / 45);
    this.ntu = 0.18 + 0.1 * inTurb + 0.7 * end * end + ripen;
    const target = this.levelFor(this.hl);
    this.level += (target - this.level) * Math.min(1, dt * 0.5);
    this.turb = 0.03 + 0.12 * Math.min(1, (this.hl - HL_CLEAN) / (HL_MAX - HL_CLEAN));
    if (!this.due) {
      const why = this.hl >= HL_MAX ? 'headloss' : this.run >= RUN_MAX ? 'run time' : this.ntu > NTU_LIMIT && this.since > 300 ? 'turbidity' : '';
      if (why) {
        this.due = why;
        this.dueAt = now;
      }
    }
  }

  update(dt: number, time: number, inTurb = 0.3): void {
    this.t += dt;
    if (this.t >= DURATION[this.state]) {
      this.state = NEXT[this.state];
      this.t = 0;
      if (this.state === 'filtering') {
        // a clean bed: the run starts again
        this.run = 0;
        this.hl = HL_CLEAN;
        this.due = '';
        this.since = 0;
        this.washes++;
      }
    }
    const k = Math.min(1, this.t / DURATION[this.state]);
    const ease = (a: number, b: number, f: number) => a + (b - a) * f * f * (3 - 2 * f);
    let churn = 0;
    switch (this.state) {
      case 'filtering':
        this.filter(dt, inTurb, time);
        this.expand = Math.max(0, this.expand - dt * 0.05);
        break;
      case 'draining': // the outlet valve open, the inlet shut: the water goes down through the bed to just over the sand
        this.level = ease(this.level0, WL_MIN, k);
        break;
      case 'air scour': // air blower on: the bed boils, the dirt comes loose
        this.level = WL_MIN + 0.04 * Math.min(1, this.t / 4);
        churn = Math.min(1, this.t / 3) * (k > 0.94 ? (1 - k) / 0.06 : 1);
        this.turb = Math.min(0.85, this.turb + dt * 0.03);
        break;
      case 'water wash': // backwash water from the overhead tank: the bed expands, the dirty water spills into the troughs
        this.level = Math.min(TROUGH_LIP + 0.03, WL_MIN + 0.04 + this.t * 0.09);
        this.expand = Math.min(EXPAND, this.t * 0.03) * (k > 0.93 ? (1 - k) / 0.07 : 1);
        churn = 0.25 * Math.min(1, this.t / 5) * (1 - k);
        if (this.level >= TROUGH_LIP) this.turb = Math.max(0.15, this.turb - dt * 0.008);
        break;
      case 'refill': // back to filtering: the inlet opens again, the water rises to the working level
        this.level = ease(TROUGH_LIP + 0.03, WL_START, k);
        this.turb = Math.max(0.03, this.turb - dt * 0.004);
        this.expand = 0;
        break;
    }
    this.churn = churn;
    this.water.position.y = this.level;
    const u = this.wmat.uniforms;
    u.uTurb.value = this.turb;
    u.uChurn.value = churn;
    for (const m of this.troughWater) m.visible = this.state === 'water wash' && this.level >= TROUGH_LIP;
    this.sandMat.userData.uExpand.value = this.expand;
    this.sandMat.userData.uFluid.value = this.state === 'water wash' ? this.expand / EXPAND : churn * 0.5;
    this.sandMat.userData.uTime.value = time;
    // bubbles
    this.bubbles.visible = this.state === 'air scour' && churn > 0.02;
    if (this.bubbles.visible) {
      const top = this.level - 0.01;
      const b = this.b;
      for (let i = 0; i < this.bubV.length; i++) {
        let y = this.bub[i * 3 + 1] + this.bubV[i] * dt * (0.6 + churn);
        if (y > top) {
          y = SAND_TOP + this.expand + Math.random() * 0.02;
          this.bub[i * 3] = b.x0 + 0.1 + Math.random() * (b.x1 - b.x0 - 0.2);
          this.bub[i * 3 + 2] = b.z0 + 0.1 + Math.random() * (b.z1 - b.z0 - 0.2);
        }
        this.bub[i * 3] += (Math.random() - 0.5) * 0.01;
        this.bub[i * 3 + 1] = y;
      }
      (this.bubbles.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      (this.bubbles.material as THREE.ShaderMaterial).uniforms.uAlpha.value = Math.min(1, churn * 1.4);
    }
  }
}

function bubbleMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uAlpha: { value: 1 } },
    vertexShader: /* glsl */ `
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = clamp((18.0 + 22.0 * fract(sin(position.x * 91.7 + position.z * 37.3) * 4375.85)) / -mv.z, 1.0, 9.0);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uAlpha;
      void main() {
        vec2 c = gl_PointCoord - 0.5;
        float r = length(c);
        if (r > 0.5) discard;
        float ring = smoothstep(0.5, 0.36, r) * (0.45 + 0.55 * smoothstep(0.2, 0.45, r));
        gl_FragColor = vec4(vec3(0.93, 0.96, 0.97), ring * 0.85 * uAlpha);
      }`,
    transparent: true,
    depthWrite: false,
  });
}

/** Centres (model x) of the two wash-water troughs of a filter: 597 | 1056 | 1194 | 1056 | 597 across the 4.50 m bay. */
function troughXs(b: { x0: number; x1: number }): number[] {
  const s = (b.x1 - b.x0) / 4.5;
  return [b.x0 + (0.597 + 0.528) * s, b.x0 + (0.597 + 1.056 + 1.194 + 0.528) * s];
}

// ------------------------------------------------------------------ the whole block
export class SiteWtpDetail {
  /** In model coordinates: a child of the model. */
  readonly local = new THREE.Group();
  /** Merged hand rails and troughs (scene coordinates of the WTP root). */
  readonly root = new THREE.Group();
  readonly filters: FilterBay[] = [];
  private time = { value: 0 };
  private gravelMeshes: THREE.Object3D[] = [];
  /** Automatic backwash: a filter is washed when its headloss, run time or filtrate turbidity says so, one at a time. */
  auto = true;
  /** plant flow into the Parshall flume, m3/h (the plant control) */
  flow = 1560;
  /** raw water turbidity factor 0..1 (dirtier water clogs the filters sooner) */
  inTurb = 0.3;
  /** events for the SCADA log */
  onEvent?: (text: string, alarm?: boolean) => void;
  private flowSim?: WtpFlow;
  private washQueue: number[] = [];

  constructor(model: THREE.Object3D, d: WtpDetailData, physics: PhysicsWorld, site: SiteWtp, sky: SkyUniforms) {
    this.local.name = 'wtp-detail';
    this.root.name = 'wtp-detail-static';
    model.add(this.local);
    model.updateMatrix();
    const f = model.matrix.clone(); // model -> WTP root
    const B = new Batch(physics, physics.world.createRigidBody(physics.RAPIER.RigidBodyDesc.fixed()));
    this.buildRails(d, f, B);
    this.buildWalkways(d, f, B);
    this.buildGratings(f, B, sky);
    // plate settlers and V-notch launders in the sedimentation basins (SED-C-01 / C-02)
    this.local.add(buildSettlers(d.basins.filter((b) => b.kind === 'sed').map((b) => ({ z0: b.r[1], z1: b.r[3] }))));
    // moving water from the Parshall flume to the filter inlet channel
    this.flowSim = new WtpFlow(this.local, model, d, sky, this.time);
    // basins (now drawn by WtpFlow with the flow; kept here only if the flow could not be built)
    for (const bs of this.flowSim ? [] : d.basins) {
      const [x0, z0, x1, z1] = bs.r;
      const mat =
        bs.kind === 'floc'
          ? tankWater(sky, this.time, 0x4a5a3a, 0x6f6646, 0.55, 0.85)
          : bs.kind === 'sed'
            ? tankWater(sky, this.time, 0x2c5550, 0x5d5a40, 0.18, 0.75)
            : tankWater(sky, this.time, 0x24504c, 0x5d5a40, 0.05, 0.7);
      mat.uniforms.uFlow.value.set(bs.kind === 'clear' ? -0.15 : -0.04, 0);
      const g = new THREE.PlaneGeometry(x1 - x0, z1 - z0);
      g.rotateX(-Math.PI / 2);
      const m = new THREE.Mesh(g, mat);
      m.position.set((x0 + x1) / 2, bs.y, (z0 + z1) / 2);
      m.renderOrder = 3;
      this.local.add(m);
    }
    // filters
    const gravel = [1, 2, 3].map((s) => gravelTile(s));
    const gravelMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, flatShading: true });
    d.filters.forEach((fb, i) => {
      this.filters.push(new FilterBay(fb.name, fb, this.local, sky, this.time, 11 + i * 7, gravel, gravelMat, this.gravelMeshes));
      // under-drain slab (175) on the distribution channel, and the two wash-water troughs
      const cx = (fb.x0 + fb.x1) / 2;
      const cz = (fb.z0 + fb.z1) / 2;
      const w = fb.x1 - fb.x0;
      const dd = fb.z1 - fb.z0;
      B.box(f, cx, 1.0, cz, w, SLAB_TOP - 1.0, dd, RCC, false);
      for (const tx of troughXs(fb)) {
        const L = dd;
        B.box(f, tx, TROUGH_BOT, cz, 1.056, 0.15, L, RCC); // floor
        B.box(f, tx - 0.453, TROUGH_BOT, cz, 0.15, TROUGH_LIP - TROUGH_BOT, L, RCC); // walls
        B.box(f, tx + 0.453, TROUGH_BOT, cz, 0.15, TROUGH_LIP - TROUGH_BOT, L, RCC);
        B.box(f, tx, TROUGH_BOT, fb.gallery > 0 ? fb.z0 + 0.075 : fb.z1 - 0.075, 0.756, TROUGH_LIP - TROUGH_BOT, 0.15, RCC); // closed end
      }
      const c = new THREE.Vector3(cx, d.top + 1.8, cz).applyMatrix4(f);
      site.label(fb.name, c.x, c.y, c.z);
    });
    B.finish(this.root);
    // the filters part way into their runs, about 4 min apart, so the washes come in turn
    this.filters.forEach((fb, i) => fb.preRun(Math.max(0, RUN_DESIGN - 60 - i * 225)));
    // ?wash=N: start the backwash of filter N at once (to watch it)
    const w = new URLSearchParams(location.search).get('wash');
    if (w !== null) {
      const i = Math.max(0, Math.min(this.filters.length - 1, Number(w) || 0));
      this.backwash(i);
      // &washt=S: and run S seconds of it straight away
      const t0 = Number(new URLSearchParams(location.search).get('washt') ?? 0);
      if (t0 > 0) {
        this.update(0, 0);
        for (let t = 0; t < t0; t += 0.5) this.update(0.5, t);
      }
    }
  }

  /** Baffle wall caps, the 700 walkway between the floc units and the 1200 walkways round the Parshall flume box (RCC, walkable). */
  private buildWalkways(d: WtpDetailData, f: THREE.Matrix4, B: Batch): void {
    const parts: THREE.BufferGeometry[] = [];
    const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => {
      const g = new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0);
      g.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
      parts.push(g.toNonIndexed());
    };
    for (const [x0, z0, x1, z1] of d.caps ?? []) box(x0, d.top - 0.02, z0, x1, d.top, z1);
    for (const [x0, z0, x1, z1, y, t] of d.slabs ?? []) {
      box(x0, y - t, z0, x1, y, z1);
      B.collider(f, (x0 + x1) / 2, y - t, (z0 + z1) / 2, x1 - x0, t, z1 - z0);
    }
    for (const [x, z, y] of d.posts ?? []) box(x - 0.15, 4.25, z - 0.15, x + 0.15, y, z + 0.15);
    if (!parts.length) return;
    const g = mergeGeometries(parts.map((p) => {
      for (const a of Object.keys(p.attributes)) if (a !== 'position' && a !== 'normal') p.deleteAttribute(a);
      return p;
    }), false)!;
    const m = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ color: RCC }));
    m.castShadow = true;
    m.receiveShadow = true;
    this.local.add(m);
  }

  /**
   * SS-304L gratings in the walkway holes (WtpGratings, p140): a frame, 30 x 5 bearing bars at 33 mm and cross bars at 100 mm,
   * top flush with the walkway; a collider so you walk over them; the channel water under them.
   */
  private buildGratings(f: THREE.Matrix4, B: Batch, sky: SkyUniforms): void {
    const top = 7.12;
    const parts: THREE.BufferGeometry[] = [];
    const bar = (cx: number, cz: number, w: number, d: number, h: number) => {
      const g = new THREE.BoxGeometry(w, h, d);
      g.translate(cx, top - h / 2, cz);
      parts.push(g.toNonIndexed());
    };
    for (const [x0, z0, x1, z1] of GRATINGS) {
      const w = x1 - x0;
      const d = z1 - z0;
      const cx = (x0 + x1) / 2;
      const cz = (z0 + z1) / 2;
      // frame (angle 40 x 40)
      bar(cx, z0 + 0.02, w, 0.04, 0.04);
      bar(cx, z1 - 0.02, w, 0.04, 0.04);
      bar(x0 + 0.02, cz, 0.04, d, 0.04);
      bar(x1 - 0.02, cz, 0.04, d, 0.04);
      // bearing bars along the longer side, cross bars along the other
      const alongX = w >= d;
      const span = alongX ? d : w;
      const len = alongX ? w : d;
      for (let t = 0.033; t < span - 0.02; t += 0.033) {
        if (alongX) bar(cx, z0 + t, w - 0.06, 0.005, 0.03);
        else bar(x0 + t, cz, 0.005, d - 0.06, 0.03);
      }
      for (let t = 0.1; t < len - 0.05; t += 0.1) {
        if (alongX) bar(x0 + t, cz, 0.006, d - 0.06, 0.012);
        else bar(cx, z0 + t, w - 0.06, 0.006, 0.012);
      }
      B.collider(f, cx, top - 0.04, cz, w, 0.04, d);
    }
    for (const p of parts) for (const a of Object.keys(p.attributes)) if (a !== 'position' && a !== 'normal') p.deleteAttribute(a);
    const g = mergeGeometries(parts, false)!;
    const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: 0xb9bec4, metalness: 0.7, roughness: 0.4 }));
    m.castShadow = true;
    this.local.add(m);
    // channel water under the gratings
    const wm = tankWater(sky, this.time, 0x4f6a60, 0x6a6446, 0.35, 0.9);
    (wm.uniforms.uFlow.value as THREE.Vector2).set(-0.3, 0);
    for (const [x0, z0, x1, z1, y] of UNDER_WATER) {
      const pg = new THREE.PlaneGeometry(x1 - x0, z1 - z0);
      pg.rotateX(-Math.PI / 2);
      pg.translate((x0 + x1) / 2, y, (z0 + z1) / 2);
      const wmesh = new THREE.Mesh(pg, wm);
      wmesh.renderOrder = 3;
      this.local.add(wmesh);
    }
  }

  /** SS-304 hand rail along every line: posts at <= 1.2 m, top rail Ø50 at 900, bottom rail Ø40, Ø25 balusters, base plates. */
  private buildRails(d: WtpDetailData, f: THREE.Matrix4, B: Batch): void {
    const y0 = d.top;
    const parts: THREE.BufferGeometry[] = [];
    const tube = (ax: number, ay: number, az: number, bx: number, by: number, bz: number, r: number, seg: number) => {
      const a = new THREE.Vector3(ax, ay, az);
      const b = new THREE.Vector3(bx, by, bz);
      const L = a.distanceTo(b);
      const g = new THREE.CylinderGeometry(r, r, L, seg, 1, true);
      g.translate(0, L / 2, 0);
      g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize()));
      g.translate(ax, ay, az);
      parts.push(g);
    };
    for (const [x0, z0, x1, z1, yr] of d.rails) {
      const y0 = yr ?? d.top;
      const L = Math.hypot(x1 - x0, z1 - z0);
      const ux = (x1 - x0) / L;
      const uz = (z1 - z0) / L;
      const bays = Math.max(1, Math.ceil(L / 1.2));
      tube(x0, y0 + 0.875, z0, x1, y0 + 0.875, z1, 0.025, 8); // top rail Ø50
      tube(x0, y0 + 0.13, z0, x1, y0 + 0.13, z1, 0.02, 6); // bottom rail Ø40
      for (let i = 0; i <= bays; i++) {
        const s = (L * i) / bays;
        const px = x0 + ux * s;
        const pz = z0 + uz * s;
        tube(px, y0, pz, px, y0 + 0.9, pz, 0.025, 8); // post Ø50
        const plate = new THREE.BoxGeometry(0.1, 0.006, 0.1);
        plate.translate(px, y0 + 0.003, pz);
        parts.push(plate);
        if (i === bays) break;
        const n = Math.max(1, Math.round(L / bays / 0.2) - 1);
        for (let k = 1; k <= n; k++) {
          const q = s + ((L / bays) * k) / (n + 1);
          tube(x0 + ux * q, y0 + 0.15, z0 + uz * q, x0 + ux * q, y0 + 0.85, z0 + uz * q, 0.0125, 5); // baluster Ø25
        }
      }
      // keep people on the walkway: a thin collider along the line
      const cx = (x0 + x1) / 2;
      const cz = (z0 + z1) / 2;
      B.collider(f, cx, y0, cz, Math.abs(x1 - x0) + 0.06, 1.0, Math.abs(z1 - z0) + 0.06);
    }
    const g = mergeGeometries(parts.map((p) => (p.index ? p.toNonIndexed() : p)).map((p) => {
      for (const a of Object.keys(p.attributes)) if (a !== 'position') p.deleteAttribute(a);
      return p;
    }), false)!;
    g.computeVertexNormals();
    const rail = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: SS304, metalness: 0.75, roughness: 0.32 }));
    rail.castShadow = true;
    this.local.add(rail);
  }

  /** Start the backwash of filter i (0..7) now, or queue it if another filter is being washed. */
  backwash(i: number): boolean {
    const f = this.filters[i];
    if (!f || f.state !== 'filtering') return false;
    if (this.filters.some((x) => x.state !== 'filtering')) {
      if (!this.washQueue.includes(i)) this.washQueue.push(i);
      this.onEvent?.(`${f.name}: backwash queued`);
      return true;
    }
    this.washQueue = this.washQueue.filter((x) => x !== i);
    f.start();
    this.onEvent?.(`${f.name}: backwash started (headloss ${f.hl.toFixed(2)} m, run ${(f.run / 60).toFixed(0)} min${f.due ? ', ' + f.due : ''})`);
    return true;
  }

  /** U: the sand drawn see-through (its material is a "ground" one) and the gravel bed under it shown. */
  setXray(on: boolean): void {
    for (const m of this.gravelMeshes) m.visible = on;
  }

  update(dt: number, time: number): void {
    this.time.value = time;
    this.flowSim?.setFlow(this.flow);
    // the flow shares out over the filters on line (a filter in its wash takes none)
    const on = this.filters.filter((f) => f.state === 'filtering');
    for (const f of this.filters) f.q = f.state === 'filtering' && on.length ? this.flow / on.length : 0;
    // backwash: queued ones first, then (auto) the one longest due; never two at a time
    const busy = this.filters.some((f) => f.state !== 'filtering');
    if (!busy) {
      if (this.washQueue.length) this.backwash(this.washQueue[0]);
      else if (this.auto) {
        const due = this.filters.filter((f) => f.due).sort((a, b) => a.dueAt - b.dueAt)[0];
        if (due) {
          this.onEvent?.(`${due.name}: backwash due (${due.due})`, due.due === 'turbidity');
          this.backwash(this.filters.indexOf(due));
        }
      }
    }
    for (const f of this.filters) {
      const was = f.state;
      f.update(dt, time, this.inTurb);
      if (was !== 'filtering' && f.state === 'filtering') this.onEvent?.(`${f.name}: back in service after the wash`);
    }
  }

  /** Model point (x, y, z) in the coordinates of `root` (the site). */
  sitePos(x: number, y: number, z: number, root: THREE.Object3D): THREE.Vector3 {
    root.updateMatrixWorld(true);
    return root.worldToLocal(this.local.localToWorld(new THREE.Vector3(x, y, z)));
  }

  /** Filtrate turbidity of the filters on line, flow-weighted (NTU). */
  get filtrate(): number {
    const on = this.filters.filter((f) => f.q > 0);
    const q = on.reduce((a, f) => a + f.q, 0);
    return q > 0 ? on.reduce((a, f) => a + f.ntu * f.q, 0) / q : 0;
  }
}
