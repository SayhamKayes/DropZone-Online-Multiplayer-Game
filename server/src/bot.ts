import {
  BotDifficulty,
  BotSkillConfig,
  BuildingBox,
  ISLAND_HALF,
  ISLAND_SIZE,
  IslandLayout,
  LootItem,
  PlayerInputPacket,
  PlayerState,
  SolidBox,
  WEAPONS,
  ZoneState,
  getDoorWaypoints,
  getTerrainHeight,
  hasLineOfSight,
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

  // Anti-stuck navigation tracker (prevents wall-grinding / standing still)
  private lastCheckPos: [number, number] = [0, 0];
  private lastCheckAt = 0;
  private detourUntil = 0;
  private detourAngle = 0;
  private detourSign = 1;

  constructor(entityId: string, index: number, difficulty: BotDifficulty, skill: BotSkillConfig) {
    this.entityId = entityId;
    this.difficulty = difficulty;
    this.skill = skill;
    this.dropAtProgress = 0.1 + Math.random() * 0.72;

    const baseName = BOT_NAMES[index % BOT_NAMES.length];
    const color = BOT_COLORS[index % BOT_COLORS.length];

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
    };
  }

  resetForNewRound(planePos: [number, number, number]) {
    this.targetPosition = null;
    this.detourUntil = 0;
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

  private findContainingHouse(x: number, z: number, island: IslandLayout): BuildingBox | null {
    for (const b of island.buildings) {
      if (!b.enterable) continue;
      if (Math.abs(x - b.x) < b.w * 0.5 + 0.15 && Math.abs(z - b.z) < b.d * 0.5 + 0.15) {
        return b;
      }
    }
    return null;
  }

  /**
   * PUBG-grade house-aware steering:
   * - If bot is INSIDE house A and destination is OUTSIDE house A -> cleanly exits via A's doorway!
   * - If bot is OUTSIDE house B and destination is INSIDE house B -> walks around to B's outside doorway waypoint first, then enters!
   * - If bot gets blocked by any obstacle -> smooth anti-stuck corner detour!
   */
  private steerSmart(
    input: PlayerInputPacket,
    destX: number,
    destZ: number,
    sprint: boolean,
    now: number,
    island: IslandLayout,
    doorStates: Record<string, boolean>
  ) {
    const ps = this.playerState;
    const myHouse = this.findContainingHouse(ps.position[0], ps.position[2], island);
    const destHouse = this.findContainingHouse(destX, destZ, island);

    let gx = destX;
    let gz = destZ;

    // Case 1: Need to EXIT current house cleanly via its doorway!
    if (myHouse && (!destHouse || destHouse.id !== myHouse.id)) {
      const door = island.doors.find((d) => d.buildingId === myHouse.id);
      if (door) {
        const wp = getDoorWaypoints(door);
        const distToDoor = Math.hypot(door.centerX - ps.position[0], door.centerZ - ps.position[2]);
        if (distToDoor < 3.0 && !doorStates[door.id]) input.interact = true;
        // Walk to inside doorway threshold first, then straight outside!
        const distInside = Math.hypot(wp.inside[0] - ps.position[0], wp.inside[1] - ps.position[2]);
        if (distInside > 1.35 && distToDoor > 1.8) {
          gx = wp.inside[0];
          gz = wp.inside[1];
        } else {
          gx = wp.outside[0];
          gz = wp.outside[1];
        }
      }
    }
    // Case 2: Need to ENTER a target house cleanly via its doorway!
    else if (!myHouse && destHouse) {
      const door = island.doors.find((d) => d.buildingId === destHouse.id);
      if (door) {
        const wp = getDoorWaypoints(door);
        const distToOutside = Math.hypot(wp.outside[0] - ps.position[0], wp.outside[1] - ps.position[2]);
        const distToDoor = Math.hypot(door.centerX - ps.position[0], door.centerZ - ps.position[2]);
        if (distToDoor < 3.1 && !doorStates[door.id]) input.interact = true;

        if (distToOutside > 1.6 && distToDoor > 1.9) {
          // Check if direct line to outside doorway cuts across the house itself -> route around a corner!
          const midX = (ps.position[0] + wp.outside[0]) * 0.5;
          const midZ = (ps.position[2] + wp.outside[1]) * 0.5;
          const cutsHouse =
            Math.abs(midX - destHouse.x) < destHouse.w * 0.5 + 0.8 &&
            Math.abs(midZ - destHouse.z) < destHouse.d * 0.5 + 0.8;
          if (cutsHouse) {
            // Walk around nearest outer corner of the house
            const cornerX = destHouse.x + (ps.position[0] >= destHouse.x ? 1 : -1) * (destHouse.w * 0.5 + 2.2);
            const cornerZ = destHouse.z + (ps.position[2] >= destHouse.z ? 1 : -1) * (destHouse.d * 0.5 + 2.2);
            gx = cornerX;
            gz = cornerZ;
          } else {
            gx = wp.outside[0];
            gz = wp.outside[1];
          }
        } else {
          // Aligned with doorway -> step straight inside!
          gx = wp.inside[0];
          gz = wp.inside[1];
        }
      }
    }

    // Anti-stuck check every 550ms
    if (now - this.lastCheckAt > 550) {
      const moved = Math.hypot(ps.position[0] - this.lastCheckPos[0], ps.position[2] - this.lastCheckPos[1]);
      this.lastCheckPos = [ps.position[0], ps.position[2]];
      this.lastCheckAt = now;

      if (moved < 0.38 && now > this.detourUntil) {
        this.detourSign = Math.random() < 0.5 ? -1 : 1;
        this.detourAngle = Math.atan2(-(gx - ps.position[0]), -(gz - ps.position[2])) + this.detourSign * 1.25;
        this.detourUntil = now + 950;
        input.jump = true;
      }
    }

    let yaw = Math.atan2(-(gx - ps.position[0]), -(gz - ps.position[2]));
    if (now < this.detourUntil) {
      yaw = this.detourAngle;
    }

    input.yaw = yaw;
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
    lootItems: LootItem[]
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

    // Lobby warmup: light wander
    if (phase === 'lobby') {
      if (!this.targetPosition || now - this.lastDecisionAt > 2800) {
        this.lastDecisionAt = now;
        const a = Math.random() * Math.PI * 2;
        const r = 8 + Math.random() * 20;
        this.targetPosition = [ISLAND_HALF + Math.cos(a) * r, 0, ISLAND_HALF + Math.sin(a) * r];
      }
      this.steerSmart(input, this.targetPosition[0], this.targetPosition[2], false, now, island, doorStates);
      return input;
    }

    // Plane drop
    if (ps.inPlane) {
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
      if (this.targetPosition) {
        const dx = this.targetPosition[0] - ps.position[0];
        const dz = this.targetPosition[2] - ps.position[2];
        input.yaw = Math.atan2(-dx, -dz);
        input.forward = 1;
      }
      return input;
    }

    // Automatically open any closed door right in front of the bot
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

    // Loot scanning
    let nearestLoot: LootItem | null = null;
    let nearestLootDist = hasGun ? 34 : 110;
    for (const item of lootItems) {
      if (item.pickedUp) continue;
      const d = Math.hypot(item.position[0] - ps.position[0], item.position[2] - ps.position[2]);
      if (d < 3.0) input.interact = true;
      if (!hasGun && item.kind !== 'weapon') continue;
      if (hasGun && item.kind === 'weapon' && ps.weapons[0] && ps.weapons[1]) continue;
      if (hasGun && item.kind.startsWith('armor') && item.amount <= ps.armor) continue;
      if (d < nearestLootDist) {
        nearestLootDist = d;
        nearestLoot = item;
      }
    }

    // Find closest enemy WITH REAL LINE OF SIGHT (never shoot through walls/trees/hills!)
    let visibleEnemy: PlayerState | null = null;
    let visibleDist = Infinity;
    const detectRange = hasGun ? 75 + this.skill.tacticalSkill * 45 : 10;
    const myEye: [number, number, number] = [ps.position[0], ps.position[1] + 1.6, ps.position[2]];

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

    if (hasGun) {
      const bestSlot = this.pickBestWeaponSlot(visibleDist);
      if (bestSlot !== ps.activeSlot) input.slot = bestSlot;
    }

    const distToZoneCenter = Math.hypot(ps.position[0] - zone.center[0], ps.position[2] - zone.center[1]);
    const outsideZone = distToZoneCenter > zone.radius - 12;

    // Priority 1: Engage VISIBLE enemy (strict LOS verified!)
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
      input.right = this.strafeDir * 0.85;
      if (visibleDist > 38) input.forward = 0.8;
      else if (visibleDist < 10) input.forward = -0.55;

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

    // Priority 2: Rotate smoothly into safe zone (exits house cleanly if inside!)
    if (outsideZone) {
      const angleToCenter = Math.atan2(zone.center[1] - ps.position[2], zone.center[0] - ps.position[0]);
      const tx = zone.center[0] + Math.cos(angleToCenter + Math.PI) * Math.max(8, zone.radius * 0.45);
      const tz = zone.center[1] + Math.sin(angleToCenter + Math.PI) * Math.max(8, zone.radius * 0.45);
      this.steerSmart(input, tx, tz, true, now, island, doorStates);
      return input;
    }

    // Priority 3: Move to nearest loot (clean doorway entry/exit!)
    if (nearestLoot) {
      this.steerSmart(input, nearestLoot.position[0], nearestLoot.position[2], true, now, island, doorStates);
      return input;
    }

    // Priority 4: Patrol actively inside safe zone (never stands frozen!)
    if (!this.targetPosition || now - this.lastDecisionAt > 4500 || Math.hypot(this.targetPosition[0] - ps.position[0], this.targetPosition[2] - ps.position[2]) < 4.5) {
      this.lastDecisionAt = now;
      const a = Math.random() * Math.PI * 2;
      const r = Math.random() * Math.max(15, zone.radius * 0.72);
      const tx = Math.max(25, Math.min(ISLAND_SIZE - 25, zone.center[0] + Math.cos(a) * r));
      const tz = Math.max(25, Math.min(ISLAND_SIZE - 25, zone.center[1] + Math.sin(a) * r));
      const ty = getTerrainHeight(tx, tz, island.seed);
      if (ty > 0.6) this.targetPosition = [tx, ty, tz];
    }
    if (this.targetPosition) {
      this.steerSmart(input, this.targetPosition[0], this.targetPosition[2], true, now, island, doorStates);
    }

    return input;
  }

  private pickBestWeaponSlot(enemyDist: number): number {
    const ps = this.playerState;
    let bestIdx = ps.activeSlot;
    let bestScore = -1;
    for (let i = 0; i < ps.weapons.length; i++) {
      const slot = ps.weapons[i];
      if (!slot || (slot.ammo === 0 && slot.reserve === 0)) continue;
      const w = WEAPONS[slot.weaponId];
      let score = w.damage * (w.fireRate / 300);
      if (w.category === 'sniper' && enemyDist > 55) score += 80;
      if (w.category === 'shotgun' && enemyDist < 18) score += 70;
      if (w.category === 'ar') score += 45;
      if (w.category === 'smg' && enemyDist < 40) score += 35;
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    return bestIdx;
  }
}

export function createBotSkill(difficulty: BotDifficulty): BotSkillConfig {
  switch (difficulty) {
    case 'Ace':
      return { difficulty, accuracy: 0.76, reactionTime: 190, aggression: 0.82, tacticalSkill: 0.88 };
    case 'Veteran':
      return { difficulty, accuracy: 0.60, reactionTime: 250, aggression: 0.70, tacticalSkill: 0.65 };
    case 'Skilled':
      return { difficulty, accuracy: 0.46, reactionTime: 320, aggression: 0.56, tacticalSkill: 0.45 };
    default:
      return { difficulty: 'Recruit', accuracy: 0.32, reactionTime: 410, aggression: 0.40, tacticalSkill: 0.25 };
  }
}
