import { WebSocket } from 'ws';
import {
  ADS_SPEED,
  BOOST_SPEED_MULTIPLIER,
  BotDifficulty,
  CONSUMABLES,
  CROUCH_SPEED,
  ChatMessage,
  CompactPlayerSnapshot,
  DEFAULT_APPEARANCE,
  DeathCrate,
  DropItemRequest,
  GRAVITY,
  ISLAND_HALF,
  ISLAND_SIZE,
  IslandLayout,
  JUMP_SPEED,
  KillEvent,
  LootItem,
  LootKind,
  MAX_PLAYERS,
  MatchPhase,
  MatchSnapshot,
  PLAYER_EYE_HEIGHT_CROUCH,
  PLAYER_EYE_HEIGHT_STAND,
  PLAYER_RADIUS,
  PlaneState,
  PlayerAppearance,
  PlayerInputPacket,
  PlayerState,
  SPRINT_SPEED,
  ServerMessage,
  ShotVisualEvent,
  SolidBox,
  WALK_SPEED,
  WEAPONS,
  WeaponArchetype,
  ZoneState,
  buildSolidColliders,
  canReachLoot,
  generateIslandLayout,
  generateRandomizedLoot,
  getContainingBuilding,
  getTerrainHeight,
  getWalkableFloorHeight,
  raycastWorld,
  resolveWorldCollision,
  sanitizeAppearance,
} from '../../shared/src/index';
import { BotController, createBotSkill } from './bot';

export interface HumanClient {
  ws: WebSocket;
  entityId: string;
  playerState: PlayerState;
  lastInput: PlayerInputPacket | null;
  lastFireAt: number;
  lastInteractAt: number;
  joinedAt: number;
}

const HUMAN_COLORS = [0x38bdf8, 0x34d399, 0xfbbf24, 0xf472b6, 0xc084fc, 0xfb7185, 0x2dd4bf, 0x60a5fa];

function freshRandomSeed(): number {
  return ((Date.now() ^ Math.floor(Math.random() * 0x7fffffff)) >>> 0) % 2147483640 + 1;
}

export class GameRoom {
  readonly roomId: string;
  readonly isPrivate: boolean;
  island: IslandLayout;
  solids: SolidBox[] = [];
  doorStates: Record<string, boolean> = {};
  loot: LootItem[] = [];
  crates: DeathCrate[] = [];
  private crateSeq = 1;
  humans = new Map<string, HumanClient>();
  bots = new Map<string, BotController>();
  private botLastFireAt = new Map<string, number>();

  phase: MatchPhase = 'lobby';
  phaseTimer = 10;
  tick = 0;
  hostId: string | null = null;
  fillBots = true;

  zone: ZoneState;
  plane: PlaneState;
  private planeStart: [number, number] = [30, 30];
  private planeEnd: [number, number] = [390, 390];
  private zonePhaseIndex = 0;
  private zoneStartRadius = 215;
  private zoneStartCenter: [number, number] = [ISLAND_HALF, ISLAND_HALF];
  private zoneDamageAccum = 0;

  recentKills: KillEvent[] = [];
  winnerId?: string;
  winnerName?: string;
  lastActivityAt = Date.now();

  constructor(roomId: string, isPrivate: boolean) {
    this.roomId = roomId;
    this.isPrivate = isPrivate;
    // Private Custom Rooms: STRICTLY real players ONLY (zero bots!), waiting until Host clicks START MATCH!
    this.fillBots = !isPrivate;
    this.phase = isPrivate ? 'waiting' : 'lobby';
    this.phaseTimer = isPrivate ? 0 : 8;
    this.island = generateIslandLayout(freshRandomSeed());
    this.rebuildWorldTables();
    this.zone = this.createInitialZone();
    this.plane = this.createInitialPlane();
    this.loot = generateRandomizedLoot(this.island, freshRandomSeed());
    if (!isPrivate) {
      this.ensureBotFill();
    }
  }

  private rebuildWorldTables() {
    this.solids = buildSolidColliders(this.island.buildings, this.island.doors, this.island.trees);
    this.doorStates = {};
    for (const d of this.island.doors) {
      this.doorStates[d.id] = false; // All doors start closed like PUBG
    }
  }

  private createInitialZone(): ZoneState {
    const p0 = this.island.safeZonePhases[0];
    const p1 = this.island.safeZonePhases[1];
    this.zonePhaseIndex = 0;
    this.zoneStartRadius = p0.zoneRadius;
    this.zoneStartCenter = [...p0.center];
    return {
      phase: 1,
      active: false,
      shrinking: false,
      radius: p0.zoneRadius,
      center: [...p0.center],
      targetRadius: p1.zoneRadius,
      targetCenter: [...p1.center],
      timer: p0.waitDuration,
      damagePerSecond: p0.damagePerSecond,
    };
  }

  private createInitialPlane(): PlaneState {
    const angle = Math.random() * Math.PI * 2;
    const r = ISLAND_HALF + 35;
    this.planeStart = [ISLAND_HALF - Math.cos(angle) * r, ISLAND_HALF - Math.sin(angle) * r];
    this.planeEnd = [ISLAND_HALF + Math.cos(angle) * r, ISLAND_HALF + Math.sin(angle) * r];
    return {
      active: false,
      position: [this.planeStart[0], 115, this.planeStart[1]],
      heading: Math.atan2(this.planeEnd[0] - this.planeStart[0], this.planeEnd[1] - this.planeStart[1]),
      progress: 0,
    };
  }

  private ensureBotFill() {
    // Private Custom Rooms NEVER spawn bots — strictly real human players only!
    if (this.isPrivate || this.phase === 'waiting') {
      this.bots.clear();
      this.botLastFireAt.clear();
      return;
    }
    const targetBots = this.fillBots ? Math.max(0, MAX_PLAYERS - this.humans.size) : 0;
    const difficulties: BotDifficulty[] = ['Recruit', 'Skilled', 'Veteran', 'Ace'];

    while (this.bots.size > targetBots) {
      const firstKey = this.bots.keys().next().value;
      if (!firstKey) break;
      this.bots.delete(firstKey);
      this.botLastFireAt.delete(firstKey);
    }

    let i = this.bots.size;
    while (this.bots.size < targetBots) {
      const botId = `bot_${this.roomId}_${i}_${Math.random().toString(36).slice(2, 6)}`;
      const diff = difficulties[i % difficulties.length];
      const bot = new BotController(botId, i, diff, createBotSkill(diff));
      if (this.phase === 'lobby') {
        bot.playerState.position = this.getLobbySpawn();
        bot.playerState.inPlane = false;
        bot.playerState.skydiving = false;
      } else {
        bot.playerState.position = [...this.plane.position];
        bot.playerState.inPlane = true;
      }
      this.bots.set(botId, bot);
      i++;
    }
  }

  private getLobbySpawn(): [number, number, number] {
    for (let tries = 0; tries < 25; tries++) {
      const a = Math.random() * Math.PI * 2;
      const r = 10 + Math.random() * 24;
      const x = ISLAND_HALF + Math.cos(a) * r;
      const z = ISLAND_HALF + Math.sin(a) * r;
      const inside = this.island.buildings.some(
        (b) => Math.abs(b.x - x) < b.w * 0.5 + 1.5 && Math.abs(b.z - z) < b.d * 0.5 + 1.5
      );
      if (!inside) {
        return [x, Math.max(1, getTerrainHeight(x, z, this.island.seed)), z];
      }
    }
    return [ISLAND_HALF, Math.max(1, getTerrainHeight(ISLAND_HALF, ISLAND_HALF, this.island.seed)), ISLAND_HALF];
  }

  private createEmptyPlayerState(
    entityId: string,
    username: string,
    color: number,
    startPos: [number, number, number],
    appearance: PlayerAppearance
  ): PlayerState {
    // PUBG-style: completely empty-handed, zero weapons, zero armor, zero meds!
    return {
      entityId,
      username,
      isBot: false,
      position: startPos,
      velocity: [0, 0, 0],
      rotation: [0, Math.random() * Math.PI * 2],
      stance: 'stand',
      inPlane: this.phase === 'dropping',
      skydiving: this.phase === 'active',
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

  private resetPlayerInventory(ps: PlayerState) {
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
    ps.killCount = 0;
    ps.damageDealt = 0;
    ps.placement = 0;
    ps.survivalTime = 0;
  }

  isJoinable(): boolean {
    if (this.humans.size >= MAX_PLAYERS) return false;
    return this.phase === 'waiting' || this.phase === 'lobby' || this.phase === 'dropping';
  }

  addHuman(ws: WebSocket, username: string, rawAppearance?: PlayerAppearance): HumanClient {
    this.lastActivityAt = Date.now();
    const entityId = `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    const cleanName = (username || 'Survivor').trim().slice(0, 18) || 'Survivor';
    const color = HUMAN_COLORS[this.humans.size % HUMAN_COLORS.length];
    const appearance = sanitizeAppearance(rawAppearance, { ...DEFAULT_APPEARANCE, dressColor: color, parachuteColor: color });

    const startPos: [number, number, number] =
      this.phase === 'waiting' || this.phase === 'lobby'
        ? this.getLobbySpawn()
        : this.phase === 'dropping'
          ? [...this.plane.position]
          : this.getSafeLateJoinSpawn();

    const playerState = this.createEmptyPlayerState(entityId, cleanName, color, startPos, appearance);

    const client: HumanClient = {
      ws,
      entityId,
      playerState,
      lastInput: null,
      lastFireAt: 0,
      lastInteractAt: 0,
      joinedAt: Date.now(),
    };

    this.humans.set(entityId, client);
    if (!this.hostId) {
      this.hostId = entityId;
    }

    if (this.phase === 'lobby' || this.phase === 'dropping') {
      this.ensureBotFill();
    }

    this.sendTo(client, {
      type: 'init',
      roomId: this.roomId,
      isPrivate: this.isPrivate,
      playerId: entityId,
      island: this.island,
      loot: this.loot.filter((l) => !l.pickedUp),
      crates: this.crates,
      doorStates: { ...this.doorStates },
      snapshot: this.buildSnapshot(),
      recentKills: this.recentKills.slice(-6),
    });

    // Immediately notify everyone in the room so 25-slot Custom Room lobby updates instantaneously!
    this.broadcast({ type: 'snapshot', snapshot: this.buildSnapshot() });

    return client;
  }

  private getSafeLateJoinSpawn(): [number, number, number] {
    const a = Math.random() * Math.PI * 2;
    const r = Math.random() * Math.max(12, this.zone.radius * 0.5);
    const x = Math.max(30, Math.min(ISLAND_SIZE - 30, this.zone.center[0] + Math.cos(a) * r));
    const z = Math.max(30, Math.min(ISLAND_SIZE - 30, this.zone.center[1] + Math.sin(a) * r));
    return [x, 85, z];
  }

  removeHuman(entityId: string) {
    this.humans.delete(entityId);
    this.lastActivityAt = Date.now();
    if (this.hostId === entityId) {
      const next = this.humans.keys().next().value;
      this.hostId = next ?? null;
    }
    if (this.humans.size > 0) {
      this.broadcast({ type: 'snapshot', snapshot: this.buildSnapshot() });
    }
  }

  updatePlayerAppearance(entityId: string, rawAppearance: PlayerAppearance, username?: string) {
    const client = this.humans.get(entityId);
    if (!client) return;
    client.playerState.appearance = sanitizeAppearance(rawAppearance, client.playerState.appearance);
    client.playerState.color = client.playerState.appearance.dressColor;
    if (typeof username === 'string') {
      const clean = username.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 18);
      if (clean) client.playerState.username = clean;
    }
    this.broadcast({ type: 'snapshot', snapshot: this.buildSnapshot() });
  }

  setFillBots(requesterId: string, fillBots: boolean) {
    // Private Custom Rooms are strictly real players only (no bots)
    if (this.isPrivate) return;
    if (requesterId !== this.hostId) return;
    this.fillBots = Boolean(fillBots);
    this.broadcast({ type: 'snapshot', snapshot: this.buildSnapshot() });
  }

  kickPlayer(requesterId: string, targetId: string) {
    if (!this.isPrivate || requesterId !== this.hostId || requesterId === targetId) return;
    const target = this.humans.get(targetId);
    if (!target) return;
    this.sendTo(target, { type: 'error', message: 'You were removed from the room by the Host.' });
    target.ws.close(1000, 'Kicked by host');
    this.removeHuman(targetId);
  }

  handleInput(entityId: string, input: PlayerInputPacket) {
    const client = this.humans.get(entityId);
    if (!client) return;
    this.lastActivityAt = Date.now();
    client.lastInput = input;
  }

  private lootSeq = 10000;

  handlePickupItem(entityId: string, lootId: string) {
    const client = this.humans.get(entityId);
    if (!client || !client.playerState.isAlive || client.playerState.inPlane || client.playerState.skydiving) return;
    const item = this.loot.find((l) => l.id === lootId && !l.pickedUp);
    if (!item) return;
    const d = Math.hypot(item.position[0] - client.playerState.position[0], item.position[2] - client.playerState.position[2]);
    if (d > 4.2) return;
    if (!canReachLoot(client.playerState.position, item.position, this.solids, this.doorStates)) return;

    const pickedIds: string[] = [];
    const added: LootItem[] = [];
    this.applyLootPickup(client.playerState, item, pickedIds, added);
    if (pickedIds.length > 0 || added.length > 0) {
      this.broadcast({ type: 'loot_update', pickedIds, added: added.length ? added : undefined });
    }
  }

  handleLootCrateItem(entityId: string, crateId: string, itemId: string) {
    const client = this.humans.get(entityId);
    if (!client || !client.playerState.isAlive || client.playerState.inPlane || client.playerState.skydiving) return;
    const crateIdx = this.crates.findIndex((c) => c.id === crateId);
    if (crateIdx === -1) return;
    const crate = this.crates[crateIdx];
    const d = Math.hypot(crate.position[0] - client.playerState.position[0], crate.position[2] - client.playerState.position[2]);
    if (d > 4.4) return;
    if (!canReachLoot(client.playerState.position, crate.position, this.solids, this.doorStates)) return;

    const itemIdx = crate.items.findIndex((i) => i.id === itemId && !i.pickedUp);
    if (itemIdx === -1) return;

    const pickedIds: string[] = [];
    const added: LootItem[] = [];
    this.applyLootPickup(client.playerState, crate.items[itemIdx], pickedIds, added);

    if (pickedIds.length > 0) {
      crate.items.splice(itemIdx, 1);
      if (added.length > 0) {
        this.broadcast({ type: 'loot_update', pickedIds: [], added });
      }
      if (crate.items.length === 0) {
        this.crates.splice(crateIdx, 1);
        this.broadcast({ type: 'crate_update', removedCrateId: crate.id });
      } else {
        this.broadcast({ type: 'crate_update', crate });
      }
    }
  }

  private spawnDeathCrate(victim: PlayerState) {
    const x = Math.round(victim.position[0] * 100) / 100;
    const z = Math.round(victim.position[2] * 100) / 100;
    const y = Math.round(getWalkableFloorHeight(x, z, this.island.seed, this.island.buildings, victim.position[1]) * 100) / 100;
    const pos: [number, number, number] = [x, y, z];
    const building = getContainingBuilding(x, z, this.island.buildings);

    const items: LootItem[] = [];
    const makeId = () => `ci_${++this.lootSeq}_${Math.random().toString(36).slice(2, 5)}`;

    // Pack every carried weapon with exact remaining ammo + reserve
    for (const slot of victim.weapons) {
      if (!slot) continue;
      items.push({
        id: makeId(),
        kind: 'weapon',
        weaponId: slot.weaponId,
        amount: 1,
        ammoInMag: slot.ammo,
        ammoReserve: slot.reserve,
        position: pos,
        pickedUp: false,
      });
    }

    // Pack remaining Armor Vest
    if (victim.armor > 0) {
      const amt = Math.ceil(victim.armor);
      const kind: LootKind = amt >= 80 ? 'armor3' : amt >= 50 ? 'armor2' : 'armor1';
      items.push({ id: makeId(), kind, amount: amt, position: pos, pickedUp: false });
    }

    // Pack all Med Kits, First Aid Kits, Painkillers, and Energy Drinks
    for (let i = 0; i < victim.medkits; i++) {
      items.push({ id: makeId(), kind: 'medkit', amount: 1, position: pos, pickedUp: false });
    }
    for (let i = 0; i < victim.firstAids; i++) {
      items.push({ id: makeId(), kind: 'firstaid', amount: 1, position: pos, pickedUp: false });
    }
    for (let i = 0; i < victim.painkillers; i++) {
      items.push({ id: makeId(), kind: 'painkiller', amount: 1, position: pos, pickedUp: false });
    }
    for (let i = 0; i < victim.energyDrinks; i++) {
      items.push({ id: makeId(), kind: 'energydrink', amount: 1, position: pos, pickedUp: false });
    }

    // Clear victim's inventory after packing into their Death Crate
    victim.weapons = [null, null, null];
    victim.activeSlot = -1;
    victim.weaponId = 'Unarmed';
    victim.ammoCount = 0;
    victim.totalAmmo = 0;
    victim.armor = 0;
    victim.medkits = 0;
    victim.firstAids = 0;
    victim.painkillers = 0;
    victim.energyDrinks = 0;

    const crate: DeathCrate = {
      id: `crate_${++this.crateSeq}_${Math.random().toString(36).slice(2, 5)}`,
      ownerName: victim.username,
      position: pos,
      buildingId: building?.id,
      items,
      createdAt: Date.now(),
    };
    this.crates.push(crate);
    this.broadcast({ type: 'crate_update', crate });
  }

  handleDropItem(entityId: string, drop: DropItemRequest) {
    const client = this.humans.get(entityId);
    if (!client || !client.playerState.isAlive || client.playerState.inPlane || client.playerState.skydiving) return;
    const ps = client.playerState;
    const dropped = this.createDroppedItemFromPlayer(ps, drop);
    if (dropped) {
      this.loot.push(dropped);
      this.broadcast({ type: 'loot_update', pickedIds: [], added: [dropped] });
    }
  }

  handleToggleDoor(entityId: string, doorId: string, forceOpen?: boolean) {
    const client = this.humans.get(entityId);
    if (!client || !client.playerState.isAlive || client.playerState.inPlane || client.playerState.skydiving) return;
    const door = this.island.doors.find((d) => d.id === doorId);
    if (!door) return;
    const dist = Math.hypot(door.centerX - client.playerState.position[0], door.centerZ - client.playerState.position[2]);
    if (dist > 4.0 || Math.abs(door.hingeY - client.playerState.position[1]) > 2.2) return;

    const current = Boolean(this.doorStates[doorId]);
    const next = forceOpen ? true : !current;
    if (next === current) return;
    this.doorStates[doorId] = next;
    this.broadcast({ type: 'door_update', doorId, open: next });
  }

  private getDropPositionNear(ps: PlayerState): [number, number, number] {
    const angle = ps.rotation[1] + (Math.random() - 0.5) * 0.6;
    const dist = 1.05 + Math.random() * 0.45;
    const rawX = ps.position[0] - Math.sin(angle) * dist;
    const rawZ = ps.position[2] - Math.cos(angle) * dist;
    const [x, z] = resolveWorldCollision(rawX, rawZ, ps.position[1], this.solids, this.doorStates, 0.25);
    const y = getWalkableFloorHeight(x, z, this.island.seed, this.island.buildings, ps.position[1]) + 0.42;
    return [Math.round(x * 100) / 100, Math.round(y * 100) / 100, Math.round(z * 100) / 100];
  }

  private createDroppedItemFromPlayer(ps: PlayerState, drop: DropItemRequest): LootItem | null {
    const pos = this.getDropPositionNear(ps);
    const id = `drop_${++this.lootSeq}_${Math.random().toString(36).slice(2, 5)}`;

    if (drop.kind === 'weapon') {
      const slotIdx = drop.slot;
      if (slotIdx < 0 || slotIdx >= 3) return null;
      const slot = ps.weapons[slotIdx];
      if (!slot) return null;
      ps.weapons[slotIdx] = null;

      // If dropped active weapon, switch to another carried weapon or Unarmed
      if (ps.activeSlot === slotIdx) {
        const nextIdx = ps.weapons.findIndex((s) => s !== null);
        if (nextIdx !== -1) {
          const nw = ps.weapons[nextIdx]!;
          ps.activeSlot = nextIdx;
          ps.weaponId = nw.weaponId;
          ps.ammoCount = nw.ammo;
          ps.totalAmmo = nw.reserve;
        } else {
          ps.activeSlot = -1;
          ps.weaponId = 'Unarmed';
          ps.ammoCount = 0;
          ps.totalAmmo = 0;
        }
        ps.reloadingUntil = 0;
      }

      return {
        id,
        kind: 'weapon',
        weaponId: slot.weaponId,
        amount: 1,
        ammoInMag: slot.ammo,
        ammoReserve: slot.reserve,
        position: pos,
        pickedUp: false,
      };
    }

    if (drop.kind === 'armor') {
      if (ps.armor <= 0) return null;
      const amt = Math.ceil(ps.armor);
      const kind: LootKind = amt >= 80 ? 'armor3' : amt >= 50 ? 'armor2' : 'armor1';
      ps.armor = 0;
      return { id, kind, amount: amt, position: pos, pickedUp: false };
    }

    if (drop.kind === 'medkit' && ps.medkits > 0) {
      ps.medkits--;
      return { id, kind: 'medkit', amount: 1, position: pos, pickedUp: false };
    }
    if (drop.kind === 'firstaid' && ps.firstAids > 0) {
      ps.firstAids--;
      return { id, kind: 'firstaid', amount: 1, position: pos, pickedUp: false };
    }
    if (drop.kind === 'painkiller' && ps.painkillers > 0) {
      ps.painkillers--;
      return { id, kind: 'painkiller', amount: 1, position: pos, pickedUp: false };
    }
    if (drop.kind === 'energydrink' && ps.energyDrinks > 0) {
      ps.energyDrinks--;
      return { id, kind: 'energydrink', amount: 1, position: pos, pickedUp: false };
    }
    if (drop.kind === 'ammo') {
      const slot = ps.activeSlot >= 0 ? ps.weapons[ps.activeSlot] : ps.weapons.find((s) => s !== null) ?? null;
      if (!slot || slot.reserve <= 0) return null;
      const amt = Math.min(slot.reserve, Math.max(10, drop.amount || 30));
      slot.reserve -= amt;
      if (ps.activeSlot >= 0 && ps.weapons[ps.activeSlot] === slot) {
        ps.totalAmmo = slot.reserve;
      }
      return { id, kind: 'ammo', amount: amt, position: pos, pickedUp: false };
    }
    return null;
  }

  handleChat(entityId: string, text: string) {
    const client = this.humans.get(entityId);
    if (!client) return;
    const clean = text.trim().slice(0, 120);
    if (!clean) return;
    const message: ChatMessage = {
      id: `c_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      senderId: entityId,
      senderName: client.playerState.username,
      text: clean,
      timestamp: Date.now(),
    };
    this.broadcast({ type: 'chat', message });
  }

  grantRewardPack(entityId: string) {
    const client = this.humans.get(entityId);
    if (!client || !client.playerState.isAlive) return;
    const ps = client.playerState;
    // Rewarded ad gives a small medical/boost kit (still no free guns — keep fair!)
    ps.firstAids = Math.min(4, ps.firstAids + 1);
    ps.energyDrinks = Math.min(6, ps.energyDrinks + 1);
  }

  startMatchNow(requesterId?: string) {
    if (this.phase === 'waiting') {
      // Private Custom Room: ONLY the Room Creator (Host) can start the match!
      if (this.isPrivate && requesterId && requesterId !== this.hostId) {
        const c = this.humans.get(requesterId);
        if (c) this.sendTo(c, { type: 'error', message: 'Only the Room Creator (Host) can start the match.' });
        return;
      }
      this.beginDropPhase();
    } else if (this.phase === 'lobby') {
      this.beginDropPhase();
    } else if (this.phase === 'ending') {
      if (this.isPrivate && requesterId && requesterId !== this.hostId) {
        return;
      }
      this.startNewRound();
    }
  }

  private beginDropPhase() {
    this.phase = 'dropping';
    this.phaseTimer = 18;
    this.plane = this.createInitialPlane();
    this.plane.active = true;
    this.ensureBotFill();

    // Fresh randomized loot + reset all doors closed & clear old Death Crates!
    for (const d of this.island.doors) this.doorStates[d.id] = false;
    this.loot = generateRandomizedLoot(this.island, freshRandomSeed());
    this.crates = [];

    for (const h of this.humans.values()) {
      const ps = h.playerState;
      this.resetPlayerInventory(ps);
      ps.inPlane = true;
      ps.skydiving = false;
      ps.position = [...this.plane.position];
      ps.velocity = [0, 0, 0];
    }

    for (const bot of this.bots.values()) {
      bot.resetForNewRound(this.plane.position);
    }

    // Push fresh randomized loot, empty crates & closed doors to every player
    this.broadcast({
      type: 'new_round',
      island: this.island,
      loot: this.loot,
      crates: [],
      doorStates: { ...this.doorStates },
      snapshot: this.buildSnapshot(),
    });
  }

  startNewRound() {
    this.island = generateIslandLayout(freshRandomSeed());
    this.rebuildWorldTables();
    this.zone = this.createInitialZone();
    this.plane = this.createInitialPlane();
    this.recentKills = [];
    this.crates = [];
    this.winnerId = undefined;
    this.winnerName = undefined;
    // Private rooms return to Host-controlled Waiting Lobby; Public rooms return to fast countdown lobby
    this.phase = this.isPrivate ? 'waiting' : 'lobby';
    this.phaseTimer = this.isPrivate ? 0 : 8;
    this.loot = generateRandomizedLoot(this.island, freshRandomSeed());
    this.bots.clear();
    this.botLastFireAt.clear();

    for (const h of this.humans.values()) {
      const ps = h.playerState;
      this.resetPlayerInventory(ps);
      ps.position = this.getLobbySpawn();
      ps.velocity = [0, 0, 0];
      ps.inPlane = false;
      ps.skydiving = false;
    }

    if (!this.isPrivate) {
      this.ensureBotFill();
    }

    this.broadcast({
      type: 'new_round',
      island: this.island,
      loot: this.loot,
      crates: [],
      doorStates: { ...this.doorStates },
      snapshot: this.buildSnapshot(),
    });
  }

  step(dt: number) {
    if (this.humans.size === 0) return;

    this.tick++;

    // Private Custom Room Waiting Lobby: NEVER auto-starts! Wait cleanly for Host click.
    if (this.phase === 'waiting') {
      if (this.tick % 10 === 0) {
        this.broadcast({ type: 'snapshot', snapshot: this.buildSnapshot() });
      }
      return;
    }

    const now = Date.now();
    const shotsThisTick: ShotVisualEvent[] = [];
    const pickedLootIds: string[] = [];
    const addedLootItems: LootItem[] = [];

    if (this.phase === 'lobby') {
      this.phaseTimer -= dt;
      if (this.phaseTimer <= 0) {
        this.beginDropPhase();
        return;
      }
    } else if (this.phase === 'dropping') {
      this.phaseTimer -= dt;
      this.plane.progress = Math.min(1, 1 - this.phaseTimer / 18);
      this.plane.position[0] = this.planeStart[0] + (this.planeEnd[0] - this.planeStart[0]) * this.plane.progress;
      this.plane.position[2] = this.planeStart[1] + (this.planeEnd[1] - this.planeStart[1]) * this.plane.progress;
      this.plane.position[1] = 115;

      if (this.phaseTimer <= 0) {
        this.plane.active = false;
        this.phase = 'active';
        this.zone.active = true;
        for (const ps of this.getAllPlayerStates()) {
          if (ps.inPlane) {
            ps.inPlane = false;
            ps.skydiving = true;
            ps.velocity = [0, -10, 0];
          }
        }
      }
    } else if (this.phase === 'active') {
      this.updateZone(dt);
    } else if (this.phase === 'ending') {
      this.phaseTimer -= dt;
      if (this.phaseTimer <= 0) {
        this.startNewRound();
        return;
      }
    }

    const allStates = this.getAllPlayerStates();

    for (const h of this.humans.values()) {
      const inp = h.lastInput;
      if (inp) {
        this.simulatePlayer(h.playerState, inp, dt, now, allStates, shotsThisTick, pickedLootIds, addedLootItems, h);
        inp.interact = false;
        inp.dropFromPlane = false;
        inp.useItem = null;
        inp.slot = undefined;
      } else if (h.playerState.inPlane) {
        h.playerState.position = [...this.plane.position];
      }
    }

    for (const bot of this.bots.values()) {
      const inp = bot.computeInput(
        now,
        this.phase,
        this.plane.progress,
        this.zone,
        this.island,
        this.solids,
        this.doorStates,
        allStates,
        this.loot,
        this.crates
      );
      this.simulatePlayer(bot.playerState, inp, dt, now, allStates, shotsThisTick, pickedLootIds, addedLootItems, null);
    }

    // Blue zone damage
    if (this.phase === 'active' && this.zone.active) {
      this.zoneDamageAccum += dt;
      if (this.zoneDamageAccum >= 0.5) {
        const tickDmg = this.zone.damagePerSecond * this.zoneDamageAccum;
        this.zoneDamageAccum = 0;
        for (const ps of allStates) {
          if (!ps.isAlive || ps.inPlane || ps.skydiving) continue;
          const dist = Math.hypot(ps.position[0] - this.zone.center[0], ps.position[2] - this.zone.center[1]);
          if (dist > this.zone.radius) {
            this.applyDamage(ps, tickDmg, null, 'bluezone', false);
          }
        }
      }
    }

    // Check match end
    if (this.phase === 'active' || this.phase === 'dropping') {
      const alive = allStates.filter((p) => p.isAlive);
      if (alive.length <= 1 && allStates.length > 1) {
        this.phase = 'ending';
        this.phaseTimer = 14;
        if (alive.length === 1) {
          alive[0].placement = 1;
          this.winnerId = alive[0].entityId;
          this.winnerName = alive[0].username;
        }
      }
    }

    if (pickedLootIds.length > 0 || addedLootItems.length > 0) {
      this.broadcast({
        type: 'loot_update',
        pickedIds: pickedLootIds,
        added: addedLootItems.length > 0 ? addedLootItems : undefined,
      });
    }
    if (shotsThisTick.length > 0) {
      this.broadcast({ type: 'shots', shots: shotsThisTick });
    }
    this.broadcast({ type: 'snapshot', snapshot: this.buildSnapshot() });
  }

  private updateZone(dt: number) {
    const phases = this.island.safeZonePhases;
    const currentPhase = phases[Math.min(this.zonePhaseIndex, phases.length - 1)];
    const nextPhase = phases[Math.min(this.zonePhaseIndex + 1, phases.length - 1)];

    this.zone.timer = Math.max(0, this.zone.timer - dt);
    this.zone.damagePerSecond = currentPhase.damagePerSecond;

    if (!this.zone.shrinking) {
      if (this.zone.timer <= 0 && this.zonePhaseIndex < phases.length - 1) {
        this.zone.shrinking = true;
        this.zoneStartRadius = this.zone.radius;
        this.zoneStartCenter = [...this.zone.center];
        this.zone.targetRadius = nextPhase.zoneRadius;
        this.zone.targetCenter = [...nextPhase.center];
        this.zone.timer = currentPhase.shrinkDuration;
      }
    } else {
      const progress = 1 - this.zone.timer / Math.max(1, currentPhase.shrinkDuration);
      this.zone.radius = this.zoneStartRadius + (this.zone.targetRadius - this.zoneStartRadius) * progress;
      this.zone.center[0] = this.zoneStartCenter[0] + (this.zone.targetCenter[0] - this.zoneStartCenter[0]) * progress;
      this.zone.center[1] = this.zoneStartCenter[1] + (this.zone.targetCenter[1] - this.zoneStartCenter[1]) * progress;

      if (this.zone.timer <= 0) {
        this.zone.shrinking = false;
        this.zonePhaseIndex = Math.min(this.zonePhaseIndex + 1, phases.length - 1);
        this.zone.phase = this.zonePhaseIndex + 1;
        const upcoming = phases[Math.min(this.zonePhaseIndex + 1, phases.length - 1)];
        this.zone.targetRadius = upcoming.zoneRadius;
        this.zone.targetCenter = [...upcoming.center];
        this.zone.timer = phases[this.zonePhaseIndex].waitDuration;
      }
    }
  }

  private simulatePlayer(
    ps: PlayerState,
    input: PlayerInputPacket,
    dt: number,
    now: number,
    allStates: PlayerState[],
    shotsOut: ShotVisualEvent[],
    pickedLootIds: string[],
    addedLootOut: LootItem[],
    human: HumanClient | null
  ) {
    if (!ps.isAlive) return;

    if (this.phase === 'active') {
      ps.survivalTime += dt;
    }

    // PUBG Boost Bar passive regeneration & slow drain!
    if (ps.boost > 0) {
      const regenPerSec = ps.boost >= 60 ? 3.8 : 1.6;
      if (ps.health < ps.maxHealth) {
        ps.health = Math.min(ps.maxHealth, ps.health + regenPerSec * dt);
      }
      ps.boost = Math.max(0, ps.boost - 1.2 * dt);
    }

    ps.rotation[1] = input.yaw;
    ps.rotation[0] = Math.max(-1.45, Math.min(1.45, input.pitch));

    if (ps.inPlane) {
      ps.position[0] = this.plane.position[0];
      ps.position[1] = this.plane.position[1];
      ps.position[2] = this.plane.position[2];
      if (input.dropFromPlane) {
        ps.inPlane = false;
        ps.skydiving = true;
        ps.velocity = [0, -12, 0];
      }
      return;
    }

    // Complete active consumable (Med Kit / First Aid / Painkiller / Energy Drink)
    if (ps.usingItem) {
      if (input.fire || (input.sprint && Math.abs(input.forward) > 0.5)) {
        // Firing or sprinting cancels healing
        ps.usingItem = null;
      } else if (now >= ps.usingItem.finishAt) {
        const cfg = CONSUMABLES[ps.usingItem.kind];
        if (ps.usingItem.kind === 'medkit' && ps.medkits > 0) {
          ps.medkits--;
          ps.health = ps.maxHealth; // 100% full recovery
        } else if (ps.usingItem.kind === 'firstaid' && ps.firstAids > 0) {
          ps.firstAids--;
          ps.health = Math.min(ps.maxHealth, ps.health + cfg.healAmount); // +60% health recovery
        } else if (ps.usingItem.kind === 'painkiller' && ps.painkillers > 0) {
          ps.painkillers--;
          ps.boost = Math.min(100, ps.boost + cfg.boostAmount); // +60 Boost
        } else if (ps.usingItem.kind === 'energydrink' && ps.energyDrinks > 0) {
          ps.energyDrinks--;
          ps.boost = Math.min(100, ps.boost + cfg.boostAmount); // +40 Boost
        }
        ps.usingItem = null;
      }
    }

    // Complete pending reload
    if (ps.reloadingUntil > 0 && now >= ps.reloadingUntil) {
      const slot = ps.activeSlot >= 0 ? ps.weapons[ps.activeSlot] : null;
      if (slot) {
        const w = WEAPONS[slot.weaponId];
        const need = w.magSize - slot.ammo;
        const take = Math.min(need, slot.reserve);
        slot.ammo += take;
        slot.reserve -= take;
        ps.ammoCount = slot.ammo;
        ps.totalAmmo = slot.reserve;
      }
      ps.reloadingUntil = 0;
    }

    // Weapon slot switch (-1 = unarmed fists, 0/1/2 = looted weapon slots)
    if (input.slot !== undefined && input.slot !== ps.activeSlot) {
      if (input.slot === -1) {
        ps.activeSlot = -1;
        ps.weaponId = 'Unarmed';
        ps.ammoCount = 0;
        ps.totalAmmo = 0;
        ps.reloadingUntil = 0;
      } else if (input.slot >= 0 && input.slot < 3 && ps.weapons[input.slot]) {
        const targetSlot = ps.weapons[input.slot]!;
        ps.activeSlot = input.slot;
        ps.weaponId = targetSlot.weaponId;
        ps.ammoCount = targetSlot.ammo;
        ps.totalAmmo = targetSlot.reserve;
        ps.reloadingUntil = 0;
      }
    }

    // Movement vector
    const sinY = Math.sin(input.yaw);
    const cosY = Math.cos(input.yaw);
    let moveX = -sinY * input.forward + cosY * input.right;
    let moveZ = -cosY * input.forward - sinY * input.right;
    const mag = Math.hypot(moveX, moveZ);
    if (mag > 1) {
      moveX /= mag;
      moveZ /= mag;
    }

    if (ps.skydiving) {
      ps.position[0] = Math.max(18, Math.min(ISLAND_SIZE - 18, ps.position[0] + moveX * 25 * dt));
      ps.position[2] = Math.max(18, Math.min(ISLAND_SIZE - 18, ps.position[2] + moveZ * 25 * dt));
      const fallSpeed = ps.position[1] < 38 ? 11.5 : 29;
      const prevY = ps.position[1];
      ps.position[1] -= fallSpeed * dt;
      const groundY = getWalkableFloorHeight(ps.position[0], ps.position[2], this.island.seed, this.island.buildings, prevY);
      if (ps.position[1] <= groundY) {
        ps.position[1] = groundY;
        ps.velocity[1] = 0;
        ps.skydiving = false;
      }
      return;
    }

    ps.stance = input.crouch ? 'crouch' : 'stand';
    ps.isAiming = input.aim && ps.weaponId !== 'Unarmed';
    ps.isSprinting = input.sprint && input.forward > 0.2 && !input.crouch && !ps.isAiming && !ps.usingItem;

    const boostSpeedMult = ps.boost >= 60 ? BOOST_SPEED_MULTIPLIER : 1.0;
    const healSlowMult = ps.usingItem ? 0.42 : 1.0;
    const baseSpeed = ps.stance === 'crouch'
      ? CROUCH_SPEED
      : ps.isAiming
        ? ADS_SPEED
        : ps.isSprinting
          ? SPRINT_SPEED
          : WALK_SPEED;
    const speed = baseSpeed * boostSpeedMult * healSlowMult;

    const nextX = ps.position[0] + moveX * speed * dt;
    const nextZ = ps.position[2] + moveZ * speed * dt;
    const [rx, rz] = resolveWorldCollision(nextX, nextZ, ps.position[1], this.solids, this.doorStates);
    ps.position[0] = rx;
    ps.position[2] = rz;

    const floorY = getWalkableFloorHeight(rx, rz, this.island.seed, this.island.buildings, ps.position[1]);
    const onGround = ps.position[1] <= floorY + 0.1;
    if (onGround && input.jump) {
      ps.velocity[1] = JUMP_SPEED;
    }
    ps.velocity[1] -= GRAVITY * dt;
    ps.position[1] += ps.velocity[1] * dt;
    if (ps.position[1] <= floorY) {
      ps.position[1] = floorY;
      ps.velocity[1] = 0;
    }

    // Interact [E]: Open/Close nearby door OR pick up nearby loot
    if (input.interact && (!human || now - human.lastInteractAt > 180)) {
      if (human) human.lastInteractAt = now;
      this.handleInteract(ps, pickedLootIds, addedLootOut);
    }

    // Start using healing / boost item
    if (input.useItem && !ps.usingItem) {
      const kind = input.useItem;
      const canUse =
        (kind === 'medkit' && ps.medkits > 0 && ps.health < ps.maxHealth) ||
        (kind === 'firstaid' && ps.firstAids > 0 && ps.health < ps.maxHealth) ||
        (kind === 'painkiller' && ps.painkillers > 0 && ps.boost < 100) ||
        (kind === 'energydrink' && ps.energyDrinks > 0 && ps.boost < 100);
      if (canUse) {
        ps.usingItem = {
          kind,
          startedAt: now,
          finishAt: now + CONSUMABLES[kind].useTimeMs,
        };
      }
    }

    // Start reload
    if (input.reload && ps.reloadingUntil === 0 && ps.activeSlot >= 0) {
      const slot = ps.weapons[ps.activeSlot];
      if (slot) {
        const w = WEAPONS[slot.weaponId];
        if (slot.ammo < w.magSize && slot.reserve > 0) {
          ps.reloadingUntil = now + w.reloadTime * 1000;
        }
      }
    }

    // Fire weapon OR unarmed melee punch
    if (input.fire && ps.reloadingUntil === 0 && !ps.usingItem) {
      if (ps.weaponId === 'Unarmed') {
        const w = WEAPONS.Unarmed;
        const minInt = (60 / w.fireRate) * 1000;
        const lastFire = human ? human.lastFireAt : (this.botLastFireAt.get(ps.entityId) ?? 0);
        if (now - lastFire >= minInt) {
          if (human) human.lastFireAt = now;
          else this.botLastFireAt.set(ps.entityId, now);
          this.fireWeapon(ps, w, allStates, shotsOut, human);
        }
      } else if (ps.activeSlot >= 0) {
        const slot = ps.weapons[ps.activeSlot];
        if (slot && slot.ammo > 0) {
          const w = WEAPONS[slot.weaponId];
          const minInt = (60 / w.fireRate) * 1000;
          const lastFire = human ? human.lastFireAt : (this.botLastFireAt.get(ps.entityId) ?? 0);
          if (now - lastFire >= minInt * 0.92) {
            if (human) human.lastFireAt = now;
            else this.botLastFireAt.set(ps.entityId, now);

            slot.ammo--;
            ps.ammoCount = slot.ammo;
            this.fireWeapon(ps, w, allStates, shotsOut, human);

            if (slot.ammo === 0 && slot.reserve > 0) {
              ps.reloadingUntil = now + w.reloadTime * 1000;
            }
          }
        } else if (slot && slot.ammo === 0 && slot.reserve > 0) {
          const w = WEAPONS[slot.weaponId];
          ps.reloadingUntil = now + w.reloadTime * 1000;
        }
      }
    }
  }

  private handleInteract(ps: PlayerState, pickedIds: string[], addedOut: LootItem[]) {
    let nearestLoot: LootItem | null = null;
    let lootDist = 3.1;
    for (const item of this.loot) {
      if (item.pickedUp) continue;
      const d = Math.hypot(item.position[0] - ps.position[0], item.position[2] - ps.position[2]);
      if (d < lootDist && canReachLoot(ps.position, item.position, this.solids, this.doorStates)) {
        lootDist = d;
        nearestLoot = item;
      }
    }

    let nearestDoorId: string | null = null;
    let doorDist = 3.4;
    for (const door of this.island.doors) {
      if (Math.abs(door.hingeY - ps.position[1]) > 2.2) continue;
      const d = Math.hypot(door.centerX - ps.position[0], door.centerZ - ps.position[2]);
      if (d < doorDist) {
        // Bots ONLY open closed doors — NEVER close an open door in their own face!
        if (ps.isBot && this.doorStates[door.id]) continue;
        doorDist = d;
        nearestDoorId = door.id;
      }
    }

    if (nearestDoorId && (!nearestLoot || (!this.doorStates[nearestDoorId] && doorDist <= lootDist + 0.6))) {
      const nextOpen = ps.isBot ? true : !this.doorStates[nearestDoorId];
      if (nextOpen !== Boolean(this.doorStates[nearestDoorId])) {
        this.doorStates[nearestDoorId] = nextOpen;
        this.broadcast({ type: 'door_update', doorId: nearestDoorId, open: nextOpen });
      }
      return;
    }

    if (nearestLoot) {
      this.applyLootPickup(ps, nearestLoot, pickedIds, addedOut);
      return;
    }

    // Bots can also loot reachable Death Crates directly when standing beside them!
    if (ps.isBot) {
      for (let ci = 0; ci < this.crates.length; ci++) {
        const crate = this.crates[ci];
        if (crate.items.length === 0) continue;
        const cd = Math.hypot(crate.position[0] - ps.position[0], crate.position[2] - ps.position[2]);
        if (cd < 3.2 && canReachLoot(ps.position, crate.position, this.solids, this.doorStates)) {
          const hasPrimary = Boolean(ps.weapons[0] && ps.weapons[1]);
          const itemIdx = crate.items.findIndex((it) => {
            if (it.kind === 'weapon') return !hasPrimary;
            if (it.kind.startsWith('armor')) return it.amount > ps.armor;
            if (it.kind === 'medkit') return ps.medkits < 2;
            if (it.kind === 'firstaid') return ps.firstAids < 3;
            if (it.kind === 'painkiller') return ps.painkillers < 2;
            if (it.kind === 'energydrink') return ps.energyDrinks < 3;
            return false;
          });
          if (itemIdx !== -1) {
            const subPicked: string[] = [];
            this.applyLootPickup(ps, crate.items[itemIdx], subPicked, addedOut);
            if (subPicked.length > 0) {
              crate.items.splice(itemIdx, 1);
              if (crate.items.length === 0) {
                this.crates.splice(ci, 1);
                this.broadcast({ type: 'crate_update', removedCrateId: crate.id });
              } else {
                this.broadcast({ type: 'crate_update', crate });
              }
              return;
            }
          }
        }
      }
    }

    if (nearestDoorId) {
      const nextOpen = ps.isBot ? true : !this.doorStates[nearestDoorId];
      if (nextOpen !== Boolean(this.doorStates[nearestDoorId])) {
        this.doorStates[nearestDoorId] = nextOpen;
        this.broadcast({ type: 'door_update', doorId: nearestDoorId, open: nextOpen });
      }
    }
  }

  private applyLootPickup(ps: PlayerState, best: LootItem, pickedIds: string[], addedOut: LootItem[]) {
    if (best.kind === 'weapon' && best.weaponId) {
      const w = WEAPONS[best.weaponId];
      const isPistol = best.weaponId === 'P9-Tactical';

      // PUBG-style weapon slots: Slot 0 & 1 = Primary rifles/SMG/shotgun/sniper, Slot 2 = Sidearm pistol.
      // When target slots are occupied, picking up a new gun automatically DROPS the replaced gun onto the floor!
      let targetIdx = -1;
      if (isPistol) {
        targetIdx = ps.weapons[2] === null ? 2 : ps.weapons[0] === null ? 0 : ps.weapons[1] === null ? 1 : 2;
      } else {
        if (ps.weapons[0] === null) targetIdx = 0;
        else if (ps.weapons[1] === null) targetIdx = 1;
        else targetIdx = ps.activeSlot === 0 || ps.activeSlot === 1 ? ps.activeSlot : 0;
      }

      const existing = ps.weapons[targetIdx];
      if (existing) {
        // Drop the replaced weapon right onto the ground with its current ammo!
        const droppedGun: LootItem = {
          id: `drop_${++this.lootSeq}_${Math.random().toString(36).slice(2, 5)}`,
          kind: 'weapon',
          weaponId: existing.weaponId,
          amount: 1,
          ammoInMag: existing.ammo,
          ammoReserve: existing.reserve,
          position: this.getDropPositionNear(ps),
          pickedUp: false,
        };
        this.loot.push(droppedGun);
        addedOut.push(droppedGun);
      }

      const newAmmo = best.ammoInMag !== undefined ? best.ammoInMag : w.magSize;
      const newReserve = best.ammoReserve !== undefined ? best.ammoReserve : w.defaultReserve;
      ps.weapons[targetIdx] = {
        weaponId: best.weaponId,
        ammo: newAmmo,
        reserve: newReserve,
      };

      // Auto-equip when unarmed or when swapping the currently active slot
      if (ps.activeSlot === -1 || targetIdx === ps.activeSlot) {
        ps.activeSlot = targetIdx;
        ps.weaponId = best.weaponId;
        ps.ammoCount = newAmmo;
        ps.totalAmmo = newReserve;
        ps.reloadingUntil = 0;
      }
    } else if (best.kind === 'armor1' || best.kind === 'armor2' || best.kind === 'armor3') {
      if (ps.armor >= best.amount) return;
      if (ps.armor > 0) {
        const oldAmt = Math.ceil(ps.armor);
        const oldKind: LootKind = oldAmt >= 80 ? 'armor3' : oldAmt >= 50 ? 'armor2' : 'armor1';
        const droppedArmor: LootItem = {
          id: `drop_${++this.lootSeq}_${Math.random().toString(36).slice(2, 5)}`,
          kind: oldKind,
          amount: oldAmt,
          position: this.getDropPositionNear(ps),
          pickedUp: false,
        };
        this.loot.push(droppedArmor);
        addedOut.push(droppedArmor);
      }
      ps.armor = Math.min(ps.maxArmor, best.amount);
    } else if (best.kind === 'medkit') {
      if (ps.medkits >= 6) return;
      ps.medkits = Math.min(6, ps.medkits + best.amount);
    } else if (best.kind === 'firstaid') {
      if (ps.firstAids >= 8) return;
      ps.firstAids = Math.min(8, ps.firstAids + best.amount);
    } else if (best.kind === 'painkiller') {
      if (ps.painkillers >= 8) return;
      ps.painkillers = Math.min(8, ps.painkillers + best.amount);
    } else if (best.kind === 'energydrink') {
      if (ps.energyDrinks >= 10) return;
      ps.energyDrinks = Math.min(10, ps.energyDrinks + best.amount);
    } else if (best.kind === 'ammo') {
      const slot = ps.activeSlot >= 0 ? ps.weapons[ps.activeSlot] : ps.weapons.find((s) => s !== null) ?? null;
      if (!slot || slot.reserve >= 400) return;
      slot.reserve = Math.min(400, slot.reserve + best.amount);
      if (ps.activeSlot >= 0 && ps.weapons[ps.activeSlot] === slot) {
        ps.totalAmmo = slot.reserve;
      }
    }

    best.pickedUp = true;
    pickedIds.push(best.id);
  }

  private fireWeapon(
    shooter: PlayerState,
    weapon: (typeof WEAPONS)[WeaponArchetype],
    allStates: PlayerState[],
    shotsOut: ShotVisualEvent[],
    human: HumanClient | null
  ) {
    const eyeH = shooter.stance === 'crouch' ? PLAYER_EYE_HEIGHT_CROUCH : PLAYER_EYE_HEIGHT_STAND;
    const origin: [number, number, number] = [shooter.position[0], shooter.position[1] + eyeH, shooter.position[2]];

    const basePitch = shooter.rotation[0];
    const baseYaw = shooter.rotation[1];
    const boostStability = shooter.boost >= 60 ? 0.82 : 1.0;
    const spread =
      weapon.spread *
      (shooter.isAiming ? weapon.adsMultiplier : 1) *
      (shooter.stance === 'crouch' ? 0.72 : 1) *
      boostStability;

    let totalHitDamage = 0;
    let anyHeadshot = false;
    let lastHitTargetId = '';
    let targetKilled = false;

    for (let p = 0; p < weapon.pellets; p++) {
      const yaw = baseYaw + (Math.random() - 0.5) * spread * 2;
      const pitch = basePitch + (Math.random() - 0.5) * spread * 2;

      const cosP = Math.cos(pitch);
      const dir: [number, number, number] = [-Math.sin(yaw) * cosP, Math.sin(pitch), -Math.cos(yaw) * cosP];

      // Full PUBG Ballistics Occlusion: walls, roofs, floors, closed doors, rocks, crates, tree trunks + foliage & terrain hills!
      const maxDist = raycastWorld(origin, dir, this.solids, this.doorStates, this.island.seed, weapon.range);

      let hitPlayer: PlayerState | null = null;
      let hitDist = maxDist;
      let isHeadshot = false;

      for (const target of allStates) {
        if (target.entityId === shooter.entityId || !target.isAlive || target.inPlane || target.skydiving) continue;
        const height = target.stance === 'crouch' ? 1.35 : 1.85;
        // Hit cylinder radius strictly matches PLAYER_RADIUS (0.42) so body never pokes through a wall!
        const res = rayIntersectCylinder(origin, dir, target.position, PLAYER_RADIUS, height, hitDist);
        if (res !== null && res.t < hitDist) {
          // Double-verify unobstructed path all the way to the victim's actual body centerline (0% wall/tree/rock penetration!)
          const cx = target.position[0] - origin[0];
          const cy = Math.max(target.position[1] + 0.25, Math.min(target.position[1] + height - 0.1, res.hitY)) - origin[1];
          const cz = target.position[2] - origin[2];
          const cDist = Math.hypot(cx, cy, cz);
          if (cDist > 0.2) {
            const cDir: [number, number, number] = [cx / cDist, cy / cDist, cz / cDist];
            const blockDist = raycastWorld(origin, cDir, this.solids, this.doorStates, this.island.seed, cDist);
            if (blockDist < cDist - 0.28) continue; // Blocked by wall, roof, door, tree, rock, or hill!
          }
          hitDist = res.t;
          hitPlayer = target;
          isHeadshot = res.hitY >= target.position[1] + height * 0.74;
        }
      }

      if (p < 2) {
        shotsOut.push({
          shooterId: shooter.entityId,
          weaponId: weapon.id,
          origin,
          hitPoint: [origin[0] + dir[0] * hitDist, origin[1] + dir[1] * hitDist, origin[2] + dir[2] * hitDist],
          hitEntityId: hitPlayer?.entityId,
          headshot: isHeadshot,
        });
      }

      if (hitPlayer && this.phase !== 'lobby') {
        const rawDmg = weapon.damage * (isHeadshot ? weapon.headshotMultiplier : 1);
        const killed = this.applyDamage(hitPlayer, rawDmg, shooter, weapon.id, isHeadshot);
        totalHitDamage += Math.round(rawDmg);
        anyHeadshot = anyHeadshot || isHeadshot;
        lastHitTargetId = hitPlayer.entityId;
        targetKilled = targetKilled || killed;
      }
    }

    if (human && totalHitDamage > 0) {
      this.sendTo(human, {
        type: 'hit_confirm',
        targetId: lastHitTargetId,
        damage: totalHitDamage,
        headshot: anyHeadshot,
        killed: targetKilled,
      });
    }
  }

  private applyDamage(
    victim: PlayerState,
    rawDamage: number,
    attacker: PlayerState | null,
    weapon: WeaponArchetype | 'bluezone',
    headshot: boolean
  ): boolean {
    if (!victim.isAlive) return false;

    let hpDamage = rawDamage;
    if (weapon !== 'bluezone' && victim.armor > 0) {
      const absorbed = Math.min(victim.armor, rawDamage * 0.45);
      victim.armor = Math.max(0, victim.armor - absorbed);
      hpDamage = rawDamage - absorbed;
    }

    victim.health = Math.max(0, victim.health - hpDamage);
    if (attacker) attacker.damageDealt += Math.round(hpDamage);

    const victimHuman = this.humans.get(victim.entityId);
    if (victimHuman) {
      this.sendTo(victimHuman, {
        type: 'damaged',
        amount: Math.round(hpDamage),
        fromPosition: attacker ? [...attacker.position] : null,
        source: weapon === 'bluezone' ? 'zone' : 'bullet',
      });
    }

    if (victim.health <= 0) {
      const aliveBefore = this.getAllPlayerStates().filter((p) => p.isAlive).length;
      victim.isAlive = false;
      victim.placement = aliveBefore;
      victim.usingItem = null;

      if (attacker && attacker.entityId !== victim.entityId) {
        attacker.killCount++;
      }

      // Drop PUBG-style Death Crate (Dead Box) containing all of the eliminated player's loot!
      if (this.phase === 'active' || this.phase === 'dropping') {
        this.spawnDeathCrate(victim);
      }

      const event: KillEvent = {
        id: `k_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        timestamp: Date.now(),
        victimId: victim.entityId,
        victimName: victim.username,
        killerId: attacker ? attacker.entityId : 'bluezone',
        killerName: attacker ? attacker.username : 'Blue Zone',
        weapon,
        headshot,
      };
      this.recentKills.push(event);
      if (this.recentKills.length > 20) this.recentKills.shift();
      this.broadcast({ type: 'kill', event });
      return true;
    }

    return false;
  }

  private getAllPlayerStates(): PlayerState[] {
    const arr: PlayerState[] = [];
    for (const h of this.humans.values()) arr.push(h.playerState);
    for (const b of this.bots.values()) arr.push(b.playerState);
    return arr;
  }

  buildSnapshot(): MatchSnapshot {
    const now = Date.now();
    const all = this.getAllPlayerStates();
    let aliveCount = 0;
    const players: CompactPlayerSnapshot[] = all.map((p) => {
      if (p.isAlive) aliveCount++;
      let useProgress = 0;
      let useKind = null;
      if (p.usingItem) {
        const dur = Math.max(1, p.usingItem.finishAt - p.usingItem.startedAt);
        useProgress = Math.max(0.01, Math.min(1, (now - p.usingItem.startedAt) / dur));
        useKind = p.usingItem.kind;
      }
      return {
        id: p.entityId,
        name: p.username,
        isBot: p.isBot,
        pos: [
          Math.round(p.position[0] * 100) / 100,
          Math.round(p.position[1] * 100) / 100,
          Math.round(p.position[2] * 100) / 100,
        ],
        rot: [
          Math.round(p.rotation[0] * 1000) / 1000,
          Math.round(p.rotation[1] * 1000) / 1000,
        ],
        stance: p.stance,
        inPlane: p.inPlane,
        skydiving: p.skydiving,
        hp: Math.ceil(p.health),
        armor: Math.ceil(p.armor),
        boost: Math.round(p.boost),
        weapon: p.weaponId,
        ammo: p.ammoCount,
        reserve: p.totalAmmo,
        activeSlot: p.activeSlot,
        weapons: p.weapons,
        medkits: p.medkits,
        firstAids: p.firstAids,
        painkillers: p.painkillers,
        energyDrinks: p.energyDrinks,
        useProgress,
        useKind,
        alive: p.isAlive,
        aiming: p.isAiming,
        kills: p.killCount,
        placement: p.placement,
        color: p.color,
        appearance: p.appearance,
      };
    });

    const hostClient = this.hostId ? this.humans.get(this.hostId) : null;

    return {
      roomId: this.roomId,
      isPrivate: this.isPrivate,
      isJoinable: this.isJoinable(),
      hostId: this.hostId,
      hostName: hostClient ? hostClient.playerState.username : 'Host',
      fillBots: this.fillBots,
      phase: this.phase,
      phaseTimer: Math.max(0, Math.round(this.phaseTimer * 10) / 10),
      tick: this.tick,
      humanCount: this.humans.size,
      aliveCount,
      totalCombatants: all.length,
      zone: this.zone,
      plane: this.plane,
      players,
      winnerId: this.winnerId,
      winnerName: this.winnerName,
    };
  }

  sendTo(client: HumanClient, msg: ServerMessage) {
    if (client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(JSON.stringify(msg));
    }
  }

  broadcast(msg: ServerMessage) {
    const payload = JSON.stringify(msg);
    for (const h of this.humans.values()) {
      if (h.ws.readyState === WebSocket.OPEN) {
        h.ws.send(payload);
      }
    }
  }
}

function rayIntersectCylinder(
  origin: [number, number, number],
  dir: [number, number, number],
  basePos: [number, number, number],
  radius: number,
  height: number,
  maxDist: number
): { t: number; hitY: number } | null {
  const ox = origin[0] - basePos[0];
  const oz = origin[2] - basePos[2];
  const a = dir[0] * dir[0] + dir[2] * dir[2];
  if (a < 1e-6) return null;

  const b = 2 * (ox * dir[0] + oz * dir[2]);
  const c = ox * ox + oz * oz - radius * radius;
  const disc = b * b - 4 * a * c;
  if (disc < 0) return null;

  const t = (-b - Math.sqrt(disc)) / (2 * a);
  if (t < 0.15 || t > maxDist) return null;

  const hitY = origin[1] + dir[1] * t;
  if (hitY < basePos[1] - 0.1 || hitY > basePos[1] + height + 0.15) return null;

  return { t, hitY };
}
