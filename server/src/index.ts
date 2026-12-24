//
// Authoritative WebSocket Multiplayer Server for Dropzone 25 (CrazyGames + Render Ready)
// Security hardened: Origin allowlist, IP connection limits, WS rate limiting,
// payload size caps, strict input sanitization, heartbeat cleanup & graceful shutdown.
//

import http from 'http';
import path from 'path';
import fs from 'fs';
import express from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import { ClientMessage, MAX_PLAYERS, PlayerInputPacket, SERVER_TICK_RATE } from '../../shared/src/index';
import { GameRoom } from './room';

const PORT = parseInt(process.env.PORT || '8080', 10);
const HOST = process.env.HOST || '0.0.0.0';
const MAX_ROOMS = parseInt(process.env.MAX_ROOMS || '60', 10);
const MAX_CONNECTIONS_PER_IP = parseInt(process.env.MAX_CONNECTIONS_PER_IP || '12', 10);
const MAX_MSGS_PER_SECOND = 65;
const MAX_WS_PAYLOAD_BYTES = 8 * 1024; // 8 KB max message size

// Optional comma-separated allowed origin domains (e.g. "crazygames.com,crazygames.io,localhost")
// Leave unset to allow any origin during initial setup/testing.
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);

function isOriginAllowed(originHeader: string | undefined): boolean {
  if (ALLOWED_ORIGINS.length === 0) return true;
  if (!originHeader) return true; // Non-browser health/smoke probes
  try {
    const hostname = new URL(originHeader).hostname.toLowerCase();
    return ALLOWED_ORIGINS.some((allowed) => hostname === allowed || hostname.endsWith('.' + allowed));
  } catch {
    return false;
  }
}

function getClientIp(req: http.IncomingMessage): string {
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.length > 0) {
    return xff.split(',')[0].trim();
  }
  return req.socket.remoteAddress || 'unknown';
}

function sanitizeInput(raw: unknown): PlayerInputPacket | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const clamp = (v: unknown, mn: number, mx: number) => {
    const n = typeof v === 'number' && Number.isFinite(v) ? v : 0;
    return Math.max(mn, Math.min(mx, n));
  };

  const validUse =
    r.useItem === 'medkit' || r.useItem === 'firstaid' || r.useItem === 'painkiller' || r.useItem === 'energydrink'
      ? r.useItem
      : null;

  const slot =
    typeof r.slot === 'number' && Number.isInteger(r.slot) && r.slot >= -1 && r.slot <= 2 ? r.slot : undefined;

  return {
    seq: typeof r.seq === 'number' && Number.isFinite(r.seq) ? Math.floor(r.seq) : 0,
    forward: clamp(r.forward, -1, 1),
    right: clamp(r.right, -1, 1),
    yaw: clamp(r.yaw, -1000, 1000),
    pitch: clamp(r.pitch, -1.5, 1.5),
    jump: Boolean(r.jump),
    sprint: Boolean(r.sprint),
    crouch: Boolean(r.crouch),
    aim: Boolean(r.aim),
    fire: Boolean(r.fire),
    reload: Boolean(r.reload),
    interact: Boolean(r.interact),
    dropFromPlane: Boolean(r.dropFromPlane),
    slot,
    useItem: validUse,
  };
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '16kb' }));

// Security headers + CORS for CrazyGames iframe origin
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');

  const origin = req.headers.origin;
  if (ALLOWED_ORIGINS.length === 0) {
    res.setHeader('Access-Control-Allow-Origin', '*');
  } else if (origin && isOriginAllowed(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') {
    res.sendStatus(204);
    return;
  }
  next();
});

const rooms = new Map<string, GameRoom>();
const ipConnections = new Map<string, number>();

function generateRoomCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

function findOrCreateRoom(requestedRoomId?: string, createPrivate?: boolean): GameRoom | null {
  if (requestedRoomId) {
    const cleanId = requestedRoomId.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 24);
    if (cleanId) {
      const existing = rooms.get(cleanId);
      if (existing) return existing;
      if (rooms.size >= MAX_ROOMS) return null;
      const created = new GameRoom(cleanId, true);
      rooms.set(cleanId, created);
      console.log(`[Room] Created invited/private room ${cleanId}`);
      return created;
    }
  }

  if (createPrivate) {
    if (rooms.size >= MAX_ROOMS) return null;
    let code = generateRoomCode();
    while (rooms.has(code)) code = generateRoomCode();
    const created = new GameRoom(code, true);
    rooms.set(code, created);
    console.log(`[Room] Created private room ${code}`);
    return created;
  }

  for (const room of rooms.values()) {
    if (!room.isPrivate && room.isJoinable() && room.humans.size < MAX_PLAYERS) {
      return room;
    }
  }

  if (rooms.size >= MAX_ROOMS) {
    // Fallback to any public room with space
    for (const room of rooms.values()) {
      if (!room.isPrivate && room.humans.size < MAX_PLAYERS) return room;
    }
    return null;
  }

  let code = `PUB-${generateRoomCode().slice(0, 4)}`;
  while (rooms.has(code)) code = `PUB-${generateRoomCode().slice(0, 4)}`;
  const created = new GameRoom(code, false);
  rooms.set(code, created);
  console.log(`[Room] Created public room ${code}`);
  return created;
}

// Health & room directory endpoints
app.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    game: 'Dropzone 25',
    rooms: rooms.size,
    players: Array.from(rooms.values()).reduce((sum, r) => sum + r.humans.size, 0),
    uptime: Math.floor(process.uptime()),
  });
});

app.get('/api/rooms', (_req, res) => {
  const list = Array.from(rooms.values())
    .filter((r) => !r.isPrivate)
    .map((r) => ({
      roomId: r.roomId,
      phase: r.phase,
      humans: r.humans.size,
      maxPlayers: MAX_PLAYERS,
      joinable: r.isJoinable(),
    }));
  res.json({ rooms: list });
});

// Optionally serve built client static files when present (local play; omitted on server-only Render deploy)
const clientDistCandidates = [
  path.resolve(__dirname, '../../../client/dist'),
  path.resolve(__dirname, '../../client/dist'),
  path.resolve(process.cwd(), 'client/dist'),
];
const clientDist = clientDistCandidates.find((p) => fs.existsSync(path.join(p, 'index.html')));
if (clientDist) {
  app.use(express.static(clientDist));
  console.log(`[HTTP] Serving static client from ${clientDist}`);
} else {
  app.get('/', (_req, res) => {
    res.json({ service: 'Dropzone 25 Multiplayer Server', status: 'online', health: '/health' });
  });
}

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_WS_PAYLOAD_BYTES });

interface TrackedSocket extends WebSocket {
  isAlive?: boolean;
  clientIp?: string;
}

server.on('upgrade', (request, socket, head) => {
  if (!isOriginAllowed(request.headers.origin)) {
    socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
    socket.destroy();
    return;
  }

  const ip = getClientIp(request);
  const currentCount = ipConnections.get(ip) || 0;
  if (currentCount >= MAX_CONNECTIONS_PER_IP) {
    socket.write('HTTP/1.1 429 Too Many Requests\r\n\r\n');
    socket.destroy();
    return;
  }

  wss.handleUpgrade(request, socket, head, (ws) => {
    const tracked = ws as TrackedSocket;
    tracked.clientIp = ip;
    tracked.isAlive = true;
    ipConnections.set(ip, currentCount + 1);
    wss.emit('connection', tracked, request);
  });
});

wss.on('connection', (ws: TrackedSocket) => {
  let activeRoom: GameRoom | null = null;
  let entityId: string | null = null;
  let msgWindowStart = Date.now();
  let msgCountInWindow = 0;

  ws.on('pong', () => {
    ws.isAlive = true;
  });

  ws.on('message', (raw) => {
    // Per-socket rate limiting to prevent spam/flood DoS
    const now = Date.now();
    if (now - msgWindowStart >= 1000) {
      msgWindowStart = now;
      msgCountInWindow = 0;
    }
    msgCountInWindow++;
    if (msgCountInWindow > MAX_MSGS_PER_SECOND) {
      ws.close(1008, 'Rate limit exceeded');
      return;
    }

    let msg: ClientMessage;
    try {
      msg = JSON.parse(raw.toString()) as ClientMessage;
    } catch {
      return;
    }
    if (!msg || typeof msg.type !== 'string') return;

    if (msg.type === 'ping') {
      if (ws.readyState === WebSocket.OPEN && typeof msg.t === 'number' && Number.isFinite(msg.t)) {
        ws.send(JSON.stringify({ type: 'pong', t: msg.t }));
      }
      return;
    }

    if (msg.type === 'join') {
      if (activeRoom && entityId) {
        activeRoom.removeHuman(entityId);
      }
      const room = findOrCreateRoom(
        typeof msg.roomId === 'string' ? msg.roomId : undefined,
        Boolean(msg.createPrivate)
      );
      if (!room) {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'error', message: 'Server at max room capacity, please retry shortly.' }));
        }
        return;
      }
      const safeName = (typeof msg.username === 'string' ? msg.username : 'Survivor')
        .replace(/[\u0000-\u001f\u007f]/g, '')
        .trim()
        .slice(0, 18) || 'Survivor';
      const client = room.addHuman(ws, safeName, msg.appearance);
      activeRoom = room;
      entityId = client.entityId;
      console.log(`[WS] ${client.playerState.username} (${entityId}) joined ${room.roomId} (${room.humans.size} humans)`);
      return;
    }

    if (!activeRoom || !entityId) return;

    switch (msg.type) {
      case 'update_appearance':
        activeRoom.updatePlayerAppearance(entityId, msg.appearance, msg.username);
        break;
      case 'set_fill_bots':
        activeRoom.setFillBots(entityId, Boolean(msg.fillBots));
        break;
      case 'kick_player':
        if (typeof msg.targetId === 'string') activeRoom.kickPlayer(entityId, msg.targetId.slice(0, 48));
        break;
      case 'input': {
        const cleanInput = sanitizeInput(msg.input);
        if (cleanInput) activeRoom.handleInput(entityId, cleanInput);
        break;
      }
      case 'pickup_item':
        if (typeof msg.lootId === 'string') activeRoom.handlePickupItem(entityId, msg.lootId.slice(0, 48));
        break;
      case 'loot_crate_item':
        if (typeof msg.crateId === 'string' && typeof msg.itemId === 'string') {
          activeRoom.handleLootCrateItem(entityId, msg.crateId.slice(0, 48), msg.itemId.slice(0, 48));
        }
        break;
      case 'drop_item':
        if (msg.drop && typeof msg.drop === 'object') activeRoom.handleDropItem(entityId, msg.drop);
        break;
      case 'toggle_door':
        if (typeof msg.doorId === 'string') {
          activeRoom.handleToggleDoor(entityId, msg.doorId.slice(0, 48), Boolean(msg.forceOpen));
        }
        break;
      case 'chat':
        if (typeof msg.text === 'string') {
          const cleanText = msg.text.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 120);
          if (cleanText) activeRoom.handleChat(entityId, cleanText);
        }
        break;
      case 'start_now':
      case 'play_again':
        activeRoom.startMatchNow(entityId);
        break;
      case 'grant_reward_pack':
        activeRoom.grantRewardPack(entityId);
        break;
    }
  });

  const cleanup = () => {
    if (activeRoom && entityId) {
      console.log(`[WS] ${entityId} left ${activeRoom.roomId}`);
      activeRoom.removeHuman(entityId);
      activeRoom = null;
      entityId = null;
    }
    if (ws.clientIp) {
      const next = Math.max(0, (ipConnections.get(ws.clientIp) || 1) - 1);
      if (next === 0) ipConnections.delete(ws.clientIp);
      else ipConnections.set(ws.clientIp, next);
      ws.clientIp = undefined;
    }
  };

  ws.on('close', cleanup);
  ws.on('error', cleanup);
});

// 20Hz authoritative simulation loop + idle room cleanup
const DT = 1 / SERVER_TICK_RATE;
const simInterval = setInterval(() => {
  const now = Date.now();
  for (const [roomId, room] of rooms.entries()) {
    if (room.humans.size === 0 && now - room.lastActivityAt > 30_000) {
      rooms.delete(roomId);
      console.log(`[Room] Cleaned up empty room ${roomId}`);
      continue;
    }
    room.step(DT);
  }
}, 1000 / SERVER_TICK_RATE);

// WebSocket heartbeat every 25s (keeps Render proxies alive & drops zombie sockets)
const heartbeatInterval = setInterval(() => {
  wss.clients.forEach((client) => {
    const tracked = client as TrackedSocket;
    if (tracked.isAlive === false) {
      tracked.terminate();
      return;
    }
    tracked.isAlive = false;
    tracked.ping();
  });
}, 25_000);

server.on('listening', () => {
  const addr = server.address();
  const activePort = typeof addr === 'object' && addr ? addr.port : PORT;
  console.log(`Dropzone 25 Authoritative Server running on http://localhost:${activePort}`);
  console.log(`WebSocket endpoint: ws://localhost:${activePort}`);
  if (ALLOWED_ORIGINS.length > 0) {
    console.log(`[Security] Origin allowlist active: ${ALLOWED_ORIGINS.join(', ')}`);
  }
});

function listenWithFallback(port: number, maxRetries = 10) {
  server.once('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE' && maxRetries > 0 && !process.env.PORT) {
      console.warn(`[Server] Port ${port} is already in use, trying port ${port + 1}...`);
      listenWithFallback(port + 1, maxRetries - 1);
      return;
    }
    console.error(`[Server] Failed to start on port ${port}:`, err.message);
    process.exit(1);
  });

  server.listen(port, HOST);
}

listenWithFallback(PORT);

// Graceful shutdown for Render / Docker redeploys
function shutdown(signal: string) {
  console.log(`[Server] Received ${signal}, shutting down cleanly...`);
  clearInterval(simInterval);
  clearInterval(heartbeatInterval);
  wss.clients.forEach((c) => c.close(1001, 'Server restarting'));
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
