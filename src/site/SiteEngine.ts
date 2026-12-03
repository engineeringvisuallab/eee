import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { Config } from '../core/Config';
import { EventBus, type Bus, type EngineEvents } from '../core/EventBus';
import { GameLoop } from '../core/GameLoop';
import { Time } from '../core/Time';
import { SHADOW_SPECS } from '../core/ShadowQuality';
import { PhysicsWorld } from '../physics/PhysicsWorld';
import { InputManager } from '../input/InputManager';
import { CameraController } from '../camera/CameraController';
import { OrbitCamera } from '../camera/OrbitCamera';
import { FirstPersonCamera } from '../camera/FirstPersonCamera';
import { DriverCamera } from '../camera/DriverCamera';
import { Player } from '../characters/Player';
import { Vehicle, type DriveInput } from '../vehicles/Vehicle';
import { JEEP } from '../vehicles/VehicleSpec';
import { Environment } from '../environment/Environment';
import { FloatingOrigin } from '../world/FloatingOrigin';
import { setSitePlayable, setSiteRect, playableOvershoot } from '../world/WorldGrid';
import type { TerrainGenerator, TerrainPhysics } from '../terrain';
import { SiteTerrain, loadSiteData } from './SiteTerrain';
import { SiteWorld, type SiteLayout } from './SiteWorld';
import { SiteHud, type SiteMapData } from './SiteHud';
import { SiteStaff, SiteTraffic, type LifeRoad } from './SiteLife';
import { SiteRoads, offsetLine } from './SiteRoads';
import { setSiteHoles, setSiteTerrainOrigin } from './SiteTerrainMaterial';
import { SiteWtp, shapeWtpGround, type WtpPlan } from './SiteWtp';
import { polyDistance, type Pool } from './SiteTerrain';
import { SiteIntake, shapeIntakeGround } from './SiteIntake';
import { SitePipes, type PipesData } from './SitePipes';
import { SiteWtpDetail, type WtpDetailData } from './SiteWtpDetail';
import { SiteAdmin, type AdminData } from './SiteAdmin';
import { SiteWarehouse } from './SiteWarehouse';
import { SiteChemical } from './SiteChemical';
import { SiteLights } from './SiteLights';
import { siteFetch } from './siteFetch';
import { PlantControl } from './PlantControl';
import { SiteCwr, cwrPlace, shapeCwrGround } from './SiteCwr';
import { SiteOht } from './SiteOht';
import { ScadaPanel } from './ScadaPanel';
import { SiteIntakeMech } from './SiteIntakeMech';

/** Start point: just outside the WTP main gate (set from wtp.json, local metres). */
const PERF = new URLSearchParams(location.search).has('perf');
let START = { x: -268, z: 200 };
/** Tree kinds used for the WTP planting (TreeAssets kind indices, same as site.json). */
const WTP_TREE_KINDS = [0, 3, 8, 11, 15];

/**
 * AFILGATE WTP SITE: a small engine that reuses the game's player, cameras, Jeep, water, trees and houses on the real site
 * (COP90 DEM + satellite image + carved Bhairab River). Nothing else of the game is loaded.
 */
export class SiteEngine {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private bus: Bus = new EventBus<EngineEvents>();
  private time = new Time();
  private loop: GameLoop;
  private input: InputManager;
  private cams: CameraController;
  private orbit: OrbitCamera;
  private firstPerson: FirstPersonCamera;
  private fpActive = false;
  /** Eye view wanted (default on): first person on foot, driver's seat in the Jeep. */
  private wantEye = true;
  private eyeW = new THREE.Vector3();
  private player: Player;
  private jeep: Vehicle;
  private driving = false;
  private env: Environment;
  private world: SiteWorld;
  private hud: SiteHud;
  private drive: DriveInput = { throttle: false, brake: false, steer: 0, handbrake: false };
  private tmp = new THREE.Vector3();
  private origin: FloatingOrigin;
  private wtp: SiteWtp;
  private intake?: SiteWtp;
  private intakeMech?: SiteIntakeMech;
  private wtpDetail?: SiteWtpDetail;
  private admin?: SiteAdmin;
  private warehouse?: SiteWarehouse;
  private chemical?: SiteChemical;
  private lights!: SiteLights;
  private plant!: PlantControl;
  private cwr?: SiteCwr;
  private oht?: SiteOht;
  private panel!: ScadaPanel;
  private traffic: SiteTraffic;
  private staff: SiteStaff;
  private lifeP = new THREE.Vector3();
  private lifeJ = new THREE.Vector3();
  private gateP = new THREE.Vector3();
  private gateJ = new THREE.Vector3();

  static async create(container: HTMLElement, progress: (f: number, msg: string) => void): Promise<SiteEngine> {
    const base = import.meta.env.BASE_URL + 'site/';
    progress(0.15, 'Loading physics and DEM…');
    const bus = new EventBus<EngineEvents>();
    const [physics, data, layout, plan, intake, pipes, wtpDetail, admin, street] = await Promise.all([
      PhysicsWorld.create(bus),
      loadSiteData(base),
      siteFetch('site.json').then((r) => r.json() as Promise<SiteLayout>),
      siteFetch('wtp.json').then((r) => r.json() as Promise<WtpPlan>),
      siteFetch('intake.json').then((r) => r.json() as Promise<WtpPlan>),
      siteFetch('pipes.json').then((r) => r.json() as Promise<PipesData>),
      siteFetch('wtp_detail.json').then((r) => r.json() as Promise<WtpDetailData>).catch(() => undefined),
      siteFetch('admin.json').then((r) => r.json() as Promise<AdminData>).catch(() => undefined),
      siteFetch('streetlights.json').then((r) => r.json() as Promise<{ poles: [number, number, number][]; height: number }>).catch(() => undefined),
    ]);
    // without admin.json the simple admin block of the plan is drawn
    if (!admin) plan.detailed = (plan.detailed ?? []).filter((id) => id !== 'admin');
    progress(0.4, 'Loading the WTP model…');
    const model = plan.model
      ? await siteFetch(plan.model.file)
          .then((r) => r.arrayBuffer())
          .then((b) => new GLTFLoader().parseAsync(b, ''))
          .then((g) => g.scene)
          .catch(() => undefined)
      : undefined;
    progress(0.5, 'Building terrain, river, trees and houses…');
    await new Promise((r) => setTimeout(r, 30));
    const terrain = new SiteTerrain(data);
    // roads on a +6.50 m embankment (the WTP pad level), sloping up to the intake level (+7.00) over the last 40 m to the intake
    const ROAD_LEVEL = 6.5;
    const roadLevel = (x: number, z: number): number => {
      const d = polyDistance(intake.boundary, x, z);
      let k = Math.max(0, Math.min(1, 1 - d / 40));
      k = k * k * (3 - 2 * k);
      return ROAD_LEVEL + (intake.pad - ROAD_LEVEL) * k;
    };
    const embank = Object.entries(layout.roads).map(([k, pts]) => ({
      pts,
      width: layout.roadWidths?.[k] ?? 4.5,
      flats: (layout.roadFlats ?? []).filter((f) => f[0] === k).map((f) => [f[1], f[2], f[3]] as [number, number, number]),
    }));
    for (const r of intake.roads) if (polyDistance(intake.boundary, (r.pts[0][0] + r.pts[r.pts.length - 1][0]) / 2, (r.pts[0][1] + r.pts[r.pts.length - 1][1]) / 2) > 0) embank.push({ pts: r.pts, width: r.width, flats: [] });
    terrain.shapeRoads(embank, roadLevel);
    shapeWtpGround(terrain, plan);
    // package 7: the clear water reservoir with the distribution pump house replaces the two plain blocks of the layout
    const cwrAt = cwrPlace(plan);
    if (cwrAt) {
      plan.detailed = [...(plan.detailed ?? []), 'cwr', 'pumphouse', 'oht', 'chlorination', 'electrical', 'generator'];
      shapeCwrGround(terrain, cwrAt);
    }
    shapeWtpGround(terrain, intake);
    const intakePools = intake.civil ? shapeIntakeGround(terrain, intake.civil) : [];
    setSiteHoles(terrain.holes);
    // the WTP replaces whatever the satellite-traced houses/trees had inside the boundary
    layout.houses = layout.houses.filter((h) => polyDistance(plan.boundary, h.x, h.z) > 4);
    layout.trees = layout.trees.filter((tr) => polyDistance(plan.boundary, tr.x, tr.z) > 2);
    layout.houses = layout.houses.filter((h) => polyDistance(intake.boundary, h.x, h.z) > 4);
    layout.trees = layout.trees.filter((tr) => polyDistance(intake.boundary, tr.x, tr.z) > 2);
    // site roads that run outside a boundary (e.g. the existing BC road by the intake) are painted on the terrain
    layout.roadWidths = { ...(layout.roadWidths ?? {}) };
    for (const r of intake.roads) {
      const [ax, az] = r.pts[0];
      const [bx, bz] = r.pts[r.pts.length - 1];
      if (polyDistance(intake.boundary, (ax + bx) / 2, (az + bz) / 2) > 0) {
        layout.roads['intake:' + r.name] = r.pts;
        layout.roadWidths['intake:' + r.name] = r.width;
      }
    }
    plan.trees.forEach(([x, z], i) => layout.trees.push({ x, z, k: WTP_TREE_KINDS[i % WTP_TREE_KINDS.length], s: 0.5 + ((i * 37) % 20) / 100, r: (i * 2.399) % 6.283 }));
    // start outside the main gate, facing it
    const g = plan.gate;
    const ex = g.b[0] - g.a[0], ez = g.b[1] - g.a[1];
    const el = Math.hypot(ex, ez) || 1;
    let nx = ez / el, nz = -ex / el;
    if (polyDistance(plan.boundary, g.x[0] + nx * 5, g.x[1] + nz * 5) < 0) { nx = -nx; nz = -nz; }
    START = { x: g.x[0] + nx * 16, z: g.x[1] + nz * 16 };
    return new SiteEngine(container, bus, physics, terrain, layout, base, plan, { nx, nz }, model, intake, intakePools, pipes, wtpDetail, admin, street);
  }

  private constructor(
    private container: HTMLElement,
    bus: Bus,
    private physics: PhysicsWorld,
    private terrain: SiteTerrain,
    layout: SiteLayout,
    base: string,
    plan: WtpPlan,
    gateOut: { nx: number; nz: number },
    model?: THREE.Object3D,
    intake?: WtpPlan,
    intakePools: Pool[] = [],
    pipes?: PipesData,
    wtpDetail?: WtpDetailData,
    admin?: AdminData,
    street?: { poles: [number, number, number][]; height: number },
  ) {
    this.bus = bus;
    const t = terrain;
    setSiteRect([t.x0, t.x1, t.z0, t.z1]);
    setSitePlayable(t.meta.play ?? null);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    // at most 1.25 device pixels per CSS pixel: a 2x laptop screen would shade 2.5 times more pixels (heat, fan)
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.25));
    this.renderer.setSize(container.clientWidth, container.clientHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    container.appendChild(this.renderer.domElement);

    this.camera = new THREE.PerspectiveCamera(Config.camera.fov, container.clientWidth / container.clientHeight, 0.3, 6000);
    this.scene.add(this.camera);
    this.env = new Environment(this.scene);
    this.env.setTimeMode('day');
    // a 280 m shadow box round the camera in a 2048 map: the same sharpness as 600 m in 4096, a quarter of the shadow pixels and far fewer
    // objects in the shadow pass
    this.env.applyShadow('medium', { ...SHADOW_SPECS.medium, size: 2048, extent: 140 });

    const root = new THREE.Group();
    this.scene.add(root);
    this.origin = new FloatingOrigin(root, bus);
    this.world = new SiteWorld(terrain, layout, physics, this.env.skyUniforms, base, this.renderer);
    root.add(this.world.root);
    this.wtp = new SiteWtp(terrain, plan, physics, this.env.skyUniforms, model);
    const cwrAt = cwrPlace(plan);
    if (cwrAt) {
      this.cwr = new SiteCwr(cwrAt, physics, this.wtp);
      root.add(this.cwr.root);
    }
    // overhead tank 400 m3 (p17, p18, pipes p111): staging with the stair inside, platform, gallery, the tank and its water
    if (plan.oht) {
      this.oht = new SiteOht({ x: plan.oht.x, z: plan.oht.z, yaw: plan.yaw, gl: plan.pad }, physics, this.wtp);
      root.add(this.oht.root);
    }
    root.add(this.wtp.root);
    // hand rails, water in the basins, the filter beds and their backwash cycle (on the SketchUp block)
    if (model && wtpDetail) {
      this.wtpDetail = new SiteWtpDetail(model, wtpDetail, physics, this.wtp, this.env.skyUniforms);
      this.wtp.root.add(this.wtpDetail.root);
    }
    // chemical / chlorine room equipment (CF-M-01/02, CS-M-01/02) in the SketchUp block, Water ATM (WA-M-01)
    if (model) {
      const atm = plan.detailed?.includes('water-atm') ? plan.structures.find((s) => s.id === 'water-atm') : undefined;
      this.chemical = new SiteChemical(model, physics, this.wtp, atm, plan.pad);
      this.wtp.root.add(this.chemical.root);
    }
    // warehouse (KWSP2-AFI-WTP-WAR-A-01, S-01 .. S-09)
    const whRect = plan.structures.find((s) => s.id === 'warehouse');
    if (whRect && plan.detailed?.includes('warehouse')) {
      this.warehouse = new SiteWarehouse(whRect, physics, this.wtp, plan.pad);
      this.wtp.root.add(this.warehouse.root);
    }
    // admin building with the SCADA room (KWSP2-AFIL-ADM-A-01 .. A-20)
    const adminRect = plan.structures.find((s) => s.id === 'admin');
    if (admin && adminRect) {
      this.admin = new SiteAdmin(admin, adminRect, physics, this.wtp);
      root.add(this.admin.root);
      const det = this.wtpDetail;
      if (det) this.admin.scada.source.filters = () => det.filters.map((f) => f.state);
    }
    // AI traffic on the site roads, staff walking in the plant (what they do there comes later)
    // the three roads of the map: surfaces, poles and wires, banners, speed breakers
    const roads = new SiteRoads(layout, terrain, physics);
    root.add(roads.root);
    const kinds = layout.roadKinds ?? {};
    // (the short gate links are not driven: the traffic stays on the through roads)
    const lifeRoads: LifeRoad[] = Object.entries(layout.roads)
      .filter(([k]) => kinds[k] !== 'link' && !k.startsWith('intake:'))
      .map(([k, pts]) => ({ pts, width: layout.roadWidths?.[k] ?? 4.5, kind: kinds[k] }));
    this.traffic = new SiteTraffic(lifeRoads, terrain, physics);
    root.add(this.traffic.root);
    const inside = (poly: [number, number][], pts: [number, number][]) => pts.some(([x, z]) => polyDistance(poly, x, z) < 1);
    this.staff = new SiteStaff(
      [
        { name: 'WTP', paths: plan.roads.filter((r) => inside(plan.boundary, r.pts)).map((r) => r.pts), staff: 6 },
        ...(intake ? [{ name: 'Intake', paths: intake.roads.filter((r) => inside(intake.boundary, r.pts)).map((r) => r.pts), staff: 3 }] : []),
        // people walking along the bazar (Jute Mill road) and by the bus stand on N7, on the road edges
        ...Object.entries(layout.roads)
          .filter(([k]) => kinds[k] === 'bazar' || kinds[k] === 'n7')
          .map(([k, pts]) => {
            const w = layout.roadWidths?.[k] ?? 5;
            const own = kinds[k] === 'bazar' ? pts : busStandStretch(pts, layout);
            return { name: k, paths: [offsetLine(own, w / 2 + 0.6), offsetLine(own, -w / 2 - 0.6)], staff: kinds[k] === 'bazar' ? 22 : 10, plain: true };
          }),
      ],
      terrain,
    );
    root.add(this.staff.root);
    if (intake) {
      this.intake = new SiteWtp(terrain, intake, physics, this.env.skyUniforms);
      root.add(this.intake.root);
      if (intake.civil) {
        this.intake.root.add(new SiteIntake(intake.civil, physics, this.intake, intakePools).root);
        // mechanical: screens, gates, scraper, sludge pump, the four raw water pumps and their valves (M-01 .. M-04)
        this.intakeMech = new SiteIntakeMech(intake.civil, physics, this.intake);
        this.intake.root.add(this.intakeMech.root);
      }
    }
    // raw water main from the intake, WTP yard piping, valve chambers (U: see the buried pipes through the ground)
    const sitePipes = pipes ? new SitePipes(pipes, terrain, physics, this.wtp) : undefined;
    if (sitePipes) root.add(sitePipes.root);
    // electrical: lights, fans and switch boards of the buildings, street light poles (L at a switch board)
    this.lights = new SiteLights(physics);
    this.admin?.wire(this.lights);
    this.chemical?.wire(this.lights);
    this.cwr?.wire(this.lights);
    for (const [x, z, yaw] of street?.poles ?? []) this.lights.pole(x, z, yaw, terrain, street!.height);
    this.lights.finish();
    root.add(this.lights.root);
    // plant control: every pump / valve / gate on site and from the SCADA room, automation and the water balance
    this.plant = new PlantControl();
    const P = this.plant;
    const mech = this.intakeMech;
    for (const pt of mech?.parts ?? []) {
      if (pt.kind === 'meter' || pt.tag === '01EH01' || pt.tag.startsWith('01CV') || pt.tag === '01CS01' || pt.tag === '01FS01') continue;
      const kind = pt.tag === '01TR01' ? 'rake' : pt.kind;
      const on = !['01SG02'].includes(pt.tag) && !pt.tag.startsWith('01RP') && !pt.tag.startsWith('01MV') && pt.tag !== '01SP01';
      P.add({ tag: pt.tag, name: pt.name, area: 'Intake', kind, pos: pt.at, on, auto: !pt.tag.startsWith('01SG') && !pt.tag.startsWith('01BV'), set: mech!.hooks[pt.tag], rate: kind === 'gate' ? 0.05 : undefined });
    }
    for (const v of sitePipes?.valves ?? []) if (v.kind === 'bfv') P.add({ tag: v.tag, name: v.name, area: 'Raw water main', kind: 'valve', pos: v.at, on: true, auto: false });
    for (const pt of this.wtp.iprPump?.parts ?? []) P.add({ tag: pt.tag, name: pt.name, area: 'IPR pumping station', kind: pt.kind, pos: pt.at, on: pt.kind === 'valve', auto: pt.kind === 'pump' });
    const chem = this.chemical;
    for (const pt of chem?.parts ?? []) {
      const i = Number(pt.tag.slice(3)) - 1;
      P.add({
        tag: pt.tag,
        name: pt.name,
        area: 'Chemical / chlorine',
        kind: pt.kind,
        pos: pt.at,
        on: false,
        set: pt.tag.startsWith('MX') ? (f) => (chem!.spinOn[i] = f) : pt.tag.startsWith('DP') ? (f) => (chem!.pulseOn[i] = f) : undefined,
      });
    }
    const cwr = this.cwr;
    for (const pt of cwr?.parts ?? []) P.add({ tag: pt.tag, name: pt.name, area: pt.area ?? 'Distribution', kind: pt.kind, rate: pt.kind === 'breaker' ? 3 : pt.kind === 'genset' ? 0.25 : undefined, pos: pt.at, on: pt.on, auto: pt.auto, set: cwr!.hooks[pt.tag] });
    for (const pt of this.oht?.parts ?? []) P.add({ tag: pt.tag, name: pt.name, area: 'Distribution', kind: pt.kind, pos: pt.at, on: pt.on, auto: pt.auto, set: this.oht!.hooks[pt.tag] });
    P.finish();
    root.add(P.root);
    const det = this.wtpDetail;
    if (det) {
      P.washFilter = (i) => det.backwash(i);
      P.filterStates = () => det.filters.map((f) => f.state);
    }
    if (this.admin) this.admin.scada.source.pumps = () => ['P-1', 'P-2', 'P-3', 'P-4'].map((t) => (P.get(t)?.f ?? 0) > 0.5);
    if (this.admin) this.admin.scada.source.flow = () => P.state.qWtp;
    this.panel = new ScadaPanel(P, this.lights);
    if (new URLSearchParams(location.search).has('scada')) setTimeout(() => this.panel.toggle(true), 20000); // debug: open the panel

    const terrainApi = terrain as unknown as TerrainGenerator;
    const terrainPhysics = { hasColliderAt: () => true } as unknown as TerrainPhysics;

    this.input = new InputManager(this.renderer.domElement, bus);
    this.cams = new CameraController(this.camera, this.input);

    const spawn = new THREE.Vector3(START.x, t.heightAt(START.x, START.z) + Config.player.height / 2 + 0.2, START.z);
    this.player = new Player(
      {
        physics,
        terrain: terrainApi,
        terrainPhysics,
        origin: this.origin,
        scene: this.scene,
        bus,
        input: this.input,
        getCameraYaw: () => this.orbit.yaw,
        getCameraElevation: () => this.orbit.elevation,
        findTree: (wx, wz, reach) => this.world.findTree(wx, wz, reach),
        hint: (text) => this.hud.toast(text),
        isOxygenUnlimited: () => false,
        onBlackout: () => this.hud.toast('😵 Out of breath — brought back to the surface'),
      },
      spawn,
    );
    this.orbit = new OrbitCamera(this.camera, this.input, this.player, physics, terrainApi, this.origin);
    this.cams.setOrbit(this.orbit);
    this.cams.useOrbit();
    this.firstPerson = new FirstPersonCamera(this.camera, this.input, this.player, physics, terrainApi, this.origin, this.orbit, this.camera.fov);
    this.cams.setFirstPersonCamera(this.firstPerson);
    this.cams.setDriverCamera(new DriverCamera(this.camera, this.input, () => (this.driving ? this.jeep : null)));

    // the Jeep, parked on the gate road (on its left half) in front of the player, nose towards the gate
    const jx = START.x - gateOut.nx * 6 - gateOut.nz * 1.6;
    const jz = START.z - gateOut.nz * 6 + gateOut.nx * 1.6;
    this.jeep = new Vehicle({ physics, terrain: terrainApi, origin: this.origin, scene: this.scene, bus }, JEEP, new THREE.Vector3(jx, t.heightAt(jx, jz) + 1.2, jz), Math.atan2(gateOut.nx, gateOut.nz));
    this.orbit.yaw = Math.atan2(gateOut.nx, gateOut.nz);
    this.jeep.setEnabled(true);
    this.jeep.indestructible = true; // on the site no vehicle is damaged or burnt (user)

    const mapRoads: SiteMapData['roads'] = Object.entries(layout.roads).map(([k, pts]) => ({ pts, width: layout.roadWidths?.[k] ?? 6, major: (layout.roadKinds ?? {})[k] !== 'bazar' && !k.startsWith('intake:') }));
    for (const r of plan.roads) mapRoads.push({ pts: r.pts, width: r.width });
    if (intake) for (const r of intake.roads) mapRoads.push({ pts: r.pts, width: r.width });
    const sites: SiteMapData['sites'] = [{ name: 'WTP', poly: plan.boundary }];
    if (intake) sites.push({ name: 'Intake', poly: intake.boundary });
    this.hud = new SiteHud(container, terrain, { roads: mapRoads, sites });
    this.loop = new GameLoop(this.time, this.fixedUpdate, this.render);
    this.loop.maxFps = 60; // 120 / 144 Hz laptop screens: no need to draw twice as often
    window.addEventListener('resize', this.onResize);
  }

  start(): void {
    // ?cam=x,y,z,yawDeg,pitchDeg : open in the free camera at that spot (local metres), handy for sharing a view
    const cam = new URLSearchParams(location.search).get('cam');
    if (cam) {
      const [x, y, z, yaw, pitch] = cam.split(',').map(Number);
      if ([x, y, z].every(Number.isFinite)) {
        this.toggleFreeFly();
        this.camera.position.set(x, y, z);
        this.cams.freeFly.yaw = ((yaw || 0) * Math.PI) / 180;
        this.cams.freeFly.pitch = ((pitch || -20) * Math.PI) / 180;
      }
    }
    // ?xray : open with the ground see-through (as U)
    if (new URLSearchParams(location.search).has('xray')) this.setGroundXray(true);
    this.loop.start();
  }

  private fixedUpdate = (dt: number): void => {
    this.player.fixedUpdate(dt);
    if (this.driving) {
      const k = (c: string) => this.input.isDown(c);
      this.drive.throttle = k('KeyW') || k('ArrowUp');
      this.drive.brake = k('KeyS') || k('ArrowDown');
      this.drive.steer = (k('KeyA') || k('ArrowLeft') ? 1 : 0) - (k('KeyD') || k('ArrowRight') ? 1 : 0);
      const td = this.input.touchDrive;
      if (td.active) {
        if (td.steerAxis !== 0) this.drive.steer = -td.steerAxis;
        if (td.brake) {
          this.drive.brake = true;
          this.drive.throttle = false;
        } else if (td.gas) this.drive.throttle = true;
        else if (td.easy && this.jeep.forwardSpeed < td.cruiseMps) this.drive.throttle = true;
      }
      this.drive.handbrake = k('Space');
    }
    this.jeep.fixedUpdate(dt, this.driving ? this.drive : null);
    this.traffic.update(dt, [this.player.getWorldPosition(this.lifeP), this.jeep.getWorldPosition(this.lifeJ)], this.origin.origin.x, this.origin.origin.z, this.origin.toWorld(this.camera.position, this.eyeW));
    this.physics.step();
    this.player.afterStep();
    this.jeep.afterStep();
  };

  private render = (dt: number, alpha: number): void => {
    const inp = this.input;
    if (inp.touchEnabled) inp.setTouchMode(this.cams.isFreeFly ? 'fly' : this.driving ? 'car' : 'foot', {});
    // F / Enter: get in / out of the Jeep
    if (inp.wasPressed('KeyF') || inp.wasPressed('Enter')) this.toggleJeep();
    if (this.driving) {
      if (inp.wasPressed('KeyE')) this.jeep.powertrain.requestShift(1);
      if (inp.wasPressed('KeyQ')) this.jeep.powertrain.requestShift(-1);
      if (inp.wasPressed('KeyG')) this.jeep.powertrain.auto = !this.jeep.powertrain.auto;
    }
    if (inp.wasPressed('KeyR')) this.jeep.reset();
    // P: eye view (on foot: first person; in the Jeep: driver's seat)
    // the eye view is the default (user): it comes back by itself after swimming, the Jeep or the free camera; P switches it off / on
    if (inp.wasPressed('KeyP')) {
      if (this.driving) {
        this.setDriverView(!this.cams.isDriverView);
        this.wantEye = this.cams.isDriverView;
      } else {
        this.wantEye = !this.fpActive;
        this.setFirstPerson(this.wantEye);
      }
    }
    if (this.fpActive && (this.player.swimming || this.driving || this.cams.isFreeFly)) this.setFirstPerson(false);
    if (this.wantEye && !this.fpActive && !this.driving && !this.player.swimming && !this.cams.isFreeFly) this.setFirstPerson(true);
    if (this.wantEye && this.driving && !this.cams.isDriverView) this.setDriverView(true);
    // V: free camera; T (in free camera): bring the player here
    if (inp.wasPressed('KeyV') && !this.driving) this.toggleFreeFly();
    if (this.cams.isFreeFly && inp.wasPressed('KeyT')) {
      this.origin.toWorld(this.camera.position, this.tmp);
      this.tmp.y = Math.max(this.tmp.y, this.terrain.heightAt(this.tmp.x, this.tmp.z) + 2);
      this.player.teleportTo(this.tmp);
      this.toggleFreeFly();
    }
    if (inp.wasPressed('KeyH')) this.hud.toggleHelp();
    if (inp.wasPressed('KeyM')) this.hud.toggleMap();
    if (inp.wasPressed('KeyU')) this.setGroundXray(!this.xray);
    if (inp.wasPressed('Backslash')) this.env.setTimeMode(this.env.timeMode === 'day' ? 'cycle' : 'day');

    this.player.update(dt, alpha);
    this.staff.update(dt, this.origin.toWorld(this.camera.position, this.eyeW));
    this.intakeMech?.update(dt);
    this.wtpDetail?.update(dt, this.time.elapsed);
    // automatic gates (WTP and intake) open for the player on foot, or for the Jeep while somebody drives it (not for a parked Jeep)
    const near = [this.driving ? this.jeep.getWorldPosition(this.gateJ) : this.player.getWorldPosition(this.gateP)];
    this.wtp.updateGates(dt, near);
    this.intake?.updateGates(dt, near);
    this.admin?.update(dt, near, this.time.elapsed);
    this.warehouse?.update(dt, near);
    this.chemical?.update(dt);
    const lm = this.lights.update(dt, near[0], this.env.lampOn, !this.driving && inp.wasPressed('KeyL'));
    if (lm) this.hud.toast(lm, 2500);
    // O: work the device in reach, or open the SCADA panel at an operator desk
    const oPress = !this.driving && inp.wasPressed('KeyO');
    const atDesk = this.admin?.scadaDesks.some((d) => Math.abs(d.y - near[0].y) < 2 && Math.hypot(d.x - near[0].x, d.z - near[0].z) < 1.8) ?? false;
    if (oPress && (atDesk || this.panel.isOpen)) this.panel.toggle();
    if (atDesk && !this.wasAtDesk) this.hud.toast('🖥 SCADA operator desk — press O for the plant control panel', 3000);
    this.wasAtDesk = atDesk;
    const pm = this.plant.update(dt, near[0], oPress && !atDesk && !this.panel.isOpen);
    if (pm) this.hud.toast(pm, 3000);
    this.panel.update(dt);
    this.cwr?.setLevel(this.plant.state.cwr);
    this.oht?.setLevel(this.plant.state.oht);
    this.jeep.energy = 1; // the site Jeep never runs dry
    this.jeep.tick(dt);
    this.jeep.update(alpha, 0);
    this.orbit.allowUnderwater = this.player.active && !this.player.inVehicle && this.player.swimming;
    this.cams.update(dt);
    if (this.fpActive && this.cams.isFirstPerson) this.player.setLookFacing(this.firstPerson.heading);
    if (this.cams.isFreeFly) this.clampFreeCamera();

    this.env.update(this.camera, dt);
    this.origin.update(this.camera);
    const { x: ox, z: oz } = this.origin.origin;
    this.world.update(this.time.elapsed, ox, oz);
    this.wtp.update(this.time.elapsed, this.camera, ox, oz);
    this.intake?.update(this.time.elapsed, this.camera, ox, oz);
    setSiteTerrainOrigin(this.origin.origin.x, this.origin.origin.z);

    // HUD: where am I (real coordinates)
    const focus = this.cams.isFreeFly ? this.origin.toWorld(this.camera.position, this.tmp) : this.driving ? this.jeep.getWorldPosition(this.tmp) : this.player.getWorldPosition(this.tmp);
    const mode = this.cams.isFreeFly ? 'Free camera' : this.driving ? (this.cams.isDriverView ? 'Jeep · driver eye' : 'Jeep') : this.fpActive ? 'Eye view (walking)' : this.player.swimming ? 'Swimming' : 'Player view';
    const tel = this.driving ? this.jeep.telemetry() : null;
    const yaw = this.cams.isFreeFly ? this.cams.freeFly.yaw : this.orbit.yaw;
    this.jeep.getWorldPosition(this.jeepPos);
    this.hud.update(focus, yaw, mode, tel, this.jeepPos, !this.driving && !this.cams.isFreeFly && this.player.getWorldPosition(this.tmp2).distanceTo(this.jeepPos) < 5);

    this.renderer.render(this.scene, this.camera);
    const PICK = new URLSearchParams(location.search).get('pick');
    if (PICK && this.time.elapsed > 1 && !this.picked) {
      this.picked = true;
      for (const xz of PICK.split(';')) {
        const [x, z] = xz.split(',').map(Number);
        const o = this.origin.toLocal(new THREE.Vector3(x, 200, z));
        const rc = new THREE.Raycaster(o, new THREE.Vector3(0, -1, 0)); rc.camera = this.camera;
        const hits = rc.intersectObjects(this.scene.children, true).slice(0, 4);
        const h0 = hits[0];
        if (h0 && h0.face) {
          const g = (h0.object as THREE.Mesh).geometry;
          const P = g.attributes.position;
          const vs = [h0.face.a, h0.face.b, h0.face.c].map((i) => new THREE.Vector3().fromBufferAttribute(P, i).applyMatrix4(h0.object.matrixWorld)).map((v) => this.origin.toWorld(v, new THREE.Vector3()));
          console.log('PICKFACE ' + vs.map((v) => v.toArray().map((a) => a.toFixed(1)).join(',')).join(' / ') + ' parentChildren=' + h0.object.parent!.children.map((c) => c.name || c.type).join(','));
        }
        console.log('PICK ' + xz + ' h=' + this.terrain.heightAt(x, z).toFixed(2) + ' v=' + this.terrain.visualAt(x, z).toFixed(2) + ' c=' + (this.terrain as unknown as { interp(a: Float32Array, x: number, z: number): number }).interp(this.terrain.collHeights, x, z).toFixed(2) + ' ' + hits.map((h) => { const n: string[] = []; let q: THREE.Object3D | null = h.object; while (q) { n.push(q.name || q.type); q = q.parent; } return h.point.y.toFixed(2) + ':' + n.slice(0, 6).join('<') + '[' + (() => { const b = new THREE.Box3().setFromObject(h.object); return [b.min.x, b.min.z, b.max.x, b.max.z, b.min.y, b.max.y].map((v) => v.toFixed(1)).join(','); })() + ']' + ':' + ((h.object as THREE.Mesh).material as THREE.Material).name; }).join(' | '));
      }
    }
    if (PERF && this.time.elapsed - this.perfT > 3) {
      this.perfT = this.time.elapsed;
      const i = this.renderer.info;
      console.log('PERF ' + JSON.stringify({ calls: i.render.calls, tris: i.render.triangles, geo: i.memory.geometries, tex: i.memory.textures, prog: i.programs?.length }));
    }
    inp.endFrame();
  };
  private xray = false;
  private perfT = 0;
  private picked = false;
  private wasAtDesk = false;
  /** U: the ground (terrain, WTP / intake pads, road surfaces) drawn see-through, to show the buried pipes. */
  private setGroundXray(on: boolean): void {
    this.xray = on;
    this.wtpDetail?.setXray(on);
    const seen = new Set<THREE.Material>();
    this.scene.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
      if (!m) return;
      for (const mat of Array.isArray(m) ? m : [m]) {
        if (!mat.userData.ground || seen.has(mat)) continue;
        seen.add(mat);
        mat.transparent = on;
        mat.opacity = on ? 0.28 : 1;
        mat.depthWrite = !on;
        mat.needsUpdate = true;
      }
    });
  }

  private jeepPos = new THREE.Vector3();
  private overshoot = { x: 0, z: 0 };
  private tmp2 = new THREE.Vector3();

  /** The free camera stays above the ground and inside the satellite image. */
  private clampFreeCamera(): void {
    const p = this.camera.position;
    const t = this.terrain;
    // world = local + floating origin; stay inside the playable area (the river image)
    const ox = this.origin.origin.x;
    const oz = this.origin.origin.z;
    const bo = playableOvershoot(p.x + ox, p.z + oz, 0, this.overshoot);
    p.x -= bo.x;
    p.z -= bo.z;
    const g = Math.max(t.heightAt(p.x + ox, p.z + oz), t.water);
    p.y = Math.max(g + 1.2, Math.min(800, p.y));
  }

  private toggleJeep(): void {
    if (this.cams.isFreeFly) return;
    const v = this.jeep;
    if (this.driving) {
      if (Math.abs(v.forwardSpeed) > 3) {
        this.hud.toast('Slow down to get out');
        return;
      }
      if (this.cams.isDriverView) this.setDriverView(false);
      v.openDoor(1.1);
      v.doorPosition(this.tmp);
      const g = Math.max(this.terrain.heightAt(this.tmp.x, this.tmp.z), this.terrain.water);
      this.tmp.y = g + Config.player.height / 2 + 0.3;
      v.removeDriver();
      v.occupied = false;
      this.driving = false;
      this.player.setInVehicle(false);
      this.player.teleportTo(this.tmp);
      this.orbit.setTarget(this.player, Config.orbit.distance, Config.orbit.minDistance, Config.orbit.maxDistance);
      return;
    }
    this.player.getWorldPosition(this.tmp);
    v.getWorldPosition(this.tmp2);
    if (this.tmp.distanceTo(this.tmp2) > 5) {
      this.hud.toast('Walk to the Jeep first (the 🚙 marker on the map)');
      return;
    }
    if (this.fpActive) this.setFirstPerson(false);
    v.openDoor(0.9);
    v.seatDriver('player');
    v.occupied = true;
    v.setEnabled(true);
    this.driving = true;
    this.player.setInVehicle(true);
    const cam = v.spec.camera ?? { dist: 9, min: 5, max: 28 };
    this.orbit.setTarget(v, cam.dist, cam.min, cam.max);
  }

  private setDriverView(on: boolean): void {
    if (on) {
      if (this.cams.enterDriverView()) this.jeep.setPlayerVisible(false);
    } else {
      this.cams.exitDriverView();
      this.jeep.setPlayerVisible(true);
    }
  }

  private setFirstPerson(on: boolean): void {
    if (on) {
      const p = this.player;
      if (this.fpActive || !p.ready || p.inVehicle || p.swimming || this.cams.isFreeFly) return;
      if (!this.cams.enterFirstPerson()) return;
      this.fpActive = true;
      p.model.setFirstPerson(true);
      p.setLookFacing(this.firstPerson.heading);
    } else {
      if (!this.fpActive) return;
      this.fpActive = false;
      this.cams.exitFirstPerson();
      this.player.model.setFirstPerson(false);
      this.player.setLookFacing(null);
    }
  }

  private toggleFreeFly(): void {
    if (this.fpActive) this.setFirstPerson(false);
    this.cams.toggle();
    this.player.active = !this.cams.isFreeFly;
  }

  private onResize = (): void => {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  };
}

/** Nearest point of a polyline and the unit direction of that segment (start -> end). */
function nearestOnRoad(poly: [number, number][], x: number, z: number): { x: number; z: number; dx: number; dz: number } {
  let best = { x, z, dx: 0, dz: -1 };
  let bd = Infinity;
  for (let i = 0; i + 1 < poly.length; i++) {
    const [ax, az] = poly[i];
    const [bx, bz] = poly[i + 1];
    const vx = bx - ax;
    const vz = bz - az;
    const L2 = vx * vx + vz * vz || 1;
    const u = Math.max(0, Math.min(1, ((x - ax) * vx + (z - az) * vz) / L2));
    const px = ax + vx * u;
    const pz = az + vz * u;
    const d = Math.hypot(px - x, pz - z);
    if (d < bd) {
      bd = d;
      const L = Math.sqrt(L2);
      best = { x: px, z: pz, dx: vx / L, dz: vz / L };
    }
  }
  return best;
}

/** The part of N7 within ~250 m of the bus stand (where the mill road leaves it): the busy stretch with shops. */
function busStandStretch(pts: [number, number][], layout: SiteLayout): [number, number][] {
  const mill = Object.entries(layout.roads).find(([k]) => (layout.roadKinds ?? {})[k] === 'bazar');
  if (!mill) return pts;
  const [mx, mz] = mill[1][0];
  return pts.filter(([x, z]) => Math.hypot(x - mx, z - mz) < 250);
}
