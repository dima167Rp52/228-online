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
const WIN_SCORE = 15;
const ROUND_SECONDS = 150;
const TICK_MS = 50;

const rooms = new Map();
const COLORS = ['#69e7ff', '#ff75ca', '#a4ff76', '#ffc66d', '#b79bff', '#ff7979', '#79a6ff', '#f5f078'];
const EVENTS = [
  { id: 'speed', label: 'ТУРБО-РЕЖИМ', detail: 'Все двигаются быстрее!', duration: 9 },
  { id: 'double', label: 'ЗОЛОТОЙ ДОЖДЬ', detail: 'Кристаллы дают по 2 очка!', duration: 9 },
  { id: 'bonus', label: 'КРИСТАЛЬНЫЙ ВЗРЫВ', detail: 'На арене появилось больше кристаллов!', duration: 9 }
];

function randomCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code;
  do {
    code = Array.from({ length: 5 }, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join('');
  } while (rooms.has(code));
  return code;
}

function makeOrb() {
  return {
    id: crypto.randomUUID(),
    x: 35 + Math.random() * (WORLD.width - 70),
    y: 35 + Math.random() * (WORLD.height - 70),
    r: 8 + Math.random() * 3,
    phase: Math.random() * Math.PI * 2
  };
}

function makeRoom(code) {
  const room = {
    code,
    players: new Map(),
    orbs: Array.from({ length: 20 }, makeOrb),
    phase: 'lobby',
    hostId: null,
    startedAt: 0,
    endsAt: 0,
    currentEvent: null,
    eventEndsAt: 0,
    nextEventAt: 0,
    winner: null,
    lastBroadcast: 0
  };
  rooms.set(code, room);
  return room;
}

function send(ws, payload) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(payload));
}

function roomState(room) {
  const now = Date.now();
  const players = [...room.players.values()].map((p) => ({
    id: p.id,
    name: p.name,
    x: Math.round(p.x * 10) / 10,
    y: Math.round(p.y * 10) / 10,
    score: p.score,
    color: p.color,
    dashReady: p.dashCooldown <= 0
  }));
  return {
    type: 'state',
    code: room.code,
    phase: room.phase,
    hostId: room.hostId,
    you: null,
    players,
    orbs: room.orbs.map(({ id, x, y, r, phase }) => ({ id, x, y, r, phase })),
    world: WORLD,
    event: room.currentEvent && room.eventEndsAt > now ? {
      id: room.currentEvent.id,
      label: room.currentEvent.label,
      detail: room.currentEvent.detail,
      seconds: Math.max(0, Math.ceil((room.eventEndsAt - now) / 1000))
    } : null,
    timeLeft: room.phase === 'playing' ? Math.max(0, Math.ceil((room.endsAt - now) / 1000)) : ROUND_SECONDS,
    winner: room.winner,
    winScore: WIN_SCORE,
    maxPlayers: MAX_PLAYERS
  };
}

function broadcast(room) {
  const state = roomState(room);
  for (const player of room.players.values()) send(player.ws, state);
}

function startRound(room) {
  room.phase = 'playing';
  room.winner = null;
  room.startedAt = Date.now();
  room.endsAt = room.startedAt + ROUND_SECONDS * 1000;
  room.currentEvent = null;
  room.eventEndsAt = 0;
  room.nextEventAt = room.startedAt + 14000;
  room.orbs = Array.from({ length: 22 }, makeOrb);
  let index = 0;
  for (const p of room.players.values()) {
    p.x = 120 + Math.random() * (WORLD.width - 240);
    p.y = 100 + Math.random() * (WORLD.height - 200);
    p.score = 0;
    p.input = { x: 0, y: 0, dash: false };
    p.dashCooldown = 0;
    p.dashTimer = 0;
    p.index = index++;
  }
  broadcast(room);
}

function finishRound(room, winner) {
  room.phase = 'finished';
  room.winner = winner ? { id: winner.id, name: winner.name, score: winner.score } : null;
  room.currentEvent = null;
  room.eventEndsAt = 0;
  broadcast(room);
}

function removePlayer(ws) {
  const room = ws.room;
  if (!room || !ws.playerId) return;
  const player = room.players.get(ws.playerId);
  if (!player) return;
  room.players.delete(ws.playerId);
  if (room.hostId === player.id) {
    room.hostId = room.players.keys().next().value || null;
  }
  if (room.players.size === 0) {
    rooms.delete(room.code);
  } else {
    if (room.phase === 'playing' && room.players.size === 1) {
      // Keep the round running; a remaining player can finish or wait for the timer.
    }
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
  if (!requested) {
    room = makeRoom(randomCode());
  } else {
    room = rooms.get(requested) || makeRoom(requested);
  }
  if (room.phase === 'playing') return send(ws, { type: 'error', message: 'В этой комнате уже идёт раунд. Создай новую или попробуй позже.' });
  if (room.players.size >= MAX_PLAYERS) return send(ws, { type: 'error', message: 'Комната заполнена. Максимум 8 игроков.' });

  const id = crypto.randomUUID();
  const player = {
    id,
    name,
    ws,
    x: 120 + Math.random() * (WORLD.width - 240),
    y: 100 + Math.random() * (WORLD.height - 200),
    score: 0,
    color: COLORS[room.players.size % COLORS.length],
    input: { x: 0, y: 0, dash: false },
    dashCooldown: 0,
    dashTimer: 0
  };
  room.players.set(id, player);
  if (!room.hostId) room.hostId = id;
  ws.room = room;
  ws.playerId = id;
  send(ws, { type: 'joined', id, code: room.code, isHost: room.hostId === id });
  broadcast(room);
}

function handleMessage(ws, raw) {
  let message;
  try {
    message = JSON.parse(raw.toString());
  } catch {
    return send(ws, { type: 'error', message: 'Не удалось прочитать сообщение.' });
  }
  if (!message || typeof message.type !== 'string') return;

  if (message.type === 'join') return handleJoin(ws, message);
  const room = ws.room;
  if (!room) return;
  const player = room.players.get(ws.playerId);
  if (!player) return;

  if (message.type === 'input' && room.phase === 'playing') {
    const x = Number(message.x);
    const y = Number(message.y);
    player.input.x = Number.isFinite(x) ? Math.max(-1, Math.min(1, x)) : 0;
    player.input.y = Number.isFinite(y) ? Math.max(-1, Math.min(1, y)) : 0;
    player.input.dash = Boolean(message.dash);
  } else if (message.type === 'start') {
    if (room.hostId !== player.id) return send(ws, { type: 'error', message: 'Начать раунд может только создатель комнаты.' });
    if (room.phase === 'playing') return;
    startRound(room);
  } else if (message.type === 'rematch') {
    if (room.hostId !== player.id) return send(ws, { type: 'error', message: 'Повторный раунд может запустить только создатель комнаты.' });
    if (room.phase === 'finished') startRound(room);
  }
}

function tickRoom(room, dt) {
  if (room.phase !== 'playing') return;
  const now = Date.now();
  if (now >= room.endsAt) {
    let top = null;
    for (const p of room.players.values()) if (!top || p.score > top.score) top = p;
    finishRound(room, top);
    return;
  }

  if (room.currentEvent && now >= room.eventEndsAt) room.currentEvent = null;
  if (now >= room.nextEventAt && !room.currentEvent) {
    room.currentEvent = EVENTS[Math.floor(Math.random() * EVENTS.length)];
    room.eventEndsAt = now + room.currentEvent.duration * 1000;
    room.nextEventAt = now + 19000;
    if (room.currentEvent.id === 'bonus') {
      for (let i = 0; i < 9; i++) room.orbs.push(makeOrb());
    }
  }

  const speedMultiplier = room.currentEvent && room.currentEvent.id === 'speed' ? 1.55 : 1;
  for (const p of room.players.values()) {
    p.dashCooldown = Math.max(0, p.dashCooldown - dt);
    p.dashTimer = Math.max(0, p.dashTimer - dt);
    if (p.input.dash && p.dashCooldown <= 0) {
      p.dashTimer = 0.2;
      p.dashCooldown = 1.25;
    }
    p.input.dash = false;

    let dx = p.input.x;
    let dy = p.input.y;
    const magnitude = Math.hypot(dx, dy);
    if (magnitude > 1) { dx /= magnitude; dy /= magnitude; }
    const dashMultiplier = p.dashTimer > 0 ? 2.5 : 1;
    const speed = 225 * speedMultiplier * dashMultiplier;
    p.x = Math.max(18, Math.min(WORLD.width - 18, p.x + dx * speed * dt));
    p.y = Math.max(18, Math.min(WORLD.height - 18, p.y + dy * speed * dt));

    for (let i = room.orbs.length - 1; i >= 0; i--) {
      const orb = room.orbs[i];
      if (Math.hypot(p.x - orb.x, p.y - orb.y) < 22 + orb.r) {
        p.score += room.currentEvent && room.currentEvent.id === 'double' ? 2 : 1;
        room.orbs.splice(i, 1);
        room.orbs.push(makeOrb());
        if (p.score >= WIN_SCORE) {
          finishRound(room, p);
          return;
        }
      }
    }
  }
}

const server = http.createServer((req, res) => {
  const urlPath = new URL(req.url, `http://${req.headers.host || 'localhost'}`).pathname;
  const relative = urlPath === '/' ? 'index.html' : decodeURIComponent(urlPath).replace(/^\/+/, '');
  const filePath = path.resolve(PUBLIC_DIR, relative);
  if (!filePath.startsWith(PUBLIC_DIR + path.sep) && filePath !== path.join(PUBLIC_DIR, 'index.html')) {
    res.writeHead(403); return res.end('Forbidden');
  }
  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    const ext = path.extname(filePath).toLowerCase();
    const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml' };
    res.writeHead(200, { 'Content-Type': types[ext] || 'application/octet-stream', 'Cache-Control': 'no-store' });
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
    tickRoom(room, dt);
    if (now - room.lastBroadcast >= 50) {
      room.lastBroadcast = now;
      broadcast(room);
    }
  }
}, TICK_MS);

server.listen(PORT, HOST, () => {
  console.log(`228 Online is running on http://${HOST}:${PORT}`);
});
