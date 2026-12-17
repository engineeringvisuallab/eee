import { View2D } from './View2D';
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
import { setSitePlayable, setSiteRect, playableOvershoot, insidePlayable } from '../world/WorldGrid';
import { FarTerrain } from './FarTerrain';
import { LandLayer } from './LandLayer';
import { Pipes3D } from './Pipes3D';
import { SatelliteGround } from './SatelliteGround';
import type { TerrainGenerator, TerrainPhysics } from '../terrain';
import { SiteTerrain, loadSiteData } from './SiteTerrain';
import { SiteWorld, type SiteLayout } from './SiteWorld';
import { SiteHud, type SiteMapData } from './SiteHud';
import { SiteStaff, SiteTraffic, type LifeRoad } from './SiteLife';
import { SiteRoads, offsetLine } from './SiteRoads';
import { setSiteHoles, setSiteTerrainOrigin } from './SiteTerrainMaterial';
import { SiteWtp, shapeWtpGround, type WtpPlan } from './SiteWtp';
import { wtpCwOutlet } from './WtpModelParts';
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
import { NightLamps } from '../vehicles/VehicleLights';
import { VehicleAudio } from '../vehicles/VehicleAudio';
import { SiteAudio, type Source } from './SiteAudio';
import { SiteTour, type TourStop } from './SiteTour';
import { SettingsPanel } from './SettingsPanel';
import { TeleportMenu } from './TeleportMenu';
import { Settings, LABEL_NEXT } from './SiteSettings';
import { ScadaPanel } from './ScadaPanel';
import { SiteIntakeMech } from './SiteIntakeMech';
import { SiteIntakeHouse } from './SiteIntakeHouse';
import { buildPlanChambers, digPlanChambers } from './ValveChamber';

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
  private view2d?: View2D;
  private far?: FarTerrain;
  private land?: LandLayer;
  private net3d?: Pipes3D;
  private sat?: SatelliteGround;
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
  private audio?: SiteAudio;
  private tour!: SiteTour;
  private settings!: SettingsPanel;
  private teleport?: TeleportMenu;
  private jeepAudio = new VehicleAudio();
  private earW = new THREE.Vector3();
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
    // valve chambers on the raw water main / yard piping: you can climb down into them (ValveChamber)
    SitePipes.digChambers(pipes, terrain);
    // the flow meter / gate valve chambers of the WTP layout too
    plan.detailed = [...(plan.detailed ?? []), ...digPlanChambers(plan.structures, plan.pad, terrain)];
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
    // ?night / ?cycle: start in that mode (\ cycles day -> night -> day-night cycle)
    const q0 = new URLSearchParams(location.search);
    this.env.setTimeMode(q0.has('night') ? 'night' : q0.has('cycle') ? 'cycle' : 'day', true);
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
      this.cwr = new SiteCwr(cwrAt, physics, this.wtp, model ? wtpCwOutlet(plan) : undefined);
      root.add(this.cwr.root);
    }
    // overhead tank 400 m3 (p17, p18, pipes p111): staging with the stair inside, platform, gallery, the tank and its water
    if (plan.oht) {
      this.oht = new SiteOht({ x: plan.oht.x, z: plan.oht.z, yaw: plan.yaw, gl: plan.pad }, physics, this.wtp);
      root.add(this.oht.root);
    }
    root.add(this.wtp.root);
    buildPlanChambers(plan.structures, plan.pad, terrain, physics, this.wtp.root);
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
    this.traffic = new SiteTraffic(lifeRoads.slice(0, 0), terrain, physics) /* no AI vehicles, people only (user) */;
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
      // the pump house block is built from its drawings (SiteIntakeHouse), not as plain boxes
      const house = intake.civil ? intake.structures.find((s) => s.id === 'pumproom') : undefined;
      if (house) intake.detailed = [...(intake.detailed ?? []), 'pumproom', 'control', 'office', 'toilet'];
      this.intake = new SiteWtp(terrain, intake, physics, this.env.skyUniforms);
      root.add(this.intake.root);
      if (intake.civil) {
        this.intake.root.add(new SiteIntake(intake.civil, physics, this.intake, intakePools).root);
        // mechanical: screens, gates, scraper, sludge pump, the four raw water pumps and their valves (M-01 .. M-04)
        this.intakeMech = new SiteIntakeMech(intake.civil, physics, this.intake);
        this.intake.root.add(this.intakeMech.root);
        if (house) this.intake.root.add(new SiteIntakeHouse(house, physics, this.intake).root);
      }
    }
    // raw water main from the intake, WTP yard piping, valve chambers (U: see the buried pipes through the ground)
    // raw water from the IPR pumping station to the Parshall flume (KWSP2-AWTP-YP-M-01; plan of the flume, WTP-M): the four
    // pump mains drop into a buried DN600 header, which runs to the back of the flume box, rises there and splits into the
    // two pipes that come in through the back wall of the inlet chamber
    const iprOut = this.wtp.iprPump?.outlets ?? [];
    if (pipes && this.wtpDetail && iprOut.length) {
      const det = this.wtpDetail;
      const sp = (x: number, y: number, z: number) => det.sitePos(x, y, z, root);
      const foot = sp(52.75, 0, -16.4);
      const bend = sp(58, 0, -16.4);
      const hdr = [...iprOut].sort((a, b) => a.distanceTo(bend) - b.distanceTo(bend)).reverse();
      const cover = 1.2;
      pipes.lines = pipes.lines.filter((l) => !l.id.startsWith('flume-'));
      pipes.lines.push({
        id: 'flume-main', name: 'Raw water main IPR pumping station -> Parshall flume, DN600 steel', dn: 600, od: 0.61, material: 'steel', buried: true,
        pts: [...hdr.map((p) => [p.x, p.z, cover]), [bend.x, bend.z, cover], [foot.x, foot.z, cover]],
      });
      const top = sp(52.75, 6.75, -16.4);
      const gy = terrain.heightAt(foot.x, foot.z) - cover - 0.3;
      pipes.lines.push({ id: 'flume-riser', name: 'Riser to the Parshall flume, DN600 steel', dn: 600, od: 0.61, material: 'steel', buried: false, pts: [[foot.x, gy, foot.z], [top.x, top.y, top.z]] });
      for (const [i, z] of [-17.75, -15.05].entries()) {
        const b = sp(52.75, 6.75, z);
        const m = sp(51.6, 6.75, z);
        pipes.lines.push({ id: `flume-in${i + 1}`, name: `Inlet pipe ${i + 1} to the flume inlet chamber, DN500 steel`, dn: 500, od: 0.51, material: 'steel', buried: false, pts: [[top.x, top.y, top.z], [b.x, b.y, b.z], [m.x, m.y, m.z]] });
      }
    }
    const sitePipes = pipes ? new SitePipes(pipes, terrain, physics, this.wtp) : undefined;
    if (sitePipes) root.add(sitePipes.root);
    // electrical: lights, fans and switch boards of the buildings, street light poles (L at a switch board)
    this.lights = new SiteLights(physics);
    this.lights.ground = (x, z) => terrain.heightAt(x, z);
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
      P.filterInfo = () => det.filters.map((f) => ({ name: f.name, state: f.state, hl: f.hl, run: f.run, q: f.q, ntu: f.ntu, due: f.due, left: f.state === 'filtering' ? 0 : f.washLeft }));
      P.washAuto = (on) => {
        if (on !== undefined) {
          det.auto = on;
          P.note(`automatic backwash ${on ? 'on' : 'off'} (operator)`);
        }
        return det.auto;
      };
      P.filtrate = () => det.filtrate;
      det.onEvent = (t, a) => P.note(t, a);
      if (this.admin) this.admin.scada.source.filters = () => det.filters.map((f) => f.state);
    }
    if (this.admin) this.admin.scada.source.pumps = () => ['P-1', 'P-2', 'P-3', 'P-4'].map((t) => (P.get(t)?.f ?? 0) > 0.5);
    if (this.admin) this.admin.scada.source.flow = () => P.state.qWtp;
    this.panel = new ScadaPanel(P, this.lights);
    // sound: machines from the plant devices, water at the flume / flocculators / filters / intake, surroundings
    {
      const src: Source[] = [];
      const q = () => Math.min(1.3, P.state.qWtp / 1560);
      if (det) {
        src.push({ p: det.sitePos(48.0, 7.1, -16.4, root), kind: 'jump', level: q });
        for (const z of [-23, -10]) src.push({ p: det.sitePos(40, 7.1, z, root), kind: 'trickle', level: () => q() * 0.6 });
        for (const z of [-18.3, -14.5]) src.push({ p: det.sitePos(26, 7.0, z, root), kind: 'channel', level: () => q() * 0.35 });
        det.filters.forEach((f) => {
          const p = det.sitePos((f.b.x0 + f.b.x1) / 2, 5.0, (f.b.z0 + f.b.z1) / 2, root);
          src.push({ p, kind: 'scour', level: () => (f.state === 'air scour' ? f.churn * 1.4 : 0) });
          src.push({ p, kind: 'wash', level: () => (f.state === 'water wash' ? 0.9 : f.state === 'refill' ? 0.4 : 0) });
        });
      }
      const rake = P.get('01TR01');
      if (rake?.pos) {
        src.push({ p: rake.pos.clone(), kind: 'river', level: () => 1 });
        src.push({ p: rake.pos.clone(), kind: 'channel', level: () => Math.min(1, P.state.qIntake / 1320) * 0.7 });
      }
      this.audio = new SiteAudio(src);
    }
    // guided tour (Y): the camera follows the water from the river to the overhead tank, an English voice explains each unit
    {
      const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
      const at = (tag: string, dy = 0) => { const p = P.get(tag)?.pos; return p ? p.clone().setY(p.y + dy) : undefined; };
      const stops: TourStop[] = [];
      const add = (p: THREE.Vector3 | undefined, s: Omit<TourStop, 'at'>) => p && stops.push({ ...s, at: p });
      const rake = at('01TR01');
      const wtpC = det ? det.sitePos(28, 6, -16.4, root) : undefined;
      if (rake && wtpC) add(rake.clone().lerp(wtpC, 0.5).setY(plan.pad + 10), { title: 'Afilgate water supply', text: 'Welcome to the Afilgate water treatment plant. River water is taken at the intake, pumped through the raw water main to the treatment plant, cleaned in four steps, stored, and pumped to the town. Let us follow the water.', dist: 400, el: 34, az: 200 });
      add(at('01TR01'), { title: '1. River intake and screens', text: 'The intake draws water from the river. A trash rake and fine screens stop leaves, plastic and floating debris before the water reaches the pumps. The sluice gates can isolate each channel for maintenance.', dist: 34, el: 28, az: 140, box: [5, 4, 5] });
      add(at('01RP01') ?? at('01RP02'), { title: '2. Raw water pumps', text: 'Four raw water pumps lift the screened water into the raw water main. Normally three run and one stands by. Each pump has its own non return valve and motorized valve.', dist: 26, el: 30, az: 60, box: [4, 3, 4] });
      const bfv = this.plant.devices.find((d) => d.area === 'Raw water main');
      add(bfv?.pos?.clone(), { title: '3. Raw water main', text: 'The raw water main is a buried pipeline from the intake to the plant. Butterfly valves in chambers along the route let the operators isolate sections and drain the line.', dist: 30, el: 35, az: 30, box: [2, 2, 2] });
      const ipr = plan.ipr?.water;
      if (ipr) add(V(ipr.x, plan.pad, ipr.z), { title: '4. Impounding reservoir', text: 'The impounding reservoir stores raw water for several days. Here the water settles, the heavy silt drops to the bottom, and the plant has a reserve when the river is muddy or low.', dist: 190, el: 32, az: 210 });
      add(at('P-1'), { title: '5. IPR pumping station', text: 'Submersible pumps in the IPR pumping station send the stored raw water to the treatment plant at a steady rate. Gate valves on each riser allow a pump to be taken out of service.', dist: 22, el: 28, az: 120, box: [4, 3, 4] });
      if (det) {
        add(det.sitePos(48.5, 7, -16.4, root), { title: '6. Parshall flume and flash mixing', text: 'The raw water enters the Parshall flume, where the flow is measured. Coagulant is dosed here, and the hydraulic jump mixes it into the water within seconds.', dist: 15, el: 42, az: 70, box: [3, 1.5, 2] });
        add(det.sitePos(40, 7, -16.4, root), { title: '7. Flocculation', text: 'In the baffled flocculators the water winds slowly around the walls. The gentle mixing lets the tiny particles join together into larger flocs that can settle.', dist: 34, el: 45, az: 40, box: [6, 2, 9] });
        add(det.sitePos(26, 7, -16.4, root), { title: '8. Settling tanks', text: 'In the tube settlers the water rises slowly and the heavy flocs fall out as sludge. Clear water at the top spills into the launders and flows on to the filters.', dist: 42, el: 42, az: 20, box: [8, 2, 10] });
        add(det.sitePos(9, 5, -16.4, root), {
          title: '9. Rapid sand filters',
          text: 'The rapid sand filters remove the last fine particles. As the sand clogs, the head loss rises. When it is too high, or after the set run time, the filter is backwashed automatically: air scour first, then a water wash, then it refills and returns to service. Watch one filter washing now.',
          dist: 34, el: 40, az: 330, box: [9, 2.5, 10],
          enter: () => { const i = det.filters.findIndex((f) => f.state === 'filtering'); if (i >= 0) det.backwash(i); },
        });
      }
      add(at('BP-1'), { title: '10. Chemical and chlorine building', text: 'This building stores and doses the chemicals: coagulant for the flash mixer and chlorine for disinfection. Dosing pumps are paced to the plant flow.', dist: 26, el: 30, az: 250, box: [4, 3, 4] });
      if (cwrAt) add(V(cwrAt.x, plan.pad + 2, cwrAt.z), { title: '11. Clear water reservoir', text: 'The filtered and chlorinated water is stored in the clear water reservoir. It gives chlorine time to act and balances the steady plant output against the changing town demand.', dist: 60, el: 38, az: 160 });
      add(at('DPU-2'), { title: '12. Distribution pump house', text: 'The distribution pumps take water from the reservoir and push it into the town network and up to the overhead tank. Two pumps run, the third starts when the demand is high.', dist: 18, el: 25, az: 100, box: [5, 3, 4] });
      add(at('GEN-1'), { title: '13. Electrical room and generator', text: 'The plant is fed at eleven kilovolts through a vacuum circuit breaker in the electrical control room and the transformer next to it. The standby diesel generator has a room of its own beside them: when the grid fails, it starts automatically and keeps the pumps running.', dist: 20, el: 25, az: 240, box: [5, 2.5, 3] });
      if (plan.oht) add(V(plan.oht.x, plan.pad + 29.5, plan.oht.z), { title: '14. Overhead tank', text: 'The overhead tank holds four hundred cubic metres on a thirty metre staging. Its height gives steady pressure to the town. A motorized inlet valve closes when the tank is full.', dist: 70, el: 18, az: 200, box: [6, 5, 6] });
      add(at('CL-1'), { title: '15. Chlorination', text: 'A gas chlorinator adds a final dose of chlorine to the water going to the town, so that it stays safe all the way to the consumers taps.', dist: 16, el: 25, az: 60, box: [2.5, 2, 2.5] });
      if (adminRect && this.admin) add(V(adminRect.x, plan.pad + 5, adminRect.z), { title: '16. Administration and SCADA', text: 'Everything you have seen is monitored and controlled from the SCADA room in the administration building. Thank you for joining the tour of the Afilgate water supply.', dist: 55, el: 30, az: 180 });
      const g = (x: number, z: number) => terrain.heightAt(x, z);
      this.tour = new SiteTour(stops, this.camera, container, this.scene, (s, out) => this.origin.toLocal(s, out), g);
      const tq = new URLSearchParams(location.search).get('tour'); // debug: ?tour=N starts the tour at stop N
      if (tq !== null) setTimeout(() => { this.tour.start(Number(tq) || 0); if (q0.has('hold')) this.tour.togglePause(); }, 4000);
    }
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
    // settings (Esc or the gear button): applied here whenever they change
    this.settings = new SettingsPanel(container, {
      time: () => this.env.timeMode,
      setTime: (m) => this.env.setTimeMode(m),
      tour: () => this.tour.start(),
      busy: () => this.panel.isOpen || !!this.teleport?.isOpen,
    });
    // 0: "go to" menu: the player is put down on open ground at the chosen place
    {
      const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
      const P = this.plant;
      const at = (tag: string) => P.get(tag)?.pos?.clone();
      const det = this.wtpDetail;
      const outside = (pl: WtpPlan) => {
        const g = pl.gate;
        const ex = g.b[0] - g.a[0], ez = g.b[1] - g.a[1];
        const el = Math.hypot(ex, ez) || 1;
        let nx = ez / el, nz = -ex / el;
        if (polyDistance(pl.boundary, g.x[0] + nx * 5, g.x[1] + nz * 5) < 0) { nx = -nx; nz = -nz; }
        return V(g.x[0] + nx * 10, 0, g.x[1] + nz * 10);
      };
      const ipr = plan.ipr?.water;
      const adminRect = plan.structures.find((s) => s.id === 'admin');
      const cwrAt = cwrPlace(plan);
      type Spot = { p?: THREE.Vector3; look?: THREE.Vector3; r?: number; minY?: number; inside?: boolean };
      const gx = (pl: WtpPlan) => V(pl.gate.x[0], 0, pl.gate.x[1]);
      const tc = det?.sitePos(28, 0, -16.4, root);
      const list: [string, string, Spot][] = [
        ['SWTP main gate', 'water treatment plant', { p: V(START.x, 0, START.z), look: gx(plan) }],
        ['Intake', 'river, screens, raw water pumps', intake ? { p: outside(intake), look: gx(intake), minY: -99 } : { p: at('01TR01'), r: 15, minY: -99 }],
        ['IPR', 'impounding reservoir + pump station', { p: at('P-1') ?? (ipr && V(ipr.x, 0, ipr.z)), r: 10 }],
        ['Treatment units', 'flume, flocculators, settlers, filters', { p: tc, r: 26 , inside: true }],
        ['Chemical building', 'coagulant + chlorine dosing', { p: at('BP-1'), r: 9 , inside: true }],
        ['CWR + pump house', 'clear water reservoir, distribution pumps', { p: at('DPU-2') ?? (cwrAt && V(cwrAt.x, 0, cwrAt.z)), r: 10 , inside: true }],
        ['Electrical + generator rooms', '11 kV breaker, transformer, standby genset', { p: at('VCB-1') ?? at('GEN-1'), r: 9, inside: true }],
        ['Overhead tank', 'OHT 400 m3 + chlorination', { p: plan.oht && V(plan.oht.x, 0, plan.oht.z), r: 12 , inside: true }],
        ['Admin building', 'SCADA control room', { p: adminRect && V(adminRect.x, 0, adminRect.z), r: adminRect ? Math.max(adminRect.w, adminRect.d) / 2 + 4 : 0 , inside: true }],
      ];
      const places = list
        .filter((l) => !!l[2].p)
        .map(([name, note, sp]) => ({ name, note, go: () => this.goPlace(sp.p!, name, sp.minY ?? plan.pad - 0.6, sp.r ?? 0, sp.look ?? sp.p!, sp.inside ? plan.boundary : undefined) }));
      this.teleport = new TeleportMenu(container, places);
    }
    const baseMouse = Config.camera.mouseSensitivity;
    let shadowWas = '';
    Settings.watch((st) => {
      this.audio?.setLevels(st.volume, st.ambience);
      this.audio?.setMuted(!st.sound);
      this.jeepAudio.setVolume(st.volume);
      this.jeepAudio.setMuted(!st.sound);
      if (st.shadows !== shadowWas) {
        shadowWas = st.shadows;
        const spec = { low: { size: 1024, extent: 110 }, medium: { size: 2048, extent: 140 }, high: { size: 4096, extent: 200 }, off: {} }[st.shadows];
        this.env.applyShadow(st.shadows, { ...SHADOW_SPECS[st.shadows], ...spec });
      }
      this.cams.setFov(st.fov);
      this.firstPerson.setBaseFov(st.fov);
      Config.camera.mouseSensitivity = baseMouse * st.mouse;
    });
    this.loop = new GameLoop(this.time, this.fixedUpdate, this.render);
    this.loop.maxFps = 60; // 120 / 144 Hz laptop screens: no need to draw twice as often
    window.addEventListener('resize', this.onResize);
  }

  start(): void {
    void FarTerrain.load(this.scene, this.physics, this.terrain, this.origin.origin)
      .then(async (f) => { this.far = f; this.sat = new SatelliteGround(this.scene, this.terrain, this.origin.origin, () => this.xray); this.land = await LandLayer.load(this.scene, this.terrain, this.origin.origin); })
      .catch((err) => { console.error(err); this.hud.toast('Outer terrain missing: run encrypt_network.bat', 5000); });
    void Pipes3D.load(this.scene, this.camera, this.renderer.domElement, this.terrain, this.origin.origin)
      .then((p) => { this.net3d = p; p.setXray(this.xray); })
      .catch((err) => console.error(err));
    this.view2d = new View2D(this.renderer.domElement.parentElement ?? document.body, {
      renderer: this.renderer,
      scene: this.scene,
      origin: () => this.origin.origin,
      focus: () => (this.cams.isFreeFly ? this.origin.toWorld(this.camera.position, new THREE.Vector3()) : this.driving ? this.jeep.getWorldPosition(new THREE.Vector3()) : this.player.getWorldPosition(new THREE.Vector3())),
      goTo: (x, z) => {
        if (this.driving) { this.hud.toast('Get out of the Jeep first (F)', 2500); return; }
        if (!insidePlayable(x, z)) { this.hud.toast('That is outside the map', 3000); return; }
        if (!this.cams.isFreeFly) this.toggleFreeFly();
        this.origin.toLocal(new THREE.Vector3(x, this.terrain.heightAt(x, z) + 45, z + 60), this.camera.position);
        this.cams.freeFly.yaw = 0;
        this.cams.freeFly.pitch = (-35 * Math.PI) / 180;
      },
    });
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
    if (this.view2d?.active) return;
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
    if (this.view2d?.active) { this.sat?.update(null); this.land?.update(null); this.net3d?.update(null); this.view2d.render(); return; }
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
    if (inp.wasPressed('Backslash')) {
      const next = this.env.timeMode === 'day' ? 'night' : this.env.timeMode === 'night' ? 'cycle' : 'day';
      this.env.setTimeMode(next);
      this.hud.toast(next === 'night' ? '🌙 Night' : next === 'cycle' ? '🌗 Day-night cycle' : '☀ Day');
    }

    this.player.update(dt, alpha);
    this.staff.update(dt, this.origin.toWorld(this.camera.position, this.eyeW));
    this.intakeMech?.update(dt);
    if (this.wtpDetail && this.plant) this.wtpDetail.flow = this.plant.state.qWtp;
    this.wtpDetail?.update(dt, this.time.elapsed);
    // automatic gates (WTP and intake) open for the player on foot, or for the Jeep while somebody drives it (not for a parked Jeep)
    const near = [this.driving ? this.jeep.getWorldPosition(this.gateJ) : this.player.getWorldPosition(this.gateP)];
    this.wtp.updateGates(dt, near);
    this.intake?.updateGates(dt, near);
    this.admin?.update(dt, near, this.time.elapsed);
    this.warehouse?.update(dt, near);
    this.chemical?.update(dt);
    const lm = this.lights.update(dt, near[0], this.env.lampOn, !this.driving && inp.wasPressed('KeyL'));
    this.lights.nightGlow(this.camera.fov, this.renderer.domElement.height);
    this.nightWindows(this.env.lampOn);
    NightLamps.on = this.env.lampOn; // the Jeep's head / tail lights
    // I: name boards near / all / off
    if (inp.wasPressed('KeyI')) {
      const m = LABEL_NEXT[Settings.get().labels];
      Settings.set('labels', m);
      this.hud.toast(m === 'near' ? '🏷 Labels: near the camera' : m === 'all' ? '🏷 Labels: all' : '🏷 Labels: off', 1500);
    }
    // Y: guided tour on / off; . next, , back, B pause
    if (inp.wasPressed('KeyY')) {
      if (this.tour.active) this.tour.stop();
      else this.tour.start();
    }
    if (this.tour.active) {
      if (inp.wasPressed('Period')) this.tour.next();
      if (inp.wasPressed('Comma')) this.tour.prev();
      if (inp.wasPressed('KeyB')) this.tour.togglePause();
    }
    // 0: the "go to" menu
    if (inp.wasPressed('Digit0') || inp.wasPressed('Numpad0')) this.teleport?.toggle();
    // K: sound on / off
    if (inp.wasPressed('KeyK')) {
      Settings.set('sound', !Settings.get().sound);
      this.hud.toast(Settings.get().sound ? '🔊 Sound on' : '🔇 Sound off', 1500);
    }
    this.audio?.update(dt, this.origin.toWorld(this.camera.position, this.earW), this.camera, this.plant.devices, this.env.lampOn, !this.driving && !this.cams.isFreeFly && !this.player.swimming, this.driving);
    const W = this.renderer.domElement.clientWidth || 1;
    const H = this.renderer.domElement.clientHeight || 1;
    const pv = new THREE.Vector3();
    this.jeepAudio.update(dt, [this.jeep], this.driving ? this.jeep : null, this.camera.getWorldPosition(pv), (w) => {
      const s = w.clone().project(this.camera);
      return s.z > 1 ? null : { x: ((s.x + 1) / 2) * W, y: ((1 - s.y) / 2) * H };
    }, this.driving && inp.isDown('KeyN'));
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
    this.tour.update(dt); // the tour flies the camera over whatever view was on
    SiteWtp.quiet = this.tour.active;
    this.hud.setQuiet(this.tour.active);
    if (this.fpActive && this.cams.isFirstPerson) this.player.setLookFacing(this.firstPerson.heading);
    if (this.cams.isFreeFly) this.clampFreeCamera();

    this.env.update(this.camera, dt);
    this.origin.update(this.camera);
    const { x: ox, z: oz } = this.origin.origin;
    this.world.update(this.time.elapsed, ox, oz);
    this.wtp.update(this.time.elapsed, this.camera, ox, oz);
    this.intake?.update(this.time.elapsed, this.camera, ox, oz);
    setSiteTerrainOrigin(this.origin.origin.x, this.origin.origin.z);
    this.net3d?.update(this.origin.toWorld(this.camera.position, new THREE.Vector3()));
    this.land?.update(this.origin.toWorld(this.camera.position, new THREE.Vector3()));
    this.sat?.update(this.origin.toWorld(this.camera.position, new THREE.Vector3()));
    this.far?.update([this.player.getWorldPosition(new THREE.Vector3()), this.jeep.getWorldPosition(new THREE.Vector3()), this.origin.toWorld(this.camera.position, new THREE.Vector3())]);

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
  /**
   * Put the player down at a place (site x, z): the nearest open ground (a ray from above meets the ground, not a roof, wall
   * or tank) within 40 m, above `minY` (not in the reservoir or the river).
   */
  private goPlace(p: THREE.Vector3, name: string, minY: number, rMin: number, look: THREE.Vector3, inside?: [number, number][]): void {
    if (this.driving) {
      this.hud.toast('🚙 Get out of the Jeep first (F), then press 0', 2500);
      return;
    }
    if (this.tour.active) this.tour.stop();
    const R = this.physics.RAPIER;
    const t = this.terrain;
    const dirDown = { x: 0, y: -1, z: 0 };
    const o = new THREE.Vector3();
    let spot: THREE.Vector3 | null = null;
    for (let r = rMin; r <= rMin + 40 && !spot; r += 3) {
      const n = r === 0 ? 1 : Math.max(8, Math.round(r * 1.2));
      for (let i = 0; i < n && !spot; i++) {
        const a = (i / n) * Math.PI * 2;
        const x = p.x + r * Math.cos(a), z = p.z + r * Math.sin(a);
        const g = t.heightAt(x, z);
        if (g < minY || g < t.water + 0.4) continue;
        if (inside && polyDistance(inside, x, z) > -1.5) continue; // stay inside the plant fence
        this.origin.toLocal(new THREE.Vector3(x, g + 40, z), o);
        const hit = this.physics.world.castRay(new R.Ray(o, dirDown), 80, true, R.QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, this.player.body);
        if (hit && 40 - hit.timeOfImpact > 0.5) continue; // something stands here
        // and room to stand and look: nothing within 2 m at chest height
        this.origin.toLocal(new THREE.Vector3(x, g + 1.1, z), o);
        let tight = false;
        for (let k = 0; k < 8 && !tight; k++) {
          const b = (k / 8) * Math.PI * 2;
          if (this.physics.world.castRay(new R.Ray(o, { x: Math.cos(b), y: 0, z: Math.sin(b) }), 2, true, R.QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, this.player.body)) tight = true;
        }
        if (tight) continue;
        // and a view: at least 10 m open towards the place (or up to it)
        const lx = look.x - x, lz = look.z - z;
        const ld = Math.hypot(lx, lz);
        if (ld > 1) {
          const seen = this.physics.world.castRay(new R.Ray(o, { x: lx / ld, y: 0, z: lz / ld }), Math.min(10, ld), true, R.QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, this.player.body);
          if (seen && seen.timeOfImpact < Math.min(10, ld) - 0.5) continue;
        }
        spot = new THREE.Vector3(x, g + Config.player.height / 2 + 0.3, z);
      }
    }
    if (!spot) {
      this.hud.toast(`No open ground found near ${name}`, 2500);
      return;
    }
    if (this.cams.isFreeFly) this.toggleFreeFly();
    this.player.teleportTo(spot);
    // face the place (both views use look = (-sin yaw, -cos yaw))
    const fx = look.x - spot.x, fz = look.z - spot.z;
    if (Math.hypot(fx, fz) > 1) {
      const yaw = Math.atan2(-fx, -fz);
      this.orbit.yaw = yaw;
      this.firstPerson.yaw = yaw;
    }
    this.hud.toast(`📍 ${name}`, 2500);
  }

  private xray = false;
  private perfT = 0;
  private picked = false;
  private wasAtDesk = false;
  /** U: the ground (terrain, WTP / intake pads, road surfaces) drawn see-through, to show the buried pipes. */
  private setGroundXray(on: boolean): void {
    this.xray = on;
    this.net3d?.setXray(on);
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
  /** Night: the plain glazed windows of the buildings glow warm (rooms lit inside). */
  private winMats?: THREE.MeshLambertMaterial[];
  private winOn = -1;
  private nightWindows(on: number): void {
    if (!this.winMats) {
      const set = new Set<THREE.MeshLambertMaterial>();
      this.scene.traverse((o) => {
        const m = (o as THREE.Mesh).material as THREE.MeshLambertMaterial | undefined;
        if (m && !Array.isArray(m) && m.color && m.emissive && m.color.getHex() === 0x355a70) set.add(m);
      });
      this.winMats = [...set];
    }
    const k = Math.round(on * 50) / 50;
    if (k === this.winOn) return;
    this.winOn = k;
    for (const m of this.winMats) {
      m.emissive.setHex(0xffc982);
      m.emissiveIntensity = k * 0.85;
    }
  }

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
