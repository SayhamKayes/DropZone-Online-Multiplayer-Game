import {
  BotDifficulty,
  BotSkillConfig,
  BuildingBox,
  DeathCrate,
  HairStyle,
  ISLAND_HALF,
  ISLAND_SIZE,
  IslandLayout,
  LootItem,
  OutfitStyle,
  PlayerAppearance,
  PlayerInputPacket,
  PlayerState,
  SolidBox,
  WEAPONS,
  ZoneState,
  canReachLoot,
  getContainingBuilding,
  getDoorWaypoints,
  hasLineOfSight,
  raycastSolids,
} from '../../shared/src/index';

const BOT_NAMES = [
  'ViperX', 'NovaStrike', 'GhostRecon', 'Kestrel', 'Blaze99',
  'TitanOps', 'ShadowFox', 'ApexHawk', 'Cobalt', 'Raptor7',
  'Maverick', 'Zephyr', 'Orion', 'Drifter', 'Spectre',
  'Venom', 'Pulse', 'Atlas', 'Valkyrie', 'Striker',
  'Cipher', 'Frostbite', 'Nomad', 'Reaper', 'Tempest',
];

const BOT_COLORS = [
  0xef4444, 0xf97316, 0xeab308, 0x22c55e, 0x14b8a6,
  0x3b82f6, 0x6366f1, 0xa855f7, 0xec4899, 0x06b6d4,
];

export class BotController {
  entityId: string;
  difficulty: BotDifficulty;
  skill: BotSkillConfig;
  playerState: PlayerState;

  private targetPosition: [number, number, number] | null = null;
  private dropAtProgress: number;
  private lastDecisionAt = 0;
  private strafeDir = 1;
  private strafeSwitchAt = 0;
  private burstCooldownUntil = 0;
  private seq = 0;

  // Landing tracker so bots ALWAYS land unarmed and sprint cleanly into a house first
  private wasAirborne = true;
  private landedAt = 0;

  // Advanced anti-stuck & blacklist navigation tracker (zero wall-grinding / zero freezing!)
  private lastCheckPos: [number, number] = [0, 0];
  private lastCheckAt = 0;
  private stuckCount = 0;
  private detourUntil = 0;
  private detourAngle = 0;
  private activeTargetId: string | null = null;
  private blacklistedIds = new Map<string, number>();

  constructor(entityId: string, index: number, difficulty: BotDifficulty, skill: BotSkillConfig) {
    this.entityId = entityId;
    this.difficulty = difficulty;
    this.skill = skill;
    this.dropAtProgress = 0.1 + Math.random() * 0.72;

    const baseName = BOT_NAMES[index % BOT_NAMES.length];
    const color = BOT_COLORS[index % BOT_COLORS.length];
    const outfits: OutfitStyle[] = ['tactical', 'stealth', 'jacket', 'specops'];
    const hairs: HairStyle[] = ['short', 'spiky', 'buzz', 'helmet'];
    const skins = [0xf5cfa0, 0xf1c27d, 0xe0ac69, 0xc68642, 0x8d5524];
    const hairColors = [0x1c1917, 0x451a03, 0x92400e, 0xd97706, 0x475569];
    const pantsColors = [0x1e293b, 0x334155, 0x3f3f46, 0x365314, 0x451a03];
    const shoeColors = [0x0f172a, 0x27272a, 0x44403c, 0x713f12];

    const appearance: PlayerAppearance = {
      outfitStyle: outfits[index % outfits.length],
      hairStyle: hairs[(index + 1) % hairs.length],
      skinColor: skins[index % skins.length],
      hairColor: hairColors[index % hairColors.length],
      dressColor: color,
      pantsColor: pantsColors[index % pantsColors.length],
      shoesColor: shoeColors[index % shoeColors.length],
      parachuteColor: color,
    };

    this.playerState = {
      entityId,
      username: baseName,
      isBot: true,
      position: [ISLAND_HALF, 115, ISLAND_HALF],
      velocity: [0, 0, 0],
      rotation: [0, Math.random() * Math.PI * 2],
      stance: 'stand',
      inPlane: true,
      skydiving: false,
      health: 100,
      maxHealth: 100,
      armor: 0,
      maxArmor: 100,
      boost: 0,
      activeSlot: -1,
      weapons: [null, null, null],
      weaponId: 'Unarmed',
      ammoCount: 0,
      totalAmmo: 0,
      reloadingUntil: 0,
      medkits: 0,
      firstAids: 0,
      painkillers: 0,
      energyDrinks: 0,
      usingItem: null,
      isAlive: true,
      isSprinting: false,
      isAiming: false,
      killCount: 0,
      damageDealt: 0,
      placement: 0,
      survivalTime: 0,
      color,
      appearance,
    };
  }

  resetForNewRound(planePos: [number, number, number]) {
    this.targetPosition = null;
    this.detourUntil = 0;
    this.stuckCount = 0;
    this.wasAirborne = true;
    this.landedAt = 0;
    this.activeTargetId = null;
    this.blacklistedIds.clear();
    this.dropAtProgress = 0.1 + Math.random() * 0.72;
    const ps = this.playerState;
    ps.position = [planePos[0], planePos[1], planePos[2]];
    ps.velocity = [0, 0, 0];
    ps.inPlane = true;
    ps.skydiving = false;
    ps.health = 100;
    ps.armor = 0;
    ps.boost = 0;
    ps.activeSlot = -1;
    ps.weapons = [null, null, null];
    ps.weaponId = 'Unarmed';
    ps.ammoCount = 0;
    ps.totalAmmo = 0;
    ps.reloadingUntil = 0;
    ps.medkits = 0;
    ps.firstAids = 0;
    ps.painkillers = 0;
    ps.energyDrinks = 0;
    ps.usingItem = null;
    ps.isAlive = true;
    ps.isSprinting = false;
    ps.isAiming = false;
    ps.killCount = 0;
    ps.damageDealt = 0;
    ps.placement = 0;
    ps.survivalTime = 0;
  }

  /** Compute the cleanest outer corner on the door-side of a house so bots NEVER wall-grind! */
  private getDoorSideCorner(b: BuildingBox, fromX: number, fromZ: number): [number, number] {
    const padX = b.w * 0.5 + 2.15;
    const padZ = b.d * 0.5 + 2.15;
    const f = b.doorFacing ?? 'S';

    if (f === 'S' || f === 'N') {
      const zCorner = f === 'S' ? b.z + padZ : b.z - padZ;
      const sideX = fromX >= b.x ? b.x + padX : b.x - padX;
      return [sideX, zCorner];
    } else {
      const xCorner = f === 'E' ? b.x + padX : b.x - padX;
      const sideZ = fromZ >= b.z ? b.z + padZ : b.z - padZ;
      return [xCorner, sideZ];
    }
  }

  /** Check if the 2D segment from A to B passes through a building box */
  private segmentCutsBox(ax: number, az: number, bx: number, bz: number, b: BuildingBox, pad = 0.55): boolean {
    const minX = b.x - b.w * 0.5 - pad;
    const maxX = b.x + b.w * 0.5 + pad;
    const minZ = b.z - b.d * 0.5 - pad;
    const maxZ = b.z + b.d * 0.5 + pad;
    for (let i = 1; i <= 5; i++) {
      const t = i / 6;
      const px = ax + (bx - ax) * t;
      const pz = az + (bz - az) * t;
      if (px > minX && px < maxX && pz > minZ && pz < maxZ) return true;
    }
    return false;
  }

  /**
   * PUBG-grade house-aware + 3-whisker obstacle avoidance steering:
   * - Cleanly exits houses via doorway (inside -> door -> outside) without wall oscillation!
   * - Cleanly routes around door-side exterior corner to enter houses via doorway!
   * - Casts 3 short feeler rays to glide past trees, rocks, crates, and walls smoothly!
   * - Detects stuck states fast and blacklists unreachable targets so ZERO bots ever freeze!
   */
  private steerSmart(
    input: PlayerInputPacket,
    destX: number,
    destZ: number,
    sprint: boolean,
    now: number,
    island: IslandLayout,
    solids: SolidBox[],
    doorStates: Record<string, boolean>,
    targetId: string | null = null
  ) {
    const ps = this.playerState;
    const rawHouse = getContainingBuilding(ps.position[0], ps.position[2], island.buildings, 0.22);
    // If bot is standing ON TOP of the roof, it is NOT inside the house -> can walk straight off the edge!
    const myHouse = rawHouse && ps.position[1] < rawHouse.y + rawHouse.h - 0.5 ? rawHouse : null;
    const destHouse = getContainingBuilding(destX, destZ, island.buildings, 0.05);

    this.activeTargetId = targetId;

    let gx = destX;
    let gz = destZ;
    let walkingThroughDoorway = false;

    // Case 1: Bot is INSIDE house A and destination is OUTSIDE house A -> exit cleanly via A's doorway!
    if (myHouse && (!destHouse || destHouse.id !== myHouse.id)) {
      const door = island.doors.find((d) => d.buildingId === myHouse.id);
      if (door) {
        const wp = getDoorWaypoints(door);
        const distDoor = Math.hypot(door.centerX - ps.position[0], door.centerZ - ps.position[2]);
        if (distDoor < 3.1 && !doorStates[door.id]) input.interact = true;
        const distInside = Math.hypot(wp.inside[0] - ps.position[0], wp.inside[1] - ps.position[2]);
        if (distInside > 1.25 && distDoor > 1.75) {
          gx = wp.inside[0];
          gz = wp.inside[1];
        } else {
          gx = wp.outside[0];
          gz = wp.outside[1];
          walkingThroughDoorway = true;
        }
      }
    }
    // Case 2: Bot is OUTSIDE house B and destination is INSIDE house B -> route cleanly to B's doorway!
    else if (!myHouse && destHouse) {
      const door = island.doors.find((d) => d.buildingId === destHouse.id);
      if (door) {
        const wp = getDoorWaypoints(door);
        const distOutside = Math.hypot(wp.outside[0] - ps.position[0], wp.outside[1] - ps.position[2]);
        const distDoor = Math.hypot(door.centerX - ps.position[0], door.centerZ - ps.position[2]);
        if (distDoor < 3.2 && !doorStates[door.id]) input.interact = true;

        if (distOutside < 1.65 || distDoor < 1.95) {
          // Aligned directly in front of doorway -> step straight inside!
          gx = wp.inside[0];
          gz = wp.inside[1];
          walkingThroughDoorway = true;
        } else if (this.segmentCutsBox(ps.position[0], ps.position[2], wp.outside[0], wp.outside[1], destHouse, 0.45)) {
          // On the back/side of the house -> walk around the door-adjacent exterior corner first!
          const [cx, cz] = this.getDoorSideCorner(destHouse, ps.position[0], ps.position[2]);
          gx = cx;
          gz = cz;
        } else {
          gx = wp.outside[0];
          gz = wp.outside[1];
        }
      }
    }

    // Active Anti-Stuck / Anti-Freeze detector every 500ms
    if (now - this.lastCheckAt > 500) {
      const moved = Math.hypot(ps.position[0] - this.lastCheckPos[0], ps.position[2] - this.lastCheckPos[1]);
      this.lastCheckPos = [ps.position[0], ps.position[2]];
      this.lastCheckAt = now;

      if (moved < 0.35) {
        this.stuckCount++;
        if (this.stuckCount >= 2) {
          // Blacklist stubborn target & reset waypoint cleanly so bot NEVER freezes!
          if (this.activeTargetId) {
            this.blacklistedIds.set(this.activeTargetId, now + 12_000);
          }
          this.targetPosition = null;
          this.stuckCount = 0;
        }
        const baseYaw = Math.atan2(-(gx - ps.position[0]), -(gz - ps.position[2]));
        const side = Math.random() < 0.5 ? -1 : 1;
        this.detourAngle = baseYaw + side * 1.35;
        this.detourUntil = now + 750;
        input.jump = !myHouse;
      } else {
        this.stuckCount = 0;
      }
    }

    let desiredYaw = Math.atan2(-(gx - ps.position[0]), -(gz - ps.position[2]));

    // 3-Whisker short obstacle avoidance (skipped when walking cleanly through an open doorway!)
    if (now < this.detourUntil) {
      desiredYaw = this.detourAngle;
    } else if (!walkingThroughDoorway) {
      const rayOrigin: [number, number, number] = [ps.position[0], ps.position[1] + 0.9, ps.position[2]];
      const probe = (angle: number) => {
        const dir: [number, number, number] = [-Math.sin(angle), 0, -Math.cos(angle)];
        return raycastSolids(rayOrigin, dir, solids, doorStates, 2.3);
      };
      const centerClear = probe(desiredYaw);
      if (centerClear < 1.55) {
        const leftClear = probe(desiredYaw + 0.65);
        const rightClear = probe(desiredYaw - 0.65);
        desiredYaw += leftClear >= rightClear ? 0.72 : -0.72;
      }
    }

    input.yaw = desiredYaw;
    input.pitch = 0;
    input.forward = 1;
    input.sprint = sprint;
  }

  computeInput(
    now: number,
    phase: string,
    planeProgress: number,
    zone: ZoneState,
    island: IslandLayout,
    solids: SolidBox[],
    doorStates: Record<string, boolean>,
    allPlayers: PlayerState[],
    lootItems: LootItem[],
    crates: DeathCrate[] = []
  ): PlayerInputPacket {
    const ps = this.playerState;
    const input: PlayerInputPacket = {
      seq: ++this.seq,
      forward: 0,
      right: 0,
      yaw: ps.rotation[1],
      pitch: ps.rotation[0],
      jump: false,
      sprint: false,
      crouch: false,
      aim: false,
      fire: false,
      reload: false,
      interact: false,
      dropFromPlane: false,
      useItem: null,
    };

    if (!ps.isAlive) return input;

    // Lobby warmup: active roaming (strictly unarmed)
    if (phase === 'lobby') {
      if (!this.targetPosition || now - this.lastDecisionAt > 2800) {
        this.lastDecisionAt = now;
        const a = Math.random() * Math.PI * 2;
        const r = 8 + Math.random() * 20;
        this.targetPosition = [ISLAND_HALF + Math.cos(a) * r, 0, ISLAND_HALF + Math.sin(a) * r];
      }
      this.steerSmart(input, this.targetPosition[0], this.targetPosition[2], false, now, island, solids, doorStates);
      return input;
    }

    // Plane drop
    if (ps.inPlane) {
      this.wasAirborne = true;
      if (planeProgress >= this.dropAtProgress) {
        input.dropFromPlane = true;
        const houses = island.buildings.filter((b) => b.enterable);
        if (houses.length > 0) {
          const h = houses[Math.floor(Math.random() * houses.length)];
          const door = island.doors.find((d) => d.buildingId === h.id);
          if (door) {
            const wp = getDoorWaypoints(door);
            this.targetPosition = [wp.outside[0], h.y, wp.outside[1]];
          } else {
            this.targetPosition = [h.x, h.y, h.z];
          }
        } else {
          const poi = island.pois[Math.floor(Math.random() * island.pois.length)];
          this.targetPosition = [poi.center[0], 0, poi.center[1]];
        }
      }
      return input;
    }

    if (ps.skydiving) {
      this.wasAirborne = true;
      if (this.targetPosition) {
        const dx = this.targetPosition[0] - ps.position[0];
        const dz = this.targetPosition[2] - ps.position[2];
        input.yaw = Math.atan2(-dx, -dz);
        input.forward = 1;
      }
      return input;
    }

    // Touchdown moment: record landing time so bots NEVER magically have a gun on touchdown!
    if (this.wasAirborne) {
      this.wasAirborne = false;
      this.landedAt = now;
      this.lastCheckPos = [ps.position[0], ps.position[2]];
      this.lastCheckAt = now;
      this.stuckCount = 0;
    }

    // Open any closed door right ahead of the bot (never closes open doors)
    for (const d of island.doors) {
      if (doorStates[d.id]) continue;
      if (Math.hypot(d.centerX - ps.position[0], d.centerZ - ps.position[2]) < 3.0) {
        input.interact = true;
        break;
      }
    }

    if (ps.usingItem) return input;

    // Heal & Boost smartly
    if (ps.health <= 38 && ps.medkits > 0) { input.useItem = 'medkit'; return input; }
    if (ps.health <= 62 && ps.firstAids > 0) { input.useItem = 'firstaid'; return input; }
    if (ps.boost < 40 && (ps.painkillers > 0 || ps.energyDrinks > 0)) {
      input.useItem = ps.painkillers > 0 ? 'painkiller' : 'energydrink';
      return input;
    }

    const hasGun = ps.weapons.some((w) => w !== null && (w.ammo > 0 || w.reserve > 0));
    if (hasGun && ps.weaponId !== 'Unarmed' && ps.ammoCount === 0 && ps.totalAmmo > 0) {
      input.reload = true;
    }

    const canLootNow = now - this.landedAt > 900;

    // Scan interior loot & Death Crates (respecting blacklist & unobstructed reachability!)
    let bestTargetX = 0;
    let bestTargetZ = 0;
    let bestTargetId: string | null = null;
    let bestTargetDist = hasGun ? 34 : 150;

    if (canLootNow) {
      for (const item of lootItems) {
        if (item.pickedUp) continue;
        const blUntil = this.blacklistedIds.get(item.id);
        if (blUntil && now < blUntil) continue;

        const d = Math.hypot(item.position[0] - ps.position[0], item.position[2] - ps.position[2]);
        // Only trigger pickup if bot is ACTUALLY inside with unobstructed line of sight to the item!
        if (d < 2.8 && canReachLoot(ps.position, item.position, solids, doorStates)) {
          input.interact = true;
        }
        if (!hasGun && item.kind !== 'weapon') continue;
        if (hasGun && item.kind === 'weapon' && ps.weapons[0] && ps.weapons[1]) continue;
        if (hasGun && item.kind.startsWith('armor') && item.amount <= ps.armor) continue;
        if (hasGun && item.kind === 'medkit' && ps.medkits >= 2) continue;
        if (hasGun && item.kind === 'firstaid' && ps.firstAids >= 3) continue;
        if (hasGun && item.kind === 'painkiller' && ps.painkillers >= 2) continue;
        if (hasGun && item.kind === 'energydrink' && ps.energyDrinks >= 3) continue;
        if (hasGun && item.kind === 'ammo' && ps.totalAmmo >= 180) continue;

        if (d < bestTargetDist) {
          bestTargetDist = d;
          bestTargetX = item.position[0];
          bestTargetZ = item.position[2];
          bestTargetId = item.id;
        }
      }

      // Also check nearby PUBG Death Crates (Dead Boxes) for weapons/armor/meds!
      for (const crate of crates) {
        if (crate.items.length === 0) continue;
        const blUntil = this.blacklistedIds.get(crate.id);
        if (blUntil && now < blUntil) continue;
        const wantsCrate = crate.items.some((it) => {
          if (!hasGun) return it.kind === 'weapon';
          if (it.kind === 'weapon') return !(ps.weapons[0] && ps.weapons[1]);
          if (it.kind.startsWith('armor')) return it.amount > ps.armor;
          if (it.kind === 'medkit') return ps.medkits < 2;
          if (it.kind === 'firstaid') return ps.firstAids < 3;
          return false;
        });
        if (!wantsCrate) continue;
        const d = Math.hypot(crate.position[0] - ps.position[0], crate.position[2] - ps.position[2]);
        if (d < 2.9 && canReachLoot(ps.position, crate.position, solids, doorStates)) {
          input.interact = true;
        }
        if (d < bestTargetDist) {
          bestTargetDist = d;
          bestTargetX = crate.position[0];
          bestTargetZ = crate.position[2];
          bestTargetId = crate.id;
        }
      }
    } else if (!hasGun) {
      // First 0.9s after touchdown: sprint straight toward nearest enterable house doorway!
      let nearH: BuildingBox | null = null;
      let nearD = Infinity;
      for (const b of island.buildings) {
        if (!b.enterable) continue;
        const d = Math.hypot(b.x - ps.position[0], b.z - ps.position[2]);
        if (d < nearD) { nearD = d; nearH = b; }
      }
      if (nearH) {
        this.steerSmart(input, nearH.x, nearH.z, true, now, island, solids, doorStates, nearH.id);
        return input;
      }
    }

    // Find closest enemy WITH STRICT LINE OF SIGHT (never shoot through walls/trees/hills!)
    let visibleEnemy: PlayerState | null = null;
    let visibleDist = Infinity;
    const detectRange = hasGun ? 75 + this.skill.tacticalSkill * 45 : 0; // Unarmed bots prioritize finding a house & gun first!
    const myEye: [number, number, number] = [ps.position[0], ps.position[1] + 1.6, ps.position[2]];

    if (detectRange > 0) {
      for (const other of allPlayers) {
        if (other.entityId === this.entityId || !other.isAlive || other.inPlane || other.skydiving) continue;
        const d = Math.hypot(other.position[0] - ps.position[0], other.position[2] - ps.position[2]);
        if (d < detectRange && d < visibleDist) {
          const targetEye: [number, number, number] = [other.position[0], other.position[1] + 1.35, other.position[2]];
          if (hasLineOfSight(myEye, targetEye, solids, doorStates, island.seed)) {
            visibleDist = d;
            visibleEnemy = other;
          }
        }
      }
    }

    if (hasGun) {
      const bestSlot = this.pickBestWeaponSlot(visibleDist);
      if (bestSlot !== ps.activeSlot) input.slot = bestSlot;
    }

    const distToZoneCenter = Math.hypot(ps.position[0] - zone.center[0], ps.position[2] - zone.center[1]);
    const outsideZone = distToZoneCenter > zone.radius - 12;

    // Priority 1: Engage VISIBLE enemy once armed (strict LOS verified!)
    if (visibleEnemy && hasGun && (!outsideZone || visibleDist < 34)) {
      const dx = visibleEnemy.position[0] - ps.position[0];
      const dy = (visibleEnemy.position[1] + 1.32) - (ps.position[1] + 1.6);
      const dz = visibleEnemy.position[2] - ps.position[2];
      const horiz = Math.hypot(dx, dz) || 0.001;

      const jitter = (1 - this.skill.accuracy) * 0.13;
      input.yaw = Math.atan2(-dx, -dz) + (Math.random() - 0.5) * jitter;
      input.pitch = Math.max(-1.2, Math.min(1.2, Math.atan2(dy, horiz) + (Math.random() - 0.5) * jitter * 0.7));
      input.aim = visibleDist > 18;

      if (now > this.strafeSwitchAt) {
        this.strafeDir = Math.random() < 0.5 ? -1 : 1;
        this.strafeSwitchAt = now + 700 + Math.random() * 1100;
      }
      // Don't strafe straight into a wall inside a tight house
      const inHouse = Boolean(getContainingBuilding(ps.position[0], ps.position[2], island.buildings, 0.2));
      input.right = inHouse ? this.strafeDir * 0.35 : this.strafeDir * 0.85;
      if (visibleDist > 38) input.forward = 0.8;
      else if (visibleDist < 10 && !inHouse) input.forward = -0.55;

      const w = WEAPONS[ps.weaponId];
      if (visibleDist <= w.range * 0.9 && now >= this.burstCooldownUntil) {
        if (Math.random() < 0.35 + this.skill.aggression * 0.55) {
          input.fire = true;
        }
        if (Math.random() < 0.08) {
          this.burstCooldownUntil = now + this.skill.reactionTime;
        }
      }
      return input;
    }

    // Priority 2: Rotate smoothly into Safe Zone (exits house cleanly if inside!)
    if (outsideZone) {
      const angleToCenter = Math.atan2(zone.center[1] - ps.position[2], zone.center[0] - ps.position[0]);
      const tx = zone.center[0] + Math.cos(angleToCenter + Math.PI) * Math.max(8, zone.radius * 0.45);
      const tz = zone.center[1] + Math.sin(angleToCenter + Math.PI) * Math.max(8, zone.radius * 0.45);
      this.steerSmart(input, tx, tz, true, now, island, solids, doorStates);
      return input;
    }

    // Priority 3: Move into house / to Death Crate for needed loot!
    if (bestTargetId) {
      this.steerSmart(input, bestTargetX, bestTargetZ, true, now, island, solids, doorStates, bestTargetId);
      return input;
    }

    // Priority 4: Patrol actively OUTSIDE in safe zone (never lingers frozen inside a house!)
    if (
      !this.targetPosition ||
      now - this.lastDecisionAt > 4200 ||
      Math.hypot(this.targetPosition[0] - ps.position[0], this.targetPosition[2] - ps.position[2]) < 4.5
    ) {
      this.lastDecisionAt = now;
      for (let tries = 0; tries < 10; tries++) {
        const a = Math.random() * Math.PI * 2;
        const r = Math.random() * Math.max(15, zone.radius * 0.72);
        const px = Math.max(26, Math.min(ISLAND_SIZE - 26, zone.center[0] + Math.cos(a) * r));
        const pz = Math.max(26, Math.min(ISLAND_SIZE - 26, zone.center[1] + Math.sin(a) * r));
        if (!getContainingBuilding(px, pz, island.buildings, -1.2)) {
          this.targetPosition = [px, 0, pz];
          break;
        }
      }
      if (!this.targetPosition) {
        this.targetPosition = [zone.center[0], 0, zone.center[1]];
      }
    }

    this.steerSmart(input, this.targetPosition[0], this.targetPosition[2], true, now, island, solids, doorStates);
    return input;
  }

  private pickBestWeaponSlot(enemyDist: number): number {
    const slots = this.playerState.weapons;
    let bestIdx = this.playerState.activeSlot;
    let bestScore = -1;

    for (let i = 0; i < 3; i++) {
      const s = slots[i];
      if (!s || (s.ammo === 0 && s.reserve === 0)) continue;
      let score = 10;
      if (s.weaponId === 'M4-Tactical' || s.weaponId === 'AK-Vanguard') score = 90;
      else if (s.weaponId === 'AWM-Striker') score = enemyDist > 38 ? 98 : 45;
      else if (s.weaponId === 'SG-Breacher') score = enemyDist < 16 ? 95 : 20;
      else if (s.weaponId === 'MP-Phantom') score = enemyDist < 32 ? 85 : 55;
      else if (s.weaponId === 'P9-Tactical') score = 30;
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }

    return bestScore >= 0 ? bestIdx : -1;
  }
}

export function createBotSkill(difficulty: BotDifficulty): BotSkillConfig {
  switch (difficulty) {
    case 'Recruit':
      return { difficulty, accuracy: 0.32, reactionTime: 620, aggression: 0.35, tacticalSkill: 0.25 };
    case 'Skilled':
      return { difficulty, accuracy: 0.50, reactionTime: 410, aggression: 0.55, tacticalSkill: 0.55 };
    case 'Veteran':
      return { difficulty, accuracy: 0.68, reactionTime: 270, aggression: 0.72, tacticalSkill: 0.78 };
    case 'Ace':
      return { difficulty, accuracy: 0.82, reactionTime: 180, aggression: 0.85, tacticalSkill: 0.92 };
  }
}
