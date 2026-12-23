'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { WebSocketServer, WebSocket } = require('ws');

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const WORLD = { width: 960, height: 600 };
const MAX_PLAYERS = 8;
const WIN_KILLS = 10;
const ROUND_SECONDS = 180;
const TICK_MS = 50;
const PLAYER_SPEED = 190;
const SHOT_COOLDOWN_MS = 360;
const SHOT_RANGE = 34;
const SHOT_YAW_TOLERANCE = 0.105;
const SHOT_PITCH_TOLERANCE = 0.13;
const SHOT_DAMAGE = 34;
const MAX_AMMO = 18;
const RELOAD_MS = 1700;

const rooms = new Map();
const COLORS = ['#69e7ff', '#ff75ca', '#a4ff76', '#ffc66d', '#b79bff', '#ff7979', '#79a6ff', '#f5f078'];
const EVENTS = [
  { id: 'overdrive', label: 'OVERDRIVE', detail: 'Скорость движения увеличена!', duration: 10 },
  { id: 'rapid', label: 'RAPID PULSE', detail: 'Энергобластер перезаряжается быстрее!', duration: 10 },
  { id: 'shield', label: 'SHIELD UP', detail: 'Все игроки получают временную защиту!', duration: 10 }
];

function randomCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code;
  do {
    code = Array.from({ length: 5 }, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join('');
  } while (rooms.has(code));
  return code;
}

function spawnPoint() {
  return {
    x: 90 + Math.random() * (WORLD.width - 180),
    y: 85 + Math.random() * (WORLD.height - 170)
  };
}

function makeRoom(code) {
  const room = {
    code,
    players: new Map(),
    phase: 'lobby',
    hostId: null,
    startedAt: 0,
    endsAt: 0,
    currentEvent: null,
    eventEndsAt: 0,
    nextEventAt: 0,
    winner: null,
    shots: [],
    lastBroadcast: 0
  };
  rooms.set(code, room);
  return room;
}

function send(ws, payload) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(payload));
}

function playerSnapshot(p, now) {
  return {
    id: p.id,
    name: p.name,
    x: Math.round(p.x * 10) / 10,
    y: Math.round(p.y * 10) / 10,
    yaw: p.yaw,
    score: p.score,
    kills: p.kills,
    deaths: p.deaths,
    color: p.color,
    hp: p.hp,
    ammo: p.ammo,
    alive: p.alive,
    respawnIn: p.alive ? 0 : Math.max(0, Math.ceil((p.respawnAt - now) / 1000)),
    reloadIn: p.reloadUntil > now ? Math.max(0, Math.ceil((p.reloadUntil - now) / 100)) : 0
  };
}

function roomState(room) {
  const now = Date.now();
  return {
    type: 'state',
    code: room.code,
    phase: room.phase,
    hostId: room.hostId,
    players: [...room.players.values()].map((p) => playerSnapshot(p, now)),
    event: room.currentEvent && room.eventEndsAt > now ? {
      id: room.currentEvent.id,
      label: room.currentEvent.label,
      detail: room.currentEvent.detail,
      seconds: Math.max(0, Math.ceil((room.eventEndsAt - now) / 1000))
    } : null,
    shots: room.shots.filter((shot) => now - shot.at < 220).map((shot) => ({
      id: shot.id,
      shooterId: shot.shooterId,
      fromX: shot.fromX,
      fromY: shot.fromY,
      fromYaw: shot.fromYaw,
      hitId: shot.hitId,
      hitX: shot.hitX,
      hitY: shot.hitY
    })),
    timeLeft: room.phase === 'playing' ? Math.max(0, Math.ceil((room.endsAt - now) / 1000)) : ROUND_SECONDS,
    winner: room.winner,
    winKills: WIN_KILLS,
    maxPlayers: MAX_PLAYERS
  };
}

function broadcast(room) {
  const state = roomState(room);
  for (const player of room.players.values()) send(player.ws, state);
}

function makePlayer(id, name, ws, index) {
  const spawn = spawnPoint();
  return {
    id, name, ws,
    x: spawn.x,
    y: spawn.y,
    yaw: Math.random() * Math.PI * 2,
    score: 0,
    kills: 0,
    deaths: 0,
    color: COLORS[index % COLORS.length],
    hp: 100,
    ammo: MAX_AMMO,
    alive: true,
    respawnAt: 0,
    reloadUntil: 0,
    lastShotAt: 0,
    input: { forward: 0, strafe: 0, sprint: false }
  };
}

function startRound(room) {
  room.phase = 'playing';
  room.winner = null;
  room.startedAt = Date.now();
  room.endsAt = room.startedAt + ROUND_SECONDS * 1000;
  room.currentEvent = null;
  room.eventEndsAt = 0;
  room.nextEventAt = room.startedAt + 18000;
  room.shots = [];

  let index = 0;
  for (const p of room.players.values()) {
    const spawn = spawnPoint();
    p.x = spawn.x;
    p.y = spawn.y;
    p.yaw = Math.random() * Math.PI * 2;
    p.score = 0;
    p.kills = 0;
    p.deaths = 0;
    p.hp = 100;
    p.ammo = MAX_AMMO;
    p.alive = true;
    p.respawnAt = 0;
    p.reloadUntil = 0;
    p.lastShotAt = 0;
    p.input = { forward: 0, strafe: 0, sprint: false };
    p.index = index++;
  }
  broadcast(room);
}

function finishRound(room, winner) {
  room.phase = 'finished';
  room.winner = winner ? {
    id: winner.id,
    name: winner.name,
    score: winner.score,
    kills: winner.kills
  } : null;
  room.currentEvent = null;
  room.eventEndsAt = 0;
  room.shots = [];
  broadcast(room);
}

function removePlayer(ws) {
  const room = ws.room;
  if (!room || !ws.playerId) return;
  const player = room.players.get(ws.playerId);
  if (!player) return;
  room.players.delete(ws.playerId);
  if (room.hostId === player.id) room.hostId = room.players.keys().next().value || null;
  if (room.players.size === 0) {
    rooms.delete(room.code);
  } else {
    broadcast(room);
  }
  ws.room = null;
  ws.playerId = null;
}

function handleJoin(ws, message) {
  if (ws.room) return send(ws, { type: 'error', message: 'Ты уже находишься в комнате.' });
  const name = String(message.name || '').trim().replace(/[<>\u0000-\u001f]/g, '').slice(0, 16);
  if (!name) return send(ws, { type: 'error', message: 'Введи ник от 1 до 16 символов.' });

  const requested = String(message.code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
  let room;
  if (!requested) room = makeRoom(randomCode());
  else room = rooms.get(requested) || makeRoom(requested);

  if (room.phase === 'playing') return send(ws, { type: 'error', message: 'В этой комнате уже идёт раунд. Создай новую или попробуй позже.' });
  if (room.players.size >= MAX_PLAYERS) return send(ws, { type: 'error', message: 'Комната заполнена. Максимум 8 игроков.' });

  const id = crypto.randomUUID();
  const player = makePlayer(id, name, ws, room.players.size);
  room.players.set(id, player);
  if (!room.hostId) room.hostId = id;
  ws.room = room;
  ws.playerId = id;
  send(ws, { type: 'joined', id, code: room.code, isHost: room.hostId === id });
  broadcast(room);
}

function startReload(player, now, duration = RELOAD_MS) {
  if (player.reloadUntil > now || player.ammo >= MAX_AMMO) return;
  player.reloadUntil = now + duration;
}

function firePulse(room, shooter, message, now) {
  if (!shooter.alive || shooter.reloadUntil > now || shooter.ammo <= 0) return;
  if (now - shooter.lastShotAt < SHOT_COOLDOWN_MS) return;

  const yaw = Number(message.yaw);
  const pitch = Number(message.pitch);
  if (!Number.isFinite(yaw) || !Number.isFinite(pitch)) return;
  shooter.yaw = yaw;
  shooter.lastShotAt = now;
  shooter.ammo -= 1;
  if (shooter.ammo === 0) startReload(shooter, now);

  let best = null;
  const originY = 1.58;
  for (const target of room.players.values()) {
    if (target.id === shooter.id || !target.alive) continue;
    const dx = (target.x - shooter.x) * (54 / WORLD.width);
    const dz = (target.y - shooter.y) * (34 / WORLD.height);
    const horizontal = Math.hypot(dx, dz);
    const distance = Math.hypot(horizontal, 1.28 - originY);
    if (distance > SHOT_RANGE || distance < 0.01) continue;

    const targetYaw = Math.atan2(dx, -dz);
    let yawDiff = targetYaw - yaw;
    while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
    while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;

    const targetPitch = Math.atan2(1.28 - originY, horizontal);
    const pitchDiff = Math.abs(targetPitch - pitch);
    if (Math.abs(yawDiff) > SHOT_YAW_TOLERANCE || pitchDiff > SHOT_PITCH_TOLERANCE) continue;
    if (!best || distance < best.distance) best = { target, distance };
  }

  let hitId = null;
  let hitX = shooter.x + Math.sin(yaw) * (SHOT_RANGE / (54 / WORLD.width));
  let hitY = shooter.y - Math.cos(yaw) * (SHOT_RANGE / (34 / WORLD.height));

  if (best) {
    const target = best.target;
    const protectedByEvent = room.currentEvent && room.currentEvent.id === 'shield';
    target.hp = Math.max(0, target.hp - (protectedByEvent ? Math.round(SHOT_DAMAGE * 0.5) : SHOT_DAMAGE));
    hitId = target.id;
    hitX = target.x;
    hitY = target.y;
    if (target.hp <= 0) {
      target.alive = false;
      target.deaths += 1;
      target.respawnAt = now + 2600;
      target.input = { forward: 0, strafe: 0, sprint: false };
      shooter.kills += 1;
      shooter.score = shooter.kills;
      if (shooter.kills >= WIN_KILLS) {
        room.shots.push({
          id: crypto.randomUUID(), shooterId: shooter.id,
          fromX: shooter.x, fromY: shooter.y, fromYaw: yaw,
          hitId, hitX, hitY, at: now
        });
        finishRound(room, shooter);
        return;
      }
    }
  }

  room.shots.push({
    id: crypto.randomUUID(),
    shooterId: shooter.id,
    fromX: shooter.x,
    fromY: shooter.y,
    fromYaw: yaw,
    hitId,
    hitX,
    hitY,
    at: now
  });
  if (room.shots.length > 24) room.shots.splice(0, room.shots.length - 24);
}

function handleMessage(ws, raw) {
  let message;
  try { message = JSON.parse(raw.toString()); }
  catch { return send(ws, { type: 'error', message: 'Не удалось прочитать сообщение.' }); }
  if (!message || typeof message.type !== 'string') return;

  if (message.type === 'join') return handleJoin(ws, message);
  const room = ws.room;
  if (!room) return;
  const player = room.players.get(ws.playerId);
  if (!player) return;

  const now = Date.now();
  if (message.type === 'input' && room.phase === 'playing') {
    player.input.forward = Number.isFinite(Number(message.forward)) ? Math.max(-1, Math.min(1, Number(message.forward))) : 0;
    player.input.strafe = Number.isFinite(Number(message.strafe)) ? Math.max(-1, Math.min(1, Number(message.strafe))) : 0;
    player.input.sprint = Boolean(message.sprint);
    const yaw = Number(message.yaw);
    if (Number.isFinite(yaw)) player.yaw = yaw;
  } else if (message.type === 'shoot' && room.phase === 'playing') {
    firePulse(room, player, message, now);
  } else if (message.type === 'reload' && room.phase === 'playing') {
    startReload(player, now, RELOAD_MS);
  } else if (message.type === 'start') {
    if (room.hostId !== player.id) return send(ws, { type: 'error', message: 'Начать раунд может только создатель комнаты.' });
    if (room.phase === 'playing') return;
    startRound(room);
  } else if (message.type === 'rematch') {
    if (room.hostId !== player.id) return send(ws, { type: 'error', message: 'Повторный раунд может запустить только создатель комнаты.' });
    if (room.phase === 'finished') startRound(room);
  }
}

function tickRoom(room, dt, now) {
  if (room.phase !== 'playing') return;

  if (now >= room.endsAt) {
    let top = null;
    for (const p of room.players.values()) if (!top || p.kills > top.kills) top = p;
    finishRound(room, top);
    return;
  }

  if (room.currentEvent && now >= room.eventEndsAt) room.currentEvent = null;
  if (now >= room.nextEventAt && !room.currentEvent) {
    room.currentEvent = EVENTS[Math.floor(Math.random() * EVENTS.length)];
    room.eventEndsAt = now + room.currentEvent.duration * 1000;
    room.nextEventAt = now + 22000;
  }

  const speedBoost = room.currentEvent && room.currentEvent.id === 'overdrive' ? 1.35 : 1;
  const reloadDuration = room.currentEvent && room.currentEvent.id === 'rapid' ? 1000 : RELOAD_MS;

  for (const p of room.players.values()) {
    if (!p.alive) {
      if (now >= p.respawnAt) {
        const spawn = spawnPoint();
        p.x = spawn.x;
        p.y = spawn.y;
        p.yaw = Math.random() * Math.PI * 2;
        p.hp = 100;
        p.ammo = MAX_AMMO;
        p.alive = true;
        p.reloadUntil = 0;
        p.input = { forward: 0, strafe: 0, sprint: false };
      }
      continue;
    }

    if (p.reloadUntil > 0 && now >= p.reloadUntil) {
      p.ammo = MAX_AMMO;
      p.reloadUntil = 0;
    }

    let forward = p.input.forward;
    let strafe = p.input.strafe;
    const mag = Math.hypot(forward, strafe);
    if (mag > 1) { forward /= mag; strafe /= mag; }
    const speed = PLAYER_SPEED * speedBoost * (p.input.sprint ? 1.45 : 1);
    const dx = (Math.sin(p.yaw) * forward + Math.cos(p.yaw) * strafe) * speed * dt;
    const dy = (-Math.cos(p.yaw) * forward + Math.sin(p.yaw) * strafe) * speed * dt;
    p.x = Math.max(20, Math.min(WORLD.width - 20, p.x + dx));
    p.y = Math.max(20, Math.min(WORLD.height - 20, p.y + dy));

    if (p.ammo === 0 && p.reloadUntil === 0) startReload(p, now, reloadDuration);
  }
}

const server = http.createServer((req, res) => {
  let urlPath;
  try { urlPath = new URL(req.url, 'http://' + (req.headers.host || 'localhost')).pathname; }
  catch { res.writeHead(400); return res.end('Bad request'); }

  const relative = urlPath === '/' ? 'index.html' : decodeURIComponent(urlPath).replace(/^\/+/, '');
  const filePath = path.resolve(PUBLIC_DIR, relative);
  if (!filePath.startsWith(PUBLIC_DIR + path.sep) && filePath !== path.join(PUBLIC_DIR, 'index.html')) {
    res.writeHead(403); return res.end('Forbidden');
  }

  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    const ext = path.extname(filePath).toLowerCase();
    const types = {
      '.html': 'text/html; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.js': 'text/javascript; charset=utf-8',
      '.svg': 'image/svg+xml'
    };
    res.writeHead(200, {
      'Content-Type': types[ext] || 'application/octet-stream',
      'Cache-Control': 'no-store'
    });
    res.end(data);
  });
});

const wss = new WebSocketServer({ server, maxPayload: 4096 });
wss.on('connection', (ws) => {
  ws.room = null;
  ws.playerId = null;
  ws.on('message', (raw) => handleMessage(ws, raw));
  ws.on('close', () => removePlayer(ws));
  ws.on('error', () => removePlayer(ws));
});

let previous = Date.now();
setInterval(() => {
  const now = Date.now();
  const dt = Math.min(0.1, (now - previous) / 1000);
  previous = now;
  for (const room of rooms.values()) {
    tickRoom(room, dt, now);
    if (now - room.lastBroadcast >= 50) {
      room.lastBroadcast = now;
      broadcast(room);
    }
  }
}, TICK_MS);

server.listen(PORT, HOST, () => {
  console.log('228 Online FPS server listening on port ' + PORT);
});
