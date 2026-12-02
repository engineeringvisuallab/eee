import * as THREE from 'three';
import { Kit, pick, rng, type BuiltBuilding } from '../buildings/models/BuildingKit';

/**
 * Bazar shops of the Afilgate roads (street views of the Jute Mill road and the N7 bus stand): one-room shops with tin
 * walls or plastered brick, a rusty tin roof sloping down to the street, an open front with goods and a counter, a
 * signboard. The front is +Z (it faces the road).
 */
const WALL = [0xd9d2c3, 0xcfc3a8, 0xbfc9c4, 0xd8c7a4, 0xc6cdb8, 0xe0d8c6];
const TIN = [0x8a5a3c, 0x7d6a58, 0x9a6b45, 0x6f7072, 0x845242];
const SIGN = [0xc0392b, 0x2f6f9f, 0x3b8a55, 0xd49a2a, 0x2a8a8a, 0xe8e2d2];
const GOODS = [0xd94f3a, 0xe8b23a, 0x3f8f4f, 0x3b6fb0, 0xe9e2d0, 0x8a5a2a, 0xb03a7a];

function shopUnit(k: Kit, cx: number, w: number, d: number, seed: number, brick: boolean): void {
  const r = rng(seed);
  const h = 2.9 + r() * 0.4;
  const wall = pick(seed, WALL);
  const tin = pick(seed + 3, TIN);
  // plinth, back and side walls (front open)
  k.box(cx, 0, 0, w, 0.25, d, 0x8d8579);
  k.box(cx, 0.25, -d / 2 + 0.1, w, h, 0.2, brick ? wall : tin);
  for (const s of [-1, 1]) k.box(cx + (s * (w - 0.2)) / 2, 0.25, 0, 0.2, h, d, brick ? wall : tin);
  // rolling shutter, rolled up at the top of the opening
  k.box(cx, 0.25 + h - 0.55, d / 2 - 0.15, w - 0.4, 0.5, 0.25, 0x6a6f73);
  // counter, shelves and goods
  k.box(cx, 0.25, d / 2 - 0.9, w - 0.8, 0.9, 0.6, 0x7a5a3a);
  for (let i = 0; i < 4; i++) k.box(cx - w / 2 + 0.6 + ((w - 1.2) * (i + 0.5)) / 4, 1.15, d / 2 - 0.9, (w - 1.2) / 4 - 0.1, 0.35, 0.45, pick(seed + i, GOODS));
  k.box(cx, 0.25, -d / 2 + 0.5, w - 0.6, 2.2, 0.5, 0x6b4a2e);
  for (let i = 0; i < 3; i++) k.box(cx, 0.6 + i * 0.6, -d / 2 + 0.55, w - 0.8, 0.35, 0.4, pick(seed + 7 + i, GOODS));
  // signboard over the opening
  k.box(cx, 0.25 + h - 0.05, d / 2 + 0.05, w - 0.2, 0.55, 0.08, pick(seed + 11, SIGN));
  // tin roof sloping down to the street, overhanging the front as an awning
  const over = 1.4;
  const len = d + over + 0.3;
  const drop = 0.9;
  const ang = Math.atan2(drop, len);
  const m = new THREE.Matrix4()
    .makeTranslation(cx, 0.25 + h + 0.35 - drop / 2, (over - 0.3) / 2)
    .multiply(new THREE.Matrix4().makeRotationX(ang));
  k.withMatrix(m, () => k.withSurface('tin', () => k.box(0, 0, 0, w + 0.3, 0.06, Math.hypot(len, drop), tin)));
  // bamboo posts under the awning
  for (const s of [-1, 1]) k.cyl(cx + (s * (w - 0.1)) / 2, 0, d / 2 + over - 0.2, 0.05, 0.05, h - 0.2, 0xa98b5a, 6);
}

/** One shop (about 4.4 x 6 m). */
export function buildTinShop(seed = 0): BuiltBuilding {
  const k = new Kit();
  shopUnit(k, 0, 4.2, 5.2, seed, rng(seed)() < 0.5);
  return k.finish(4.6, 6.4, 4.2);
}

/** A row of three shops under one roof line (about 12 x 6.5 m). */
export function buildTinShopRow(seed = 0): BuiltBuilding {
  const k = new Kit();
  const brick = rng(seed)() < 0.55;
  for (let i = 0; i < 3; i++) shopUnit(k, (i - 1) * 3.9, 3.9, 5.4, seed * 7 + i, brick);
  return k.finish(12.2, 6.8, 4.2);
}
