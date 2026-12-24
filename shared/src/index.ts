//
// Core Types, Constants & Deterministic World Math for Dropzone 25 Battle Royale
// PUBG-style enterable buildings with doors, unarmed drop, randomized loot, and Boost system
//

// ============================================================
// Constants
// ============================================================

export const ISLAND_SIZE = 420;
export const ISLAND_HALF = ISLAND_SIZE / 2;
export const MAX_PLAYERS = 25;
export const SERVER_TICK_RATE = 20;
export const PLAYER_EYE_HEIGHT_STAND = 1.72;
export const PLAYER_EYE_HEIGHT_CROUCH = 1.15;
export const PLAYER_RADIUS = 0.42;
export const GRAVITY = 26;
export const JUMP_SPEED = 9.5;
export const WALK_SPEED = 6.8;
export const SPRINT_SPEED = 10.2;
export const CROUCH_SPEED = 3.8;
export const ADS_SPEED = 4.2;
export const BOOST_SPEED_MULTIPLIER = 1.14; // +14% speed when boost >= 60

// ============================================================
// Seeded PRNG & Deterministic Island Geometry
// ============================================================

export class SeededRandom {
  private state: number;

  constructor(seed: number) {
    this.state = (Math.abs(Math.floor(seed)) % 2147483646) + 1;
  }

  next(): number {
    this.state = (this.state * 16807) % 2147483647;
    return (this.state - 1) / 2147483646;
  }

  rangeFloat(min: number, max: number): number {
    return min + this.next() * (max - min);
  }

  rangeInt(min: number, max: number): number {
    return Math.floor(min + this.next() * (max - min + 1));
  }

  chance(prob: number): boolean {
    return this.next() < prob;
  }

  pick<T>(arr: readonly T[]): T {
    return arr[Math.floor(this.next() * arr.length)];
  }
}

function hash2D(ix: number, iz: number, seed: number): number {
  let n = Math.imul(ix, 374761393) + Math.imul(iz, 668265263) + Math.imul(seed, 1442695041);
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function smoothstep(t: number): number {
  return t * t * (3 - 2 * t);
}

function valueNoise2D(x: number, z: number, seed: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = smoothstep(x - ix);
  const fz = smoothstep(z - iz);

  const v00 = hash2D(ix, iz, seed);
  const v10 = hash2D(ix + 1, iz, seed);
  const v01 = hash2D(ix, iz + 1, seed);
  const v11 = hash2D(ix + 1, iz + 1, seed);

  const nx0 = v00 + (v10 - v00) * fx;
  const nx1 = v01 + (v11 - v01) * fx;
  return nx0 + (nx1 - nx0) * fz;
}

export function getTerrainHeight(x: number, z: number, seed: number): number {
  const nx = (x - ISLAND_HALF) / ISLAND_HALF;
  const nz = (z - ISLAND_HALF) / ISLAND_HALF;
  const distFromCenter = Math.sqrt(nx * nx + nz * nz);

  const coastNoise = (valueNoise2D(x * 0.015, z * 0.015, seed + 17) - 0.5) * 0.14;
  const falloff = Math.max(0, 1 - Math.pow(Math.max(0, distFromCenter + coastNoise) / 0.94, 2.8));

  const n1 = valueNoise2D(x * 0.012, z * 0.012, seed) * 12.5;
  const n2 = valueNoise2D(x * 0.032, z * 0.032, seed + 101) * 3.8;
  const n3 = valueNoise2D(x * 0.08, z * 0.08, seed + 307) * 0.9;

  // Keep central POI areas gently graded so building interiors sit flush on ground
  const centerFlat = 1 - 0.5 * Math.exp(-(nx * nx + nz * nz) * 7);

  const ridgeDist = Math.hypot((x - ISLAND_HALF) / 85, (z - 95) / 55);
  const ridgeBoost = Math.max(0, 1 - ridgeDist) * 12;

  const baseHeight = (2.6 + (n1 + n2 + n3) * centerFlat + ridgeBoost) * falloff;
  return Math.max(-2.5, baseHeight - 0.55);
}

// ============================================================
// Island, Enterable Buildings & Doors
// ============================================================

export type POIName =
  | 'MilitaryBase'
  | 'CentralTown'
  | 'WarehouseDistrict'
  | 'NorthRidge'
  | 'Harbor';

export interface POI {
  name: POIName;
  label: string;
  center: [number, number];
  radius: number;
  type: 'compound' | 'town' | 'warehouse' | 'ridge' | 'harbor';
}

export type DoorFacing = 'N' | 'S' | 'E' | 'W';

/** Axis-aligned solid box used for building walls, roofs, tree trunks, crates, rocks, and closed doors */
export interface SolidBox {
  x: number; // center x
  y: number; // base y
  z: number; // center z
  w: number; // width X
  h: number; // height Y
  d: number; // depth Z
  doorId?: string;    // if present, only solid when door is closed
  bulletOnly?: boolean; // e.g., roofs/foundations block bullets without affecting ground walk passes
}

export interface DoorSpec {
  id: string;
  buildingId: string;
  facing: DoorFacing;
  hingeX: number;
  hingeY: number;
  hingeZ: number;
  centerX: number;
  centerZ: number;
  width: number;
  height: number;
  thickness: number;
  open: boolean;
}

export interface BuildingBox {
  id: string;
  x: number;
  y: number; // floor elevation
  z: number;
  w: number;
  h: number;
  d: number;
  color: number;
  roofColor: number;
  style: 'house' | 'warehouse' | 'tower' | 'crate' | 'bunker' | 'rock';
  enterable: boolean;
  doorFacing?: DoorFacing;
  doorId?: string;
}

export interface TreeProp {
  x: number;
  y: number;
  z: number;
  scale: number;
  type: 'pine' | 'oak';
}

export interface SafeZonePhase {
  phase: number;
  zoneRadius: number;
  center: [number, number];
  waitDuration: number;
  shrinkDuration: number;
  damagePerSecond: number;
}

export interface IslandLayout {
  seed: number;
  size: number;
  pois: POI[];
  buildings: BuildingBox[];
  doors: DoorSpec[];
  trees: TreeProp[];
  safeZonePhases: SafeZonePhase[];
}

export const WALL_THICKNESS = 0.36;
export const DOOR_WIDTH = 1.9;
export const DOOR_HEIGHT = 2.65;

/**
 * Generates exact wall-segment colliders for all buildings (leaving real open doorways
 * on enterable houses/warehouses/bunkers/towers), plus roofs, foundations, tree trunks,
 * and toggleable closed doors. Shared identically by server, bots, and client!
 */
export function buildSolidColliders(
  buildings: BuildingBox[],
  doors: DoorSpec[],
  trees: TreeProp[] = []
): SolidBox[] {
  const solids: SolidBox[] = [];

  for (const b of buildings) {
    if (!b.enterable) {
      // Exact visual rock/crate bounds: visually centered at b.y + b.h * 0.5 - 0.5 -> spans [b.y - 0.5, b.y + b.h - 0.5]
      solids.push({ x: b.x, y: b.y - 1.5, z: b.z, w: b.w, h: b.h + 1.0, d: b.d });
      continue;
    }

    const t = WALL_THICKNESS;
    const hw = b.w * 0.5;
    const hd = b.d * 0.5;
    const base = b.y - 2.4;
    const fullH = b.h + 2.45;
    const facing = b.doorFacing ?? 'S';

    // Exact roof slab & foundation block bullets AND prevent shooting through roofs/floors!
    solids.push({ x: b.x, y: b.y + b.h - 0.05, z: b.z, w: b.w + 0.62, h: 0.45, d: b.d + 0.62, bulletOnly: true });
    solids.push({ x: b.x, y: b.y - 2.45, z: b.z, w: b.w + 0.1, h: 2.48, d: b.d + 0.1, bulletOnly: true });

    const addWallWithDoor = (axis: 'x' | 'z', fixedCoord: number, span: number) => {
      const sideSpan = Math.max(0.4, (span - DOOR_WIDTH) * 0.5);
      const offset = DOOR_WIDTH * 0.5 + sideSpan * 0.5;
      const lintelH = Math.max(0.4, b.h - DOOR_HEIGHT + 0.08);

      if (axis === 'x') {
        solids.push({ x: b.x - offset, y: base, z: fixedCoord, w: sideSpan + 0.06, h: fullH, d: t });
        solids.push({ x: b.x + offset, y: base, z: fixedCoord, w: sideSpan + 0.06, h: fullH, d: t });
        solids.push({ x: b.x, y: b.y + DOOR_HEIGHT - 0.04, z: fixedCoord, w: DOOR_WIDTH + 0.08, h: lintelH, d: t });
      } else {
        solids.push({ x: fixedCoord, y: base, z: b.z - offset, w: t, h: fullH, d: sideSpan + 0.06 });
        solids.push({ x: fixedCoord, y: base, z: b.z + offset, w: t, h: fullH, d: sideSpan + 0.06 });
        solids.push({ x: fixedCoord, y: b.y + DOOR_HEIGHT - 0.04, z: b.z, w: t, h: lintelH, d: DOOR_WIDTH + 0.08 });
      }
    };

    if (facing === 'N') addWallWithDoor('x', b.z - hd + t * 0.5, b.w);
    else solids.push({ x: b.x, y: base, z: b.z - hd + t * 0.5, w: b.w + 0.06, h: fullH, d: t });

    if (facing === 'S') addWallWithDoor('x', b.z + hd - t * 0.5, b.w);
    else solids.push({ x: b.x, y: base, z: b.z + hd - t * 0.5, w: b.w + 0.06, h: fullH, d: t });

    if (facing === 'W') addWallWithDoor('z', b.x - hw + t * 0.5, b.d);
    else solids.push({ x: b.x - hw + t * 0.5, y: base, z: b.z, w: t, h: fullH, d: b.d + 0.06 });

    if (facing === 'E') addWallWithDoor('z', b.x + hw - t * 0.5, b.d);
    else solids.push({ x: b.x + hw - t * 0.5, y: base, z: b.z, w: t, h: fullH, d: b.d + 0.06 });
  }

  // Trees: solid trunk blocks BOTH movement & bullets, PLUS dense foliage canopy blocks bullets!
  for (const tr of trees) {
    const s = tr.scale;
    const baseY = tr.y - 0.25;
    const trunkW = 0.78 * s;
    solids.push({
      x: tr.x,
      y: baseY - 0.5,
      z: tr.z,
      w: trunkW,
      h: 3.4 * s,
      d: trunkW,
    });
    if (tr.type === 'pine') {
      // Tapered 2-tier pine foliage canopy (matches ConeGeometry(1.9, 5.2) centered at y = 4.4 * s)
      solids.push({
        x: tr.x,
        y: baseY + 1.8 * s,
        z: tr.z,
        w: 3.1 * s,
        h: 2.3 * s,
        d: 3.1 * s,
        bulletOnly: true,
      });
      solids.push({
        x: tr.x,
        y: baseY + 4.0 * s,
        z: tr.z,
        w: 1.85 * s,
        h: 2.6 * s,
        d: 1.85 * s,
        bulletOnly: true,
      });
    } else {
      // Oak foliage crown (matches DodecahedronGeometry(2.1) centered at y = 3.8 * s)
      solids.push({
        x: tr.x,
        y: baseY + 1.9 * s,
        z: tr.z,
        w: 3.5 * s,
        h: 3.6 * s,
        d: 3.5 * s,
        bulletOnly: true,
      });
    }
  }

  // Closed door colliders (slightly padded so zero gap exists around door frame!)
  for (const d of doors) {
    const isNS = d.facing === 'N' || d.facing === 'S';
    solids.push({
      x: d.centerX,
      y: d.hingeY - 0.1,
      z: d.centerZ,
      w: isNS ? d.width + 0.12 : d.thickness + 0.14,
      h: d.height + 0.16,
      d: isNS ? d.thickness + 0.14 : d.width + 0.12,
      doorId: d.id,
    });
  }

  return solids;
}

/** Compute exact outside & inside navigation waypoints for any door so bots enter/exit smoothly */
export function getDoorWaypoints(door: DoorSpec): { outside: [number, number]; inside: [number, number] } {
  const step = 2.15;
  if (door.facing === 'N') {
    return { outside: [door.centerX, door.centerZ - step], inside: [door.centerX, door.centerZ + step] };
  }
  if (door.facing === 'S') {
    return { outside: [door.centerX, door.centerZ + step], inside: [door.centerX, door.centerZ - step] };
  }
  if (door.facing === 'E') {
    return { outside: [door.centerX + step, door.centerZ], inside: [door.centerX - step, door.centerZ] };
  }
  return { outside: [door.centerX - step, door.centerZ], inside: [door.centerX + step, door.centerZ] };
}

/**
 * Height-aware walkable floor resolver:
 * - Landing from a parachute onto a building ROOF keeps you solidly ON TOP of the roof (NEVER falls inside the house!).
 * - Walking through a doorway keeps you cleanly on the interior floor `b.y`.
 * - Landing or jumping onto solid boulders/crates lets you stand cleanly on top of them too!
 */
export function getWalkableFloorHeight(
  x: number,
  z: number,
  seed: number,
  buildings: BuildingBox[],
  currentY = 0
): number {
  let y = Math.max(0.05, getTerrainHeight(x, z, seed));
  for (const b of buildings) {
    if (b.enterable) {
      const roofHW = b.w * 0.5 + 0.30;
      const roofHD = b.d * 0.5 + 0.30;
      const roofTop = b.y + b.h + 0.35;
      // Player is above the ceiling (skydiving / standing on roof) -> stay solidly ON TOP of the roof!
      if (Math.abs(x - b.x) <= roofHW && Math.abs(z - b.z) <= roofHD && currentY >= b.y + b.h - 0.65) {
        if (roofTop > y) y = roofTop;
        continue;
      }
      const floorHW = b.w * 0.5 + 0.55;
      const floorHD = b.d * 0.5 + 0.55;
      if (Math.abs(x - b.x) <= floorHW && Math.abs(z - b.z) <= floorHD) {
        if (b.y > y) y = b.y;
      }
    } else {
      // Solid boulders, crates, and shipping containers: landing on top keeps you on top!
      const hw = b.w * 0.5 + 0.12;
      const hd = b.d * 0.5 + 0.12;
      const topY = b.y + b.h - 0.5;
      if (Math.abs(x - b.x) <= hw && Math.abs(z - b.z) <= hd && currentY >= topY - 0.6) {
        if (topY > y) y = topY;
      }
    }
  }
  return y;
}

/** Shared horizontal circle-vs-AABB wall collision resolver (runs identically on server & client!) */
export function resolveWorldCollision(
  x: number,
  z: number,
  y: number,
  solids: SolidBox[],
  doorOpenMap: Record<string, boolean>,
  radius = PLAYER_RADIUS
): [number, number] {
  let rx = Math.max(12, Math.min(ISLAND_SIZE - 12, x));
  let rz = Math.max(12, Math.min(ISLAND_SIZE - 12, z));

  // Two passes cleanly resolve corners where two perpendicular walls meet
  for (let pass = 0; pass < 2; pass++) {
    for (const s of solids) {
      if (s.bulletOnly) continue;
      if (s.doorId && doorOpenMap[s.doorId]) continue;
      if (y + 1.65 < s.y || y > s.y + s.h - 0.15) continue;

      const hw = s.w * 0.5 + radius;
      const hd = s.d * 0.5 + radius;
      const dx = rx - s.x;
      const dz = rz - s.z;
      if (Math.abs(dx) < hw && Math.abs(dz) < hd) {
        const penX = hw - Math.abs(dx);
        const penZ = hd - Math.abs(dz);
        if (penX < penZ) {
          rx += dx >= 0 ? penX : -penX;
        } else {
          rz += dz >= 0 ? penZ : -penZ;
        }
      }
    }
  }
  return [rx, rz];
}

/** Shared raycast against all solid walls & closed doors */
export function raycastSolids(
  origin: [number, number, number],
  dir: [number, number, number],
  solids: SolidBox[],
  doorOpenMap: Record<string, boolean>,
  maxDist: number
): number {
  let best = maxDist;
  for (const s of solids) {
    if (s.doorId && doorOpenMap[s.doorId]) continue;
    const minX = s.x - s.w * 0.5;
    const maxX = s.x + s.w * 0.5;
    const minY = s.y;
    const maxY = s.y + s.h;
    const minZ = s.z - s.d * 0.5;
    const maxZ = s.z + s.d * 0.5;

    let tmin = 0;
    let tmax = best;

    // X slab
    if (Math.abs(dir[0]) < 1e-6) {
      if (origin[0] < minX || origin[0] > maxX) continue;
    } else {
      let t1 = (minX - origin[0]) / dir[0];
      let t2 = (maxX - origin[0]) / dir[0];
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
      if (t1 > tmin) tmin = t1;
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) continue;
    }

    // Y slab
    if (Math.abs(dir[1]) < 1e-6) {
      if (origin[1] < minY || origin[1] > maxY) continue;
    } else {
      let t1 = (minY - origin[1]) / dir[1];
      let t2 = (maxY - origin[1]) / dir[1];
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
      if (t1 > tmin) tmin = t1;
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) continue;
    }

    // Z slab
    if (Math.abs(dir[2]) < 1e-6) {
      if (origin[2] < minZ || origin[2] > maxZ) continue;
    } else {
      let t1 = (minZ - origin[2]) / dir[2];
      let t2 = (maxZ - origin[2]) / dir[2];
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
      if (t1 > tmin) tmin = t1;
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) continue;
    }

    // If ray starts INSIDE or flush against a solid wall/rock/tree (tmin === 0 && tmax > 0),
    // immediately block the bullet at the surface instead of letting it tunnel through!
    if (tmin === 0 && tmax > 0.001) {
      return 0.01;
    }
    if (tmin > 0 && tmin < best) {
      best = tmin;
    }
  }
  return best;
}

/**
 * Full PUBG Ballistics Raycast: stops bullets on EVERY solid wall, house roof/floor,
 * closed door, crate, rock, tree trunk + foliage canopy, AND ground/hill terrain!
 */
export function raycastWorld(
  origin: [number, number, number],
  dir: [number, number, number],
  solids: SolidBox[],
  doorOpenMap: Record<string, boolean>,
  terrainSeed: number,
  maxDist: number
): number {
  let best = raycastSolids(origin, dir, solids, doorOpenMap, maxDist);

  // Fine terrain heightmarch (0.5m steps): bullets NEVER pass through hills, ridges, or ground!
  const step = 0.5;
  let prevT = 0;
  for (let t = step; t < best; t += step) {
    const rx = origin[0] + dir[0] * t;
    const ry = origin[1] + dir[1] * t;
    const rz = origin[2] + dir[2] * t;
    const groundH = getTerrainHeight(rx, rz, terrainSeed);
    if (ry <= groundH + 0.05) {
      // Binary refine exact impact distance on terrain surface
      let lo = prevT;
      let hi = t;
      for (let k = 0; k < 4; k++) {
        const mid = (lo + hi) * 0.5;
        const my = origin[1] + dir[1] * mid;
        const mg = getTerrainHeight(origin[0] + dir[0] * mid, origin[2] + dir[2] * mid, terrainSeed);
        if (my <= mg + 0.05) hi = mid;
        else lo = mid;
      }
      best = hi;
      break;
    }
    prevT = t;
  }

  return best;
}

/** True if clear unobstructed line-of-sight exists between two eye positions (used by bots!) */
export function hasLineOfSight(
  from: [number, number, number],
  to: [number, number, number],
  solids: SolidBox[],
  doorOpenMap: Record<string, boolean>,
  terrainSeed: number
): boolean {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const dz = to[2] - from[2];
  const dist = Math.hypot(dx, dy, dz);
  if (dist < 0.2) return true;
  const dir: [number, number, number] = [dx / dist, dy / dist, dz / dist];
  const hitDist = raycastWorld(from, dir, solids, doorOpenMap, terrainSeed, dist);
  return hitDist >= dist - 0.55;
}

/** Strictly checks whether (x, z) is inside an enterable building's walls (with optional inset margin) */
export function getContainingBuilding(
  x: number,
  z: number,
  buildings: BuildingBox[],
  margin = 0
): BuildingBox | null {
  for (const b of buildings) {
    if (!b.enterable) continue;
    if (Math.abs(x - b.x) < b.w * 0.5 - margin && Math.abs(z - b.z) < b.d * 0.5 - margin) {
      return b;
    }
  }
  return null;
}

/**
 * Ensures NO player or bot can pick up a weapon, item, or Death Crate THROUGH a solid wall or closed door!
 */
export function canReachLoot(
  playerPos: [number, number, number],
  itemPos: [number, number, number],
  solids: SolidBox[],
  doorOpenMap: Record<string, boolean>
): boolean {
  // Never allow looting items through a roof/floor from a different elevation!
  if (Math.abs(playerPos[1] - itemPos[1]) > 2.15) return false;
  const from: [number, number, number] = [playerPos[0], playerPos[1] + 1.05, playerPos[2]];
  const to: [number, number, number] = [itemPos[0], Math.max(itemPos[1] + 0.15, playerPos[1] + 0.45), itemPos[2]];
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const dz = to[2] - from[2];
  const dist = Math.hypot(dx, dy, dz);
  if (dist < 0.35) return true;
  const dir: [number, number, number] = [dx / dist, dy / dist, dz / dist];
  const hitDist = raycastSolids(from, dir, solids, doorOpenMap, dist);
  return hitDist >= dist - 0.18;
}

/** Generate deterministic POIs, enterable buildings with doors, crates, trees, and safe zone phases */
export function generateIslandLayout(seed: number): IslandLayout {
  const rng = new SeededRandom(seed);

  const pois: POI[] = [
    { name: 'CentralTown', label: 'Central Town', center: [210, 210], radius: 52, type: 'town' },
    { name: 'MilitaryBase', label: 'Military Base', center: [312, 262], radius: 46, type: 'compound' },
    { name: 'WarehouseDistrict', label: 'Warehouses', center: [116, 252], radius: 46, type: 'warehouse' },
    { name: 'NorthRidge', label: 'North Ridge', center: [210, 106], radius: 42, type: 'ridge' },
    { name: 'Harbor', label: 'South Harbor', center: [214, 322], radius: 44, type: 'harbor' },
  ];

  const buildings: BuildingBox[] = [];
  const doors: DoorSpec[] = [];
  let bId = 0;
  const facings: DoorFacing[] = ['N', 'S', 'E', 'W'];

  const tryPlaceBox = (
    x: number,
    z: number,
    w: number,
    h: number,
    d: number,
    color: number,
    roofColor: number,
    style: BuildingBox['style'],
    enterable: boolean
  ) => {
    // Use max corner terrain height so interior floor is cleanly above sloped ground
    const yC = getTerrainHeight(x, z, seed);
    const y1 = getTerrainHeight(x - w * 0.45, z - d * 0.45, seed);
    const y2 = getTerrainHeight(x + w * 0.45, z - d * 0.45, seed);
    const y3 = getTerrainHeight(x - w * 0.45, z + d * 0.45, seed);
    const y4 = getTerrainHeight(x + w * 0.45, z + d * 0.45, seed);
    const minY = Math.min(yC, y1, y2, y3, y4);
    const maxY = Math.max(yC, y1, y2, y3, y4);
    if (minY < 0.8) return;
    if (enterable && maxY - minY > 2.8) return; // avoid steep cliffside houses

    for (const b of buildings) {
      if (
        Math.abs(b.x - x) < (b.w + w) * 0.5 + 3.4 &&
        Math.abs(b.z - z) < (b.d + d) * 0.5 + 3.4
      ) {
        return;
      }
    }

    const id = `b_${bId++}`;
    // Place interior floor strictly above highest terrain corner under the building
    // to completely prevent terrain triangles poking through floors (zero Z-fighting!).
    const floorY = enterable ? maxY + 0.35 : yC;

    if (enterable) {
      const doorFacing = rng.pick(facings);
      const doorId = `door_${id}`;
      const t = WALL_THICKNESS;
      const hw = w * 0.5;
      const hd = d * 0.5;

      let centerX = x;
      let centerZ = z;
      let hingeX = x;
      let hingeZ = z;

      if (doorFacing === 'S') {
        centerZ = z + hd - t * 0.5;
        hingeX = x - DOOR_WIDTH * 0.5;
        hingeZ = centerZ;
      } else if (doorFacing === 'N') {
        centerZ = z - hd + t * 0.5;
        hingeX = x - DOOR_WIDTH * 0.5;
        hingeZ = centerZ;
      } else if (doorFacing === 'E') {
        centerX = x + hw - t * 0.5;
        hingeX = centerX;
        hingeZ = z - DOOR_WIDTH * 0.5;
      } else {
        centerX = x - hw + t * 0.5;
        hingeX = centerX;
        hingeZ = z - DOOR_WIDTH * 0.5;
      }

      buildings.push({
        id,
        x,
        y: floorY,
        z,
        w,
        h,
        d,
        color,
        roofColor,
        style,
        enterable: true,
        doorFacing,
        doorId,
      });

      doors.push({
        id: doorId,
        buildingId: id,
        facing: doorFacing,
        hingeX,
        hingeY: floorY,
        hingeZ,
        centerX,
        centerZ,
        width: DOOR_WIDTH,
        height: DOOR_HEIGHT,
        thickness: 0.22,
        open: false, // Closed at match start — just like PUBG!
      });
    } else {
      buildings.push({ id, x, y: floorY, z, w, h, d, color, roofColor, style, enterable: false });
    }
  };

  // Place enterable PUBG-style buildings in every POI
  for (const poi of pois) {
    const count = poi.type === 'town' ? 10 : poi.type === 'compound' ? 8 : 7;
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2 + rng.rangeFloat(-0.22, 0.22);
      const dist = rng.rangeFloat(10, poi.radius * 0.88);
      const x = poi.center[0] + Math.cos(angle) * dist;
      const z = poi.center[1] + Math.sin(angle) * dist;

      if (poi.type === 'town') {
        const w = rng.rangeFloat(8.5, 11.5);
        const d = rng.rangeFloat(8.5, 11.5);
        const h = rng.rangeFloat(4.2, 5.2);
        const palette = [0xd6c7b2, 0xc9b79c, 0xb8c4cf, 0xd4b29a];
        tryPlaceBox(x, z, w, h, d, rng.pick(palette), 0x7c4a35, 'house', true);
      } else if (poi.type === 'compound') {
        const isTower = i === 0;
        const w = isTower ? 7.5 : rng.rangeFloat(9.5, 13);
        const d = isTower ? 7.5 : rng.rangeFloat(8.5, 10.5);
        const h = isTower ? 6.2 : rng.rangeFloat(4.2, 5.2);
        tryPlaceBox(x, z, w, h, d, 0x6a7368, 0x3e453d, isTower ? 'tower' : 'bunker', true);
      } else if (poi.type === 'warehouse') {
        const w = rng.rangeFloat(11, 15);
        const d = rng.rangeFloat(9.5, 12.5);
        const h = rng.rangeFloat(5.2, 6.4);
        tryPlaceBox(x, z, w, h, d, 0x7b8794, 0x475569, 'warehouse', true);
      } else if (poi.type === 'harbor') {
        // Mix of enterable harbor offices + shipping containers
        const isOffice = i < 4;
        if (isOffice) {
          tryPlaceBox(x, z, rng.rangeFloat(8.5, 10.5), 4.4, rng.rangeFloat(8, 10), 0x94a3b8, 0x334155, 'warehouse', true);
        } else {
          const colors = [0xc2410c, 0x1d4ed8, 0x15803d, 0xb45309];
          tryPlaceBox(x, z, rng.rangeFloat(5.5, 8), 3.4, rng.rangeFloat(3.4, 4.4), rng.pick(colors), 0x334155, 'crate', false);
        }
      } else {
        const w = rng.rangeFloat(8, 10.5);
        const d = rng.rangeFloat(8, 10.5);
        const h = rng.rangeFloat(4.2, 5.0);
        tryPlaceBox(x, z, w, h, d, 0x827970, 0x44403c, 'bunker', true);
      }
    }
  }

  // Scatter a few standalone rural houses between POIs so players can always find a house to loot
  for (let i = 0; i < 12; i++) {
    const x = rng.rangeFloat(75, ISLAND_SIZE - 75);
    const z = rng.rangeFloat(75, ISLAND_SIZE - 75);
    tryPlaceBox(x, z, rng.rangeFloat(8, 10), 4.4, rng.rangeFloat(8, 10), 0xcbb89d, 0x6b4c3b, 'house', true);
  }

  // Outdoor tactical cover boulders & supply crates (solid bullet-blocking cover across the island!)
  for (let i = 0; i < 62; i++) {
    const x = rng.rangeFloat(48, ISLAND_SIZE - 48);
    const z = rng.rangeFloat(48, ISLAND_SIZE - 48);
    const isRock = rng.chance(0.74);
    if (isRock) {
      const s = rng.rangeFloat(2.4, 5.2);
      tryPlaceBox(x, z, s, s * rng.rangeFloat(0.65, 1.05), s * rng.rangeFloat(0.8, 1.2), 0x767a7e, 0x5c6066, 'rock', false);
    } else {
      const s = rng.rangeFloat(2.0, 3.0);
      tryPlaceBox(x, z, s, s * 0.9, s, 0x9c6f44, 0x7a5430, 'crate', false);
    }
  }

  // Trees outside buildings
  const trees: TreeProp[] = [];
  for (let i = 0; i < 130; i++) {
    const x = rng.rangeFloat(45, ISLAND_SIZE - 45);
    const z = rng.rangeFloat(45, ISLAND_SIZE - 45);
    const y = getTerrainHeight(x, z, seed);
    if (y < 2.2) continue;
    let blocked = false;
    for (const b of buildings) {
      if (Math.abs(b.x - x) < b.w * 0.5 + 3.5 && Math.abs(b.z - z) < b.d * 0.5 + 3.5) {
        blocked = true;
        break;
      }
    }
    if (blocked) continue;
    trees.push({
      x,
      y,
      z,
      scale: rng.rangeFloat(0.85, 1.4),
      type: y > 9 ? 'pine' : rng.chance(0.5) ? 'pine' : 'oak',
    });
  }

  const finalX = ISLAND_HALF + rng.rangeFloat(-65, 65);
  const finalZ = ISLAND_HALF + rng.rangeFloat(-65, 65);
  const lerpCenter = (t: number): [number, number] => [
    Math.round(ISLAND_HALF + (finalX - ISLAND_HALF) * t),
    Math.round(ISLAND_HALF + (finalZ - ISLAND_HALF) * t),
  ];

  const safeZonePhases: SafeZonePhase[] = [
    { phase: 1, zoneRadius: 215, center: [ISLAND_HALF, ISLAND_HALF], waitDuration: 28, shrinkDuration: 36, damagePerSecond: 1.5 },
    { phase: 2, zoneRadius: 135, center: lerpCenter(0.35), waitDuration: 20, shrinkDuration: 30, damagePerSecond: 3.0 },
    { phase: 3, zoneRadius: 75, center: lerpCenter(0.68), waitDuration: 16, shrinkDuration: 25, damagePerSecond: 5.5 },
    { phase: 4, zoneRadius: 32, center: lerpCenter(0.9), waitDuration: 12, shrinkDuration: 20, damagePerSecond: 9.0 },
    { phase: 5, zoneRadius: 6, center: lerpCenter(1.0), waitDuration: 10, shrinkDuration: 20, damagePerSecond: 14.0 },
  ];

  return { seed, size: ISLAND_SIZE, pois, buildings, doors, trees, safeZonePhases };
}

// ============================================================
// Weapon, Healing & Boost Configs
// ============================================================

export type FireMode = 'semi' | 'auto' | 'burst' | 'bolt' | 'melee';

export type WeaponArchetype =
  | 'Unarmed'
  | 'P9-Tactical'
  | 'M4-Tactical'
  | 'AK-Vanguard'
  | 'MP-Phantom'
  | 'AWM-Striker'
  | 'SG-Breacher';

export type GunArchetype = Exclude<WeaponArchetype, 'Unarmed'>;

export interface WeaponStats {
  id: WeaponArchetype;
  name: string;
  shortName: string;
  category: 'melee' | 'pistol' | 'ar' | 'smg' | 'sniper' | 'shotgun';
  fireMode: FireMode;
  damage: number;
  pellets: number;
  fireRate: number;
  magSize: number;
  defaultReserve: number;
  range: number;
  recoil: number;
  spread: number;
  reloadTime: number;
  adsMultiplier: number;
  adsFov: number;
  headshotMultiplier: number;
  color: number;
  rarity: 'common' | 'uncommon' | 'rare' | 'epic' | 'legendary';
}

export const WEAPONS: Record<WeaponArchetype, WeaponStats> = {
  Unarmed: {
    id: 'Unarmed',
    name: 'Unarmed (Fists)',
    shortName: 'FISTS',
    category: 'melee',
    fireMode: 'melee',
    damage: 20,
    pellets: 1,
    fireRate: 130,
    magSize: 0,
    defaultReserve: 0,
    range: 2.6,
    recoil: 0.01,
    spread: 0.01,
    reloadTime: 0,
    adsMultiplier: 1,
    adsFov: 75,
    headshotMultiplier: 1.5,
    color: 0x94a3b8,
    rarity: 'common',
  },
  'P9-Tactical': {
    id: 'P9-Tactical',
    name: 'P9 Tactical Pistol',
    shortName: 'P9',
    category: 'pistol',
    fireMode: 'semi',
    damage: 24,
    pellets: 1,
    fireRate: 420,
    magSize: 15,
    defaultReserve: 45,
    range: 75,
    recoil: 0.018,
    spread: 0.018,
    reloadTime: 1.5,
    adsMultiplier: 0.5,
    adsFov: 64,
    headshotMultiplier: 2.0,
    color: 0x94a3b8,
    rarity: 'common',
  },
  'MP-Phantom': {
    id: 'MP-Phantom',
    name: 'MP-Phantom SMG',
    shortName: 'MP-PHANTOM',
    category: 'smg',
    fireMode: 'auto',
    damage: 19,
    pellets: 1,
    fireRate: 840,
    magSize: 32,
    defaultReserve: 96,
    range: 72,
    recoil: 0.014,
    spread: 0.025,
    reloadTime: 1.7,
    adsMultiplier: 0.45,
    adsFov: 60,
    headshotMultiplier: 1.6,
    color: 0x38bdf8,
    rarity: 'uncommon',
  },
  'M4-Tactical': {
    id: 'M4-Tactical',
    name: 'M4-Tactical AR',
    shortName: 'M4-TAC',
    category: 'ar',
    fireMode: 'auto',
    damage: 29,
    pellets: 1,
    fireRate: 680,
    magSize: 30,
    defaultReserve: 90,
    range: 145,
    recoil: 0.022,
    spread: 0.016,
    reloadTime: 2.1,
    adsMultiplier: 0.35,
    adsFov: 52,
    headshotMultiplier: 1.85,
    color: 0x22c55e,
    rarity: 'rare',
  },
  'AK-Vanguard': {
    id: 'AK-Vanguard',
    name: 'AK-Vanguard AR',
    shortName: 'AK-VANG',
    category: 'ar',
    fireMode: 'auto',
    damage: 37,
    pellets: 1,
    fireRate: 560,
    magSize: 30,
    defaultReserve: 90,
    range: 155,
    recoil: 0.032,
    spread: 0.02,
    reloadTime: 2.4,
    adsMultiplier: 0.4,
    adsFov: 54,
    headshotMultiplier: 2.1,
    color: 0xf59e0b,
    rarity: 'epic',
  },
  'SG-Breacher': {
    id: 'SG-Breacher',
    name: 'SG-Breacher Shotgun',
    shortName: 'SG-BREACH',
    category: 'shotgun',
    fireMode: 'semi',
    damage: 18,
    pellets: 7,
    fireRate: 110,
    magSize: 8,
    defaultReserve: 24,
    range: 34,
    recoil: 0.055,
    spread: 0.068,
    reloadTime: 2.2,
    adsMultiplier: 0.72,
    adsFov: 64,
    headshotMultiplier: 1.4,
    color: 0xef4444,
    rarity: 'rare',
  },
  'AWM-Striker': {
    id: 'AWM-Striker',
    name: 'AWM-Striker Sniper',
    shortName: 'AWM-SNIPER',
    category: 'sniper',
    fireMode: 'bolt',
    damage: 90,
    pellets: 1,
    fireRate: 48,
    magSize: 5,
    defaultReserve: 20,
    range: 280,
    recoil: 0.065,
    spread: 0.008,
    reloadTime: 2.8,
    adsMultiplier: 0.08,
    adsFov: 24,
    headshotMultiplier: 2.5,
    color: 0xa855f7,
    rarity: 'legendary',
  },
};

export type ConsumableKind = 'medkit' | 'firstaid' | 'painkiller' | 'energydrink';

export interface ConsumableConfig {
  id: ConsumableKind;
  name: string;
  useTimeMs: number;
  healAmount: number;  // 100 for Med Kit (full), 60 for First Aid (60%)
  boostAmount: number; // 60 for Painkiller, 40 for Energy Drink
}

export const CONSUMABLES: Record<ConsumableKind, ConsumableConfig> = {
  medkit: {
    id: 'medkit',
    name: 'Med Kit',
    useTimeMs: 2600,
    healAmount: 100, // Full 100% health recovery
    boostAmount: 0,
  },
  firstaid: {
    id: 'firstaid',
    name: 'First Aid Kit',
    useTimeMs: 1900,
    healAmount: 60, // Recovers 60% health
    boostAmount: 0,
  },
  painkiller: {
    id: 'painkiller',
    name: 'Painkiller',
    useTimeMs: 1700,
    healAmount: 0,
    boostAmount: 60, // Adds +60 to extra Boost Bar
  },
  energydrink: {
    id: 'energydrink',
    name: 'Energy Drink',
    useTimeMs: 1200,
    healAmount: 0,
    boostAmount: 40, // Adds +40 to extra Boost Bar
  },
};

export type LootKind =
  | 'weapon'
  | 'armor1'
  | 'armor2'
  | 'armor3'
  | 'medkit'
  | 'firstaid'
  | 'painkiller'
  | 'energydrink'
  | 'ammo';

export interface LootItem {
  id: string;
  kind: LootKind;
  weaponId?: GunArchetype;
  amount: number;
  ammoInMag?: number;   // Preserved when a player drops/swaps a gun
  ammoReserve?: number; // Preserved when a player drops/swaps a gun
  position: [number, number, number];
  buildingId?: string;
  pickedUp: boolean;
}

/** PUBG-Style Death Crate (Dead Box) dropped when any player or bot is eliminated */
export interface DeathCrate {
  id: string;
  ownerName: string;
  position: [number, number, number];
  buildingId?: string;
  items: LootItem[];
  createdAt: number;
}

export interface AutoPickupLimits {
  medkit: number;
  firstaid: number;
  painkiller: number;
  energydrink: number;
  ammoReserve: number;
  maxWeapons: number;
}

export type DropItemRequest =
  | { kind: 'weapon'; slot: number }
  | { kind: 'armor' }
  | { kind: 'medkit' }
  | { kind: 'firstaid' }
  | { kind: 'painkiller' }
  | { kind: 'energydrink' }
  | { kind: 'ammo'; amount: number };

/** Generate truly randomized PUBG-style interior + exterior loot using a fresh random seed every match */
export function generateRandomizedLoot(island: IslandLayout, randomSeed: number): LootItem[] {
  const rng = new SeededRandom(randomSeed);
  const items: LootItem[] = [];
  let idx = 0;

  const rollWeapon = (): GunArchetype => {
    const r = rng.next();
    if (r < 0.22) return 'P9-Tactical';
    if (r < 0.44) return 'MP-Phantom';
    if (r < 0.66) return 'M4-Tactical';
    if (r < 0.81) return 'SG-Breacher';
    if (r < 0.93) return 'AK-Vanguard';
    return 'AWM-Striker';
  };

  const pushRandomItem = (x: number, y: number, z: number, buildingId?: string, forceKind?: LootKind) => {
    let kind: LootKind;
    let weaponId: GunArchetype | undefined;
    let amount = 1;

    if (forceKind) {
      kind = forceKind;
      if (kind === 'weapon') weaponId = rollWeapon();
      else if (kind === 'ammo') amount = 45;
      else if (kind === 'armor1') amount = 40;
      else if (kind === 'armor2') amount = 70;
      else if (kind === 'armor3') amount = 100;
    } else {
      const r = rng.next();
      if (r < 0.34) {
        kind = 'weapon';
        weaponId = rollWeapon();
      } else if (r < 0.48) {
        kind = rng.chance(0.22) ? 'armor3' : rng.chance(0.5) ? 'armor2' : 'armor1';
        amount = kind === 'armor3' ? 100 : kind === 'armor2' ? 70 : 40;
      } else if (r < 0.57) {
        kind = 'medkit';
      } else if (r < 0.70) {
        kind = 'firstaid';
      } else if (r < 0.81) {
        kind = 'painkiller';
      } else if (r < 0.91) {
        kind = 'energydrink';
      } else {
        kind = 'ammo';
        amount = 45;
      }
    }

    items.push({
      id: `loot_${idx++}`,
      kind,
      weaponId,
      amount,
      position: [Math.round(x * 100) / 100, Math.round((y + 0.45) * 100) / 100, Math.round(z * 100) / 100],
      buildingId,
      pickedUp: false,
    });
  };

  // Spawn 4 to 6 randomized items strictly INSIDE every enterable building!
  // ZERO loose outdoor weapons on open grass — every player & bot MUST enter a house to loot!
  for (const b of island.buildings) {
    if (!b.enterable) continue;
    const marginX = Math.max(1.1, b.w * 0.5 - 1.55);
    const marginZ = Math.max(1.1, b.d * 0.5 - 1.55);
    const count = rng.rangeInt(4, 6);

    // Guarantee 1-2 randomized weapons + medical/boost supplies inside every enterable house,
    // with fresh positions & weapon rolls every single match!
    for (let i = 0; i < count; i++) {
      const lx = b.x + rng.rangeFloat(-marginX, marginX);
      const lz = b.z + rng.rangeFloat(-marginZ, marginZ);
      const force =
        i === 0
          ? 'weapon'
          : i === 1 && rng.chance(0.45)
            ? 'weapon'
            : i === 2 && rng.chance(0.65)
              ? rng.chance(0.35)
                ? 'firstaid'
                : rng.chance(0.5)
                  ? 'energydrink'
                  : 'painkiller'
              : undefined;
      pushRandomItem(lx, b.y, lz, b.id, force);
    }
  }

  return items;
}

export type BotDifficulty = 'Recruit' | 'Skilled' | 'Veteran' | 'Ace';

export interface BotSkillConfig {
  difficulty: BotDifficulty;
  accuracy: number;
  reactionTime: number;
  aggression: number;
  tacticalSkill: number;
}

// ============================================================
// Player Profile & 3D Appearance Customization
// ============================================================

export type OutfitStyle = 'tactical' | 'stealth' | 'jacket' | 'specops';
export type HairStyle = 'short' | 'spiky' | 'buzz' | 'helmet';

export interface PlayerAppearance {
  outfitStyle: OutfitStyle;
  hairStyle: HairStyle;
  skinColor: number;
  hairColor: number;
  dressColor: number;
  pantsColor: number;
  shoesColor: number;
  parachuteColor: number;
}

export const DEFAULT_APPEARANCE: PlayerAppearance = {
  outfitStyle: 'tactical',
  hairStyle: 'short',
  skinColor: 0xf1c27d,
  hairColor: 0x1f1a17,
  dressColor: 0x2563eb,
  pantsColor: 0x1e293b,
  shoesColor: 0x111827,
  parachuteColor: 0x38bdf8,
};

const VALID_OUTFITS = new Set<OutfitStyle>(['tactical', 'stealth', 'jacket', 'specops']);
const VALID_HAIRS = new Set<HairStyle>(['short', 'spiky', 'buzz', 'helmet']);

function cleanHexColor(val: unknown, fallback: number): number {
  if (typeof val === 'number' && Number.isFinite(val)) {
    return Math.max(0, Math.min(0xffffff, Math.floor(val)));
  }
  return fallback;
}

export function sanitizeAppearance(raw: unknown, fallback: PlayerAppearance = DEFAULT_APPEARANCE): PlayerAppearance {
  if (!raw || typeof raw !== 'object') return { ...fallback };
  const r = raw as Record<string, unknown>;
  const outfitStyle = VALID_OUTFITS.has(r.outfitStyle as OutfitStyle) ? (r.outfitStyle as OutfitStyle) : fallback.outfitStyle;
  const hairStyle = VALID_HAIRS.has(r.hairStyle as HairStyle) ? (r.hairStyle as HairStyle) : fallback.hairStyle;
  return {
    outfitStyle,
    hairStyle,
    skinColor: cleanHexColor(r.skinColor, fallback.skinColor),
    hairColor: cleanHexColor(r.hairColor, fallback.hairColor),
    dressColor: cleanHexColor(r.dressColor, fallback.dressColor),
    pantsColor: cleanHexColor(r.pantsColor, fallback.pantsColor),
    shoesColor: cleanHexColor(r.shoesColor, fallback.shoesColor),
    parachuteColor: cleanHexColor(r.parachuteColor, fallback.parachuteColor),
  };
}

// ============================================================
// Player & Network Protocol Types
// ============================================================

export interface PlayerSlotWeapon {
  weaponId: GunArchetype;
  ammo: number;
  reserve: number;
}

export interface ActiveItemUse {
  kind: ConsumableKind;
  startedAt: number;
  finishAt: number;
}

export interface PlayerState {
  entityId: string;
  username: string;
  isBot: boolean;
  position: [number, number, number];
  velocity: [number, number, number];
  rotation: [number, number];
  stance: 'stand' | 'crouch';
  inPlane: boolean;
  skydiving: boolean;
  health: number;
  maxHealth: number;
  armor: number;
  maxArmor: number;
  boost: number; // 0..100 extra PUBG boost bar (energy drink + painkiller)
  activeSlot: number; // -1 = unarmed fists, 0/1/2 = looted weapon slots
  weapons: (PlayerSlotWeapon | null)[];
  weaponId: WeaponArchetype;
  ammoCount: number;
  totalAmmo: number;
  reloadingUntil: number;
  medkits: number;
  firstAids: number;
  painkillers: number;
  energyDrinks: number;
  usingItem: ActiveItemUse | null;
  isAlive: boolean;
  isSprinting: boolean;
  isAiming: boolean;
  killCount: number;
  damageDealt: number;
  placement: number;
  survivalTime: number;
  color: number;
  appearance: PlayerAppearance;
}

export interface CompactPlayerSnapshot {
  id: string;
  name: string;
  isBot: boolean;
  pos: [number, number, number];
  rot: [number, number];
  stance: 'stand' | 'crouch';
  inPlane: boolean;
  skydiving: boolean;
  hp: number;
  armor: number;
  boost: number;
  weapon: WeaponArchetype;
  ammo: number;
  reserve: number;
  activeSlot: number;
  weapons: (PlayerSlotWeapon | null)[];
  medkits: number;
  firstAids: number;
  painkillers: number;
  energyDrinks: number;
  useProgress: number; // 0 if idle, 0..1 while using heal/boost item
  useKind: ConsumableKind | null;
  alive: boolean;
  aiming: boolean;
  kills: number;
  placement: number;
  color: number;
  appearance: PlayerAppearance;
}

export interface KillEvent {
  id: string;
  timestamp: number;
  victimId: string;
  victimName: string;
  killerId: string;
  killerName: string;
  weapon: WeaponArchetype | 'bluezone';
  headshot: boolean;
}

export interface ShotVisualEvent {
  shooterId: string;
  weaponId: WeaponArchetype;
  origin: [number, number, number];
  hitPoint: [number, number, number];
  hitEntityId?: string;
  headshot?: boolean;
}

export interface ChatMessage {
  id: string;
  senderId: string;
  senderName: string;
  text: string;
  timestamp: number;
}

export type MatchPhase = 'waiting' | 'lobby' | 'dropping' | 'active' | 'ending';

export interface ZoneState {
  phase: number;
  active: boolean;
  shrinking: boolean;
  radius: number;
  center: [number, number];
  targetRadius: number;
  targetCenter: [number, number];
  timer: number;
  damagePerSecond: number;
}

export interface PlaneState {
  active: boolean;
  position: [number, number, number];
  heading: number;
  progress: number;
}

export interface MatchSnapshot {
  roomId: string;
  isPrivate: boolean;
  isJoinable: boolean;
  hostId: string | null;
  hostName: string;
  fillBots: boolean;
  phase: MatchPhase;
  phaseTimer: number;
  tick: number;
  humanCount: number;
  aliveCount: number;
  totalCombatants: number;
  zone: ZoneState;
  plane: PlaneState;
  players: CompactPlayerSnapshot[];
  winnerId?: string;
  winnerName?: string;
}

export interface PlayerInputPacket {
  seq: number;
  forward: number;
  right: number;
  yaw: number;
  pitch: number;
  jump: boolean;
  sprint: boolean;
  crouch: boolean;
  aim: boolean;
  fire: boolean;
  reload: boolean;
  interact: boolean;
  dropFromPlane: boolean;
  slot?: number; // -1 = fists, 0/1/2 = weapon slot
  useItem?: ConsumableKind | null;
}

export type ClientMessage =
  | { type: 'join'; username: string; roomId?: string; createPrivate?: boolean; avatarUrl?: string; appearance?: PlayerAppearance }
  | { type: 'update_appearance'; username?: string; appearance: PlayerAppearance }
  | { type: 'set_fill_bots'; fillBots: boolean }
  | { type: 'kick_player'; targetId: string }
  | { type: 'input'; input: PlayerInputPacket }
  | { type: 'pickup_item'; lootId: string }
  | { type: 'loot_crate_item'; crateId: string; itemId: string }
  | { type: 'drop_item'; drop: DropItemRequest }
  | { type: 'toggle_door'; doorId: string; forceOpen?: boolean }
  | { type: 'chat'; text: string }
  | { type: 'start_now' }
  | { type: 'play_again' }
  | { type: 'grant_reward_pack' }
  | { type: 'ping'; t: number };

export type ServerMessage =
  | {
      type: 'init';
      roomId: string;
      isPrivate: boolean;
      playerId: string;
      island: IslandLayout;
      loot: LootItem[];
      crates?: DeathCrate[];
      doorStates: Record<string, boolean>;
      snapshot: MatchSnapshot;
      recentKills: KillEvent[];
    }
  | { type: 'snapshot'; snapshot: MatchSnapshot }
  | { type: 'shots'; shots: ShotVisualEvent[] }
  | { type: 'kill'; event: KillEvent }
  | { type: 'hit_confirm'; targetId: string; damage: number; headshot: boolean; killed: boolean }
  | { type: 'damaged'; amount: number; fromPosition: [number, number, number] | null; source: 'bullet' | 'zone' }
  | { type: 'loot_update'; pickedIds: string[]; added?: LootItem[] }
  | { type: 'crate_update'; crate?: DeathCrate; removedCrateId?: string }
  | { type: 'door_update'; doorId: string; open: boolean }
  | { type: 'chat'; message: ChatMessage }
  | { type: 'new_round'; island: IslandLayout; loot: LootItem[]; crates?: DeathCrate[]; doorStates: Record<string, boolean>; snapshot: MatchSnapshot }
  | { type: 'pong'; t: number }
  | { type: 'error'; message: string };
