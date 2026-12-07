import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { SiteWtpDetail } from '../src/site/SiteWtpDetail';
import { SiteCwr, cwrPlace } from '../src/site/SiteCwr';
import { dropModelParts, wtpCwOutlet } from '../src/site/WtpModelParts';
import { SiteWtp } from '../src/site/SiteWtp';
import { SiteIntake } from '../src/site/SiteIntake';
import { SiteIntakeMech } from '../src/site/SiteIntakeMech';
import { SiteIntakeHouse } from '../src/site/SiteIntakeHouse';

const q = new URLSearchParams(location.search);
const physics: any = {
  RAPIER: new Proxy({}, { get: () => new Proxy(function () {}, { get: (_t, _k) => (..._a: any[]) => physicsChain, apply: () => physicsChain }) }),
  world: { createRigidBody: () => physicsChain, createCollider: () => physicsChain },
};
const physicsChain: any = new Proxy({}, { get: (_t, k) => (k === 'x' || k === 'y' || k === 'z' ? 0 : k === 'w' ? 1 : k === Symbol.toPrimitive || k === 'then' ? undefined : () => physicsChain) });
const site: any = { label: () => {} };
const sky = {
  uHorizon: { value: new THREE.Color(0xbfd4e6) },
  uZenith: { value: new THREE.Color(0x6f9fd8) },
  uSunDir: { value: new THREE.Vector3(0.4, 0.8, 0.3).normalize() },
  uSunColor: { value: new THREE.Color(0xfff2d8) },
};
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(1280, 800);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
document.getElementById('app')!.appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0xbfd4e6);
scene.add(new THREE.HemisphereLight(0xdfe9f5, 0x6b604f, 1.6));
const sun = new THREE.DirectionalLight(0xffffff, 2.2);
sun.position.set(40, 80, 30);
scene.add(sun);
const camera = new THREE.PerspectiveCamera(Number(q.get('fov') ?? 55), 1280 / 800, 0.02, 2000);

if (q.get('scene') === 'chamber') {
  const { buildChamber } = await import('../src/site/ValveChamber');
  const { Batch } = await import('../src/site/SiteIntake');
  const g = new THREE.Group();
  scene.add(g);
  const B = new Batch(physics, physicsChain);
  const kinds = ['bfv', 'wo', 'av', 'fm'] as const;
  kinds.forEach((k, i) => {
    const f = new THREE.Matrix4().makeTranslation(i * 6, 0, 0);
    buildChamber(B, f, k, 0, -1.2 - 0.315, 0.315);
    // the pipe
    const c = new THREE.CylinderGeometry(0.315, 0.315, 5, 24).rotateZ(Math.PI / 2).translate(i * 6, -1.515, 0);
    B.mesh(c, 0x1f2124);
  });
  B.finish(g);
  const [cx, cy, cz, tx, ty, tz] = (q.get('cam') ?? '3,6,8,9,-1,0').split(',').map(Number);
  camera.position.set(cx, cy, cz);
  camera.lookAt(tx, ty, tz);
  renderer.render(scene, camera);
  (window as any).__done = true;
  throw new Error('chamber done');
}
if (q.get('scene') === 'intake') {
  const intake = await (await fetch('/site/intake.json')).json();
  const st: any = { label: () => {}, buildPoolWater: () => {} };
  const ir = new THREE.Group();
  scene.add(ir);
  ir.add(new SiteIntake(intake.civil, physics, st, []).root);
  const mech = new SiteIntakeMech(intake.civil, physics, st);
  ir.add(mech.root);
  ir.add(new SiteIntakeHouse(intake.structures.find((s: any) => s.id === 'pumproom'), physics, st).root);
  const g = new THREE.Mesh(new THREE.PlaneGeometry(200, 200).rotateX(-Math.PI / 2), new THREE.MeshLambertMaterial({ color: 0x7d8a5a, transparent: true, opacity: Number(q.get('gop') ?? 1) }));
  g.position.set(360, 7.0, -425);
  if (!q.has('noground')) ir.add(g);
  const [cx, cy, cz, tx, ty, tz] = (q.get('cam') ?? '340,30,-400,357,0,-421').split(',').map(Number);
  camera.position.set(cx, cy, cz);
  camera.lookAt(tx, ty, tz);
  for (let t = 0; t < 5; t += 0.25) (mech as any).update?.(0.25);
  renderer.render(scene, camera);
  (window as any).__done = true;
  throw new Error('intake done');
}
const plan = await (await fetch('/site/wtp.json')).json();
const detail = await (await fetch('/site/wtp_detail.json')).json();
const gltf = await new GLTFLoader().loadAsync('/site/wtp_model.glb');
const model = gltf.scene;
const hide = new Set(plan.model.hide);
const drop: THREE.Object3D[] = [];
model.traverse((o: any) => { if (o.isMesh && hide.has(o.material.name)) drop.push(o); });
drop.forEach((o) => o.removeFromParent());
const cnt = () => { const r: string[] = []; model.traverse((o: any) => { if (o.isMesh && /850/.test(o.material.name)) r.push(o.material.name + ':' + (o.geometry.index ? o.geometry.index.count / 3 : o.geometry.attributes.position.count / 3)); }); return r.join(' '); };
console.log('before', cnt());

console.log('after', cnt());
model.traverse((o: any) => { if (o.isMesh) { o.material.side = THREE.DoubleSide; o.material.flatShading = true; o.material.needsUpdate = true; } });
const root = new THREE.Group();
scene.add(root);
if (q.has('nodrop')) {
  model.position.set(plan.model.x, plan.model.y, plan.model.z);
  model.rotation.y = plan.model.yaw;
  root.add(model);
} else {
  const fake: any = { physics, body: {}, root, label: () => {}, plan };
  (SiteWtp.prototype as any).placeModel.call(fake, model, { ...plan.model, hide: [] });
}
const det = new SiteWtpDetail(model, detail, physics, site, sky as any);
root.add(det.root);
const at = cwrPlace(plan)!;
const cwr = new SiteCwr(at, physics, site, wtpCwOutlet(plan));
root.add(cwr.root);
// ground
const gnd = new THREE.Mesh(new THREE.PlaneGeometry(400, 400).rotateX(-Math.PI / 2), new THREE.MeshLambertMaterial({ color: 0x7d8a5a, transparent: true, opacity: Number(q.get('gop') ?? 1) }));
gnd.position.set(plan.model.x, 6.5, plan.model.z);
if (!q.has('noground')) root.add(gnd);

const [cx, cy, cz, tx, ty, tz] = (q.get('cam') ?? '-10,14,-40,10,6,-16').split(',').map(Number);
model.updateMatrixWorld(true);
const frame = q.get('frame') ?? 'model';
const toW = (x: number, y: number, z: number) => (frame === 'cwr' ? new THREE.Vector3(x, y, z).applyMatrix4(cwr.frame) : model.localToWorld(new THREE.Vector3(x, y, z)));
camera.position.copy(toW(cx, cy, cz));
camera.lookAt(toW(tx, ty, tz));
const T = Number(q.get('t') ?? 20);
for (let t = 0; t < T; t += 0.25) det.update(0.25, t);
renderer.render(scene, camera);
(window as any).__done = true;
