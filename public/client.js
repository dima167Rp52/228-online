'use strict';

const $ = (id) => document.getElementById(id);
const homeScreen = $('homeScreen');
const lobbyScreen = $('lobbyScreen');
const gameScreen = $('gameScreen');
const resultModal = $('resultModal');
const joinButton = $('joinButton');
const homeError = $('homeError');
const arena = $('arena');

let socket = null, myId = null, myRoom = '', isHost = false, latestState = null;
let toastTimer = null, dashPulse = false, touchVector = { x: 0, y: 0 }, joystickPointer = null;
const keys = new Set();
const WORLD_W = 54, WORLD_D = 34;
const SX = WORLD_W / 960, SZ = WORLD_D / 600;
const playerModels = new Map(), crystalModels = new Map();
let THREE = null, renderer = null, scene = null, camera = null, clock = null, graphicsReady = false, renderWidth = 0, renderHeight = 0;

function show(screen) {
  homeScreen.classList.toggle('hidden', screen !== 'home');
  lobbyScreen.classList.toggle('hidden', screen !== 'lobby');
  gameScreen.classList.toggle('hidden', screen !== 'game');
}
function setConnected(value) {
  $('connectionLabel').textContent = value ? 'В СЕТИ' : 'НЕ В СЕТИ';
  document.querySelector('.online-pill').classList.toggle('connected', value);
}
function showToast(message) {
  const toast = $('toast');
  toast.textContent = message;
  toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.add('hidden'), 2600);
}
function send(data) {
  if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(data));
}
function connectAndJoin() {
  const name = $('nickname').value.trim();
  const code = $('roomCode').value.trim().toUpperCase();
  homeError.textContent = '';
  if (!name) {
    homeError.textContent = 'Сначала введи свой ник.';
    $('nickname').focus();
    return;
  }
  joinButton.disabled = true;
  joinButton.querySelector('.button-label').textContent = 'ПОДКЛЮЧЕНИЕ...';
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  socket = new WebSocket(protocol + '//' + location.host);
  let joined = false;

  socket.addEventListener('open', () => {
    setConnected(true);
    send({ type: 'join', name, code });
  });
  socket.addEventListener('message', (event) => {
    let data;
    try { data = JSON.parse(event.data); } catch { return; }
    if (data.type === 'joined') {
      joined = true;
      myId = data.id;
      myRoom = data.code;
      isHost = data.isHost;
      $('roomCodeDisplay').textContent = myRoom;
      $('gameRoomCode').textContent = myRoom;
      show('lobby');
      updateStartButton();
    } else if (data.type === 'state') {
      latestState = data;
      isHost = data.hostId === myId;
      renderState(data);
    } else if (data.type === 'error') {
      homeError.textContent = data.message;
      showToast(data.message);
      if (!joined) disconnect(false);
    }
  });
  socket.addEventListener('close', () => {
    setConnected(false);
    joinButton.disabled = false;
    joinButton.querySelector('.button-label').textContent = 'ИГРАТЬ';
    if (myId) {
      myId = null;
      latestState = null;
      show('home');
      resultModal.classList.add('hidden');
      showToast('Соединение потеряно. Подключись ещё раз.');
    }
  });
  socket.addEventListener('error', () => {
    homeError.textContent = 'Не удалось подключиться к серверу.';
    setConnected(false);
  });
}
function disconnect(returnHome = true) {
  if (socket) {
    const old = socket;
    socket = null;
    old.close();
  }
  setConnected(false);
  myId = null;
  latestState = null;
  if (returnHome) {
    show('home');
    resultModal.classList.add('hidden');
  }
  joinButton.disabled = false;
  joinButton.querySelector('.button-label').textContent = 'ИГРАТЬ';
}
function updateStartButton() {
  $('startButton').classList.toggle('hidden', !isHost);
  $('lobbyHint').textContent = isHost
    ? 'Ты создатель комнаты. Запускай раунд, когда друзья подключатся.'
    : 'Ждём создателя комнаты. Отправь ему код, чтобы он начал игру.';
}
function renderLobby(data) {
  $('playerCount').textContent = data.players.length + ' / ' + data.maxPlayers;
  const list = $('playersList');
  list.replaceChildren();
  for (const p of data.players) {
    const row = document.createElement('div');
    row.className = 'player-row';
    const dot = document.createElement('span');
    dot.className = 'player-dot';
    dot.style.color = p.color;
    dot.style.background = p.color;
    const name = document.createElement('span');
    name.className = 'player-name';
    name.textContent = p.name + (p.id === myId ? ' (ты)' : '');
    row.append(dot, name);
    if (p.id === data.hostId) {
      const tag = document.createElement('span');
      tag.className = 'host-tag';
      tag.textContent = 'СОЗДАТЕЛЬ';
      row.append(tag);
    }
    list.append(row);
  }
  if (data.players.length < data.maxPlayers) {
    const waiting = document.createElement('div');
    waiting.className = 'waiting-row';
    waiting.textContent = 'Можно пригласить ещё ' + (data.maxPlayers - data.players.length) + ' игроков';
    list.append(waiting);
  }
  updateStartButton();
}
function renderScores(data) {
  const list = $('scoreList');
  list.replaceChildren();
  [...data.players].sort((a, b) => b.score - a.score).forEach((p, index) => {
    const row = document.createElement('div');
    row.className = 'score-row';
    const rank = document.createElement('span');
    rank.className = 'rank-number';
    rank.textContent = String(index + 1).padStart(2, '0');
    const name = document.createElement('span');
    name.className = 'score-player';
    name.textContent = p.name + (p.id === myId ? ' •' : '');
    name.style.color = p.color;
    const score = document.createElement('b');
    score.className = 'score-number';
    score.textContent = p.score;
    row.append(rank, name, score);
    list.append(row);
  });
}
function formatTime(seconds) {
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}
function renderEvent(event) {
  const banner = $('eventBanner');
  if (!event) {
    banner.classList.add('hidden');
    return;
  }
  banner.classList.remove('hidden');
  $('eventTitle').textContent = event.label;
  $('eventDetail').textContent = event.detail;
  $('eventTimer').textContent = event.seconds + 'с';
}
function showResult(data) {
  const winner = data.winner;
  $('resultTitle').textContent = winner && winner.id === myId
    ? 'ТЫ ПОБЕДИЛ!'
    : winner ? winner.name.toUpperCase() + ' ВЫИГРАЛ!' : 'НИЧЬЯ!';
  $('resultText').textContent = winner
    ? 'Результат: ' + winner.score + ' очков. Отличный раунд!'
    : 'Время вышло. Попробуйте ещё раз.';
  $('rematchButton').classList.toggle('hidden', !isHost);
  resultModal.classList.remove('hidden');
}
function renderState(data) {
  if (data.phase === 'lobby') {
    show('lobby');
    renderLobby(data);
    resultModal.classList.add('hidden');
  } else if (data.phase === 'playing') {
    show('game');
    $('gameRoomCode').textContent = data.code;
    $('timer').textContent = formatTime(data.timeLeft);
    renderScores(data);
    renderEvent(data.event);
    resultModal.classList.add('hidden');
  } else if (data.phase === 'finished') {
    show('game');
    $('timer').textContent = '0:00';
    renderScores(data);
    renderEvent(null);
    showResult(data);
  }
}

/* =========================== THREE-DIMENSIONAL WORLD =========================== */
async function init3D() {
  THREE = await import('https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js');
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x070b19);
  scene.fog = new THREE.FogExp2(0x070b19, 0.0105);

  camera = new THREE.PerspectiveCamera(45, 16 / 10, 0.1, 180);
  camera.position.set(0, 37, 43);
  camera.lookAt(0, 0, 0);

  renderer = new THREE.WebGLRenderer({ canvas: arena, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, window.innerWidth <= 760 ? 1.25 : 1.7));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  clock = new THREE.Clock();

  buildArena();
  resize3D();
  window.addEventListener('resize', resize3D);
  $('graphicsStatus').classList.add('hidden');
  graphicsReady = true;
  requestAnimationFrame(render3D);
}
function mat(color, options = {}) {
  return new THREE.MeshStandardMaterial({
    color,
    roughness: options.roughness ?? 0.5,
    metalness: options.metalness ?? 0.25,
    emissive: options.emissive ?? 0x000000,
    emissiveIntensity: options.emissiveIntensity ?? 0,
    transparent: options.transparent ?? false,
    opacity: options.opacity ?? 1
  });
}
function box(parent, size, color, pos, options = {}) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(size[0], size[1], size[2]), mat(color, options));
  mesh.position.set(pos[0], pos[1], pos[2]);
  mesh.castShadow = options.castShadow !== false;
  mesh.receiveShadow = options.receiveShadow !== false;
  parent.add(mesh);
  return mesh;
}
function buildArena() {
  scene.add(new THREE.HemisphereLight(0x9cbcff, 0x11172b, 2.0));

  const key = new THREE.DirectionalLight(0xd8edff, 3.2);
  key.position.set(-13, 29, 17);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.camera.left = -34;
  key.shadow.camera.right = 34;
  key.shadow.camera.top = 25;
  key.shadow.camera.bottom = -25;
  key.shadow.bias = -0.00025;
  scene.add(key);

  const violet = new THREE.PointLight(0x6d55ff, 32, 48, 2);
  violet.position.set(0, 9, -4);
  scene.add(violet);
  const cyan = new THREE.PointLight(0x23cfff, 20, 34, 2);
  cyan.position.set(-20, 7, 10);
  scene.add(cyan);

  const floor = new THREE.Mesh(new THREE.PlaneGeometry(WORLD_W, WORLD_D), mat(0x111a31, { roughness: 0.72, metalness: 0.28 }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.08;
  floor.receiveShadow = true;
  scene.add(floor);

  const foundation = new THREE.Mesh(new THREE.BoxGeometry(WORLD_W + 1.3, 0.6, WORLD_D + 1.3), mat(0x080d1b, { roughness: 0.48, metalness: 0.55 }));
  foundation.position.y = -0.46;
  foundation.receiveShadow = true;
  scene.add(foundation);

  const grid = new THREE.GridHelper(WORLD_W, 36, 0x2a77a0, 0x20304d);
  grid.position.y = 0.012;
  grid.scale.z = WORLD_D / WORLD_W;
  const gm = Array.isArray(grid.material) ? grid.material : [grid.material];
  gm.forEach((m) => { m.transparent = true; m.opacity = 0.36; });
  scene.add(grid);

  const laneMat = mat(0x2a4a72, { emissive: 0x103050, emissiveIntensity: 0.32, metalness: 0.4 });
  for (let x = -20; x <= 20; x += 10) {
    const lane = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.018, WORLD_D - 2), laneMat);
    lane.position.set(x, 0.025, 0);
    scene.add(lane);
  }
  for (let z = -10; z <= 10; z += 10) {
    const lane = new THREE.Mesh(new THREE.BoxGeometry(WORLD_W - 2, 0.018, 0.035), laneMat);
    lane.position.set(0, 0.026, z);
    scene.add(lane);
  }

  const rail = mat(0x1a2d4d, { metalness: 0.75, roughness: 0.28 });
  const glow = mat(0x31cfff, { emissive: 0x17aaff, emissiveIntensity: 1.5, metalness: 0.35, roughness: 0.25 });
  for (const x of [-WORLD_W / 2, WORLD_W / 2]) {
    const wall = new THREE.Mesh(new THREE.BoxGeometry(0.48, 1.05, WORLD_D + 1), rail);
    wall.position.set(x, 0.38, 0);
    wall.castShadow = true;
    scene.add(wall);
    const strip = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.07, WORLD_D + 0.7), glow);
    strip.position.set(x < 0 ? x + 0.25 : x - 0.25, 0.78, 0);
    scene.add(strip);
  }
  for (const z of [-WORLD_D / 2, WORLD_D / 2]) {
    const wall = new THREE.Mesh(new THREE.BoxGeometry(WORLD_W + 1, 1.05, 0.48), rail);
    wall.position.set(0, 0.38, z);
    wall.castShadow = true;
    scene.add(wall);
    const strip = new THREE.Mesh(new THREE.BoxGeometry(WORLD_W + 0.7, 0.07, 0.07), glow);
    strip.position.set(0, 0.78, z < 0 ? z + 0.25 : z - 0.25);
    scene.add(strip);
  }

  const emblem1 = new THREE.Mesh(new THREE.TorusGeometry(5.4, 0.055, 8, 96), mat(0x4d6ed1, { emissive: 0x2438a8, emissiveIntensity: 0.65, metalness: 0.65 }));
  emblem1.rotation.x = Math.PI / 2;
  emblem1.position.y = 0.035;
  scene.add(emblem1);
  const emblem2 = new THREE.Mesh(new THREE.TorusGeometry(4.3, 0.025, 6, 96), mat(0x2a9bbd, { emissive: 0x087c9f, emissiveIntensity: 0.8 }));
  emblem2.rotation.x = Math.PI / 2;
  emblem2.position.y = 0.04;
  scene.add(emblem2);

  const corners = [[-23.8, -13.7], [23.8, -13.7], [-23.8, 13.7], [23.8, 13.7]];
  corners.forEach((point, i) => {
    const tower = new THREE.Group();
    tower.position.set(point[0], 0, point[1]);
    const base = new THREE.Mesh(new THREE.CylinderGeometry(1.15, 1.4, 0.45, 8), mat(0x172644, { metalness: 0.8, roughness: 0.32 }));
    base.position.y = 0.2;
    base.castShadow = true;
    tower.add(base);
    const crystal = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.72, 0),
      mat(i % 2 ? 0x6e6bff : 0x32cfff, { emissive: i % 2 ? 0x4030ff : 0x00aaff, emissiveIntensity: 1.2, metalness: 0.5, roughness: 0.22 })
    );
    crystal.scale.set(0.58, 1.8, 0.58);
    crystal.position.y = 1.45;
    crystal.castShadow = true;
    tower.add(crystal);
    const halo = new THREE.Mesh(new THREE.TorusGeometry(0.92, 0.055, 8, 32), glow);
    halo.rotation.x = Math.PI / 2;
    halo.position.y = 0.48;
    tower.add(halo);
    scene.add(tower);
  });

  const skylineMat = mat(0x101b36, { metalness: 0.65, roughness: 0.42 });
  for (let i = 0; i < 18; i++) {
    const side = i % 4;
    const offset = -22 + (i % 5) * 11;
    const h = 2.5 + (i % 4) * 1.25;
    const building = new THREE.Mesh(new THREE.BoxGeometry(1.6, h, 1.5), skylineMat);
    if (side === 0) building.position.set(offset, h / 2 - 0.1, -20.5);
    if (side === 1) building.position.set(offset, h / 2 - 0.1, 20.5);
    if (side === 2) building.position.set(-30.5, h / 2 - 0.1, offset * 0.7);
    if (side === 3) building.position.set(30.5, h / 2 - 0.1, offset * 0.7);
    building.castShadow = true;
    scene.add(building);
  }

  const starPositions = [];
  for (let i = 0; i < 240; i++) {
    starPositions.push((Math.random() - 0.5) * 150, 12 + Math.random() * 48, (Math.random() - 0.5) * 120);
  }
  const starGeometry = new THREE.BufferGeometry();
  starGeometry.setAttribute('position', new THREE.Float32BufferAttribute(starPositions, 3));
  scene.add(new THREE.Points(starGeometry, new THREE.PointsMaterial({ color: 0x93baff, size: 0.11, transparent: true, opacity: 0.7 })));
}

function roundedRectPath(c, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  c.beginPath();
  c.moveTo(x + radius, y);
  c.lineTo(x + w - radius, y);
  c.quadraticCurveTo(x + w, y, x + w, y + radius);
  c.lineTo(x + w, y + h - radius);
  c.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  c.lineTo(x + radius, y + h);
  c.quadraticCurveTo(x, y + h, x, y + h - radius);
  c.lineTo(x, y + radius);
  c.quadraticCurveTo(x, y, x + radius, y);
  c.closePath();
}

function nameSprite(name, color) {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const c = canvas.getContext('2d');
  c.fillStyle = 'rgba(7,12,28,.84)';
  roundedRectPath(c, 12, 14, 488, 100, 28);
  c.fill();
  c.strokeStyle = color;
  c.lineWidth = 5;
  roundedRectPath(c, 12, 14, 488, 100, 28);
  c.stroke();
  c.font = '800 54px Arial';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillStyle = '#ffffff';
  c.fillText(name.slice(0, 17), 256, 66);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false }));
  sprite.scale.set(2.45, 0.62, 1);
  sprite.position.set(0, 2.95, 0);
  sprite.userData.texture = texture;
  return sprite;
}

function createPlayer(p) {
  const group = new THREE.Group();
  const body = new THREE.Group();
  group.add(body);

  const color = new THREE.Color(p.color || '#69e7ff');
  const armor = mat(color, { metalness: 0.62, roughness: 0.3 });
  const dark = mat(0x17233d, { metalness: 0.68, roughness: 0.35 });
  const silver = mat(0xc7e9ff, { metalness: 0.7, roughness: 0.24 });
  const visorMat = mat(0x061321, { metalness: 0.8, roughness: 0.16, emissive: color, emissiveIntensity: 0.24 });
  const light = mat(color, { metalness: 0.3, roughness: 0.25, emissive: color, emissiveIntensity: 1.25 });

  const leftLeg = new THREE.Group();
  leftLeg.position.set(-0.21, 0.94, 0);
  body.add(leftLeg);
  box(leftLeg, [0.23, 0.61, 0.27], dark, [0, -0.29, 0]);
  box(leftLeg, [0.29, 0.17, 0.43], armor, [0, -0.59, 0.08]);

  const rightLeg = new THREE.Group();
  rightLeg.position.set(0.21, 0.94, 0);
  body.add(rightLeg);
  box(rightLeg, [0.23, 0.61, 0.27], dark, [0, -0.29, 0]);
  box(rightLeg, [0.29, 0.17, 0.43], armor, [0, -0.59, 0.08]);

  box(body, [0.58, 0.34, 0.37], dark, [0, 1.02, 0]);
  box(body, [0.78, 0.72, 0.43], armor, [0, 1.48, 0]);
  box(body, [0.43, 0.39, 0.055], silver, [0, 1.48, 0.242]);
  box(body, [0.28, 0.055, 0.07], light, [0, 1.61, 0.28]);
  box(body, [0.15, 0.12, 0.07], dark, [-0.14, 1.34, 0.285]);
  box(body, [0.15, 0.12, 0.07], dark, [0.14, 1.34, 0.285]);

  box(body, [0.48, 0.52, 0.22], dark, [0, 1.49, -0.28]);
  box(body, [0.22, 0.3, 0.08], light, [0, 1.51, -0.405]);

  const leftArm = new THREE.Group();
  leftArm.position.set(-0.48, 1.72, 0);
  body.add(leftArm);
  const ls = new THREE.Mesh(new THREE.DodecahedronGeometry(0.22, 0), armor);
  ls.scale.set(1.05, 0.9, 1);
  leftArm.add(ls);
  box(leftArm, [0.2, 0.52, 0.22], dark, [0, -0.31, 0]);
  box(leftArm, [0.22, 0.16, 0.24], armor, [0, -0.58, 0.015]);

  const rightArm = new THREE.Group();
  rightArm.position.set(0.48, 1.72, 0);
  body.add(rightArm);
  const rs = new THREE.Mesh(new THREE.DodecahedronGeometry(0.22, 0), armor);
  rs.scale.set(1.05, 0.9, 1);
  rightArm.add(rs);
  box(rightArm, [0.2, 0.52, 0.22], dark, [0, -0.31, 0]);
  box(rightArm, [0.22, 0.16, 0.24], armor, [0, -0.58, 0.015]);

  const helmet = new THREE.Mesh(new THREE.DodecahedronGeometry(0.34, 0), silver);
  helmet.position.set(0, 2.13, 0.01);
  helmet.scale.set(0.94, 1.08, 0.96);
  helmet.castShadow = true;
  body.add(helmet);

  const visor = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.14, 0.07), visorMat);
  visor.position.set(0, 2.15, 0.3);
  body.add(visor);
  const visorGlow = new THREE.Mesh(new THREE.BoxGeometry(0.29, 0.025, 0.018), light);
  visorGlow.position.set(0, 2.15, 0.344);
  body.add(visorGlow);

  const marker = new THREE.Mesh(
    new THREE.TorusGeometry(0.66, 0.025, 8, 36),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.72 })
  );
  marker.rotation.x = Math.PI / 2;
  marker.position.y = 0.04;
  group.add(marker);
  group.add(nameSprite(p.name, p.color || '#69e7ff'));

  group.position.set((p.x - 480) * SX, 0, (p.y - 300) * SZ);
  group.userData = {
    id: p.id, body, leftLeg, rightLeg, leftArm, rightArm, marker,
    targetX: group.position.x, targetZ: group.position.z, moving: false
  };
  scene.add(group);
  playerModels.set(p.id, group);
  return group;
}

function createCrystal(item) {
  const group = new THREE.Group();
  const baseMat = mat(0x1a2c4a, { metalness: 0.8, roughness: 0.28 });
  const crystalMat = mat(0x55eaff, { metalness: 0.38, roughness: 0.18, emissive: 0x00a9cf, emissiveIntensity: 1.6 });
  const brightMat = mat(0xd7fbff, { metalness: 0.45, roughness: 0.16, emissive: 0x59dfff, emissiveIntensity: 1.0 });

  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.42, 0.13, 6), baseMat);
  base.position.y = 0.08;
  base.castShadow = true;
  group.add(base);

  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.025, 6, 28), brightMat);
  ring.rotation.x = Math.PI / 2;
  ring.position.y = 0.16;
  group.add(ring);

  const crystal = new THREE.Mesh(new THREE.OctahedronGeometry(0.34, 0), crystalMat);
  crystal.scale.set(0.78, 1.75, 0.78);
  crystal.position.y = 0.93;
  crystal.rotation.z = 0.12;
  crystal.castShadow = true;
  group.add(crystal);

  const shard = new THREE.Mesh(new THREE.OctahedronGeometry(0.13, 0), brightMat);
  shard.scale.set(0.65, 1.2, 0.65);
  shard.position.set(0.31, 0.72, 0.02);
  shard.rotation.z = -0.25;
  group.add(shard);

  group.position.set((item.x - 480) * SX, 0, (item.y - 300) * SZ);
  group.userData = { id: item.id, crystal, shard, phase: item.phase || 0 };
  scene.add(group);
  crystalModels.set(item.id, group);
  return group;
}

function syncPlayers(players, dt, time) {
  const active = new Set();
  for (const p of players) {
    active.add(p.id);
    let model = playerModels.get(p.id);
    if (!model) model = createPlayer(p);
    const d = model.userData;
    const tx = (p.x - 480) * SX;
    const tz = (p.y - 300) * SZ;
    const dx = tx - d.targetX;
    const dz = tz - d.targetZ;
    d.moving = Math.hypot(dx, dz) > 0.018;
    d.targetX = tx;
    d.targetZ = tz;

    const blend = 1 - Math.exp(-dt * 13);
    model.position.x = THREE.MathUtils.lerp(model.position.x, tx, blend);
    model.position.z = THREE.MathUtils.lerp(model.position.z, tz, blend);
    if (d.moving) {
      model.rotation.y = THREE.MathUtils.lerp(model.rotation.y, Math.atan2(dx, dz), Math.min(1, dt * 9));
    }

    const stride = d.moving ? Math.sin(time * 11 + (p.id.length % 7)) * 0.62 : 0;
    d.leftLeg.rotation.x = stride;
    d.rightLeg.rotation.x = -stride;
    d.leftArm.rotation.x = -stride * 0.55;
    d.rightArm.rotation.x = stride * 0.55;
    d.body.position.y = -0.25 + (d.moving ? Math.abs(Math.sin(time * 11)) * 0.045 : Math.sin(time * 2.4) * 0.018);
    d.marker.material.opacity = p.id === myId ? 0.95 : 0.38;
    d.marker.scale.setScalar(p.id === myId ? 1 : 0.84);
  }

  for (const [id, model] of playerModels) {
    if (!active.has(id)) {
      scene.remove(model);
      playerModels.delete(id);
    }
  }
}

function syncCrystals(items) {
  const active = new Set();
  for (const item of items) {
    active.add(item.id);
    let model = crystalModels.get(item.id);
    if (!model) model = createCrystal(item);
    model.position.x = (item.x - 480) * SX;
    model.position.z = (item.y - 300) * SZ;
  }
  for (const [id, model] of crystalModels) {
    if (!active.has(id)) {
      scene.remove(model);
      crystalModels.delete(id);
    }
  }
}
function resize3D() {
  if (!renderer || !camera) return;
  const rect = arena.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  renderer.setSize(rect.width, rect.height, false);
  renderWidth = rect.width;
  renderHeight = rect.height;
  camera.aspect = rect.width / rect.height;
  camera.updateProjectionMatrix();
}
function render3D() {
  requestAnimationFrame(render3D);
  if (!graphicsReady || !renderer) return;
  const dt = Math.min(clock.getDelta(), 0.05);
  const time = clock.elapsedTime;
  const rect = arena.getBoundingClientRect();
  if (rect.width > 0 && (rect.width !== renderWidth || rect.height !== renderHeight)) resize3D();

  if (latestState && latestState.phase !== 'lobby') {
    syncPlayers(latestState.players, dt, time);
    syncCrystals(latestState.orbs);
  }
  for (const crystal of crystalModels.values()) {
    const d = crystal.userData;
    d.crystal.rotation.y += dt * 1.55;
    d.crystal.rotation.x = Math.sin(time * 1.7 + d.phase) * 0.12;
    d.shard.rotation.y -= dt * 1.9;
    crystal.position.y = 0.035 + Math.sin(time * 2.3 + d.phase) * 0.10;
  }
  if (window.innerWidth <= 760) {
    const local = playerModels.get(myId);
    const focusX = local ? local.position.x : 0;
    const focusZ = local ? local.position.z : 0;
    const desired = new THREE.Vector3(focusX, 24, focusZ + 28);
    camera.position.lerp(desired, 1 - Math.exp(-dt * 4));
    camera.lookAt(focusX, 0.8, focusZ);
  } else {
    const desired = new THREE.Vector3(0, 37, 43);
    camera.position.lerp(desired, 1 - Math.exp(-dt * 4));
    camera.lookAt(0, 0, 0);
  }
  renderer.render(scene, camera);
}

init3D().catch((error) => {
  console.error('228 Online 3D graphics failed:', error);
  $('graphicsStatus').classList.remove('hidden');
  $('graphicsStatus').textContent = 'Не удалось загрузить 3D-графику. Проверь интернет и обнови страницу.';
});

/* ================================= CONTROLS ================================= */
function getInputVector() {
  let x = 0, y = 0;
  if (keys.has('KeyA') || keys.has('ArrowLeft')) x -= 1;
  if (keys.has('KeyD') || keys.has('ArrowRight')) x += 1;
  if (keys.has('KeyW') || keys.has('ArrowUp')) y -= 1;
  if (keys.has('KeyS') || keys.has('ArrowDown')) y += 1;
  return (x || y) ? { x, y } : touchVector;
}
setInterval(() => {
  if (!latestState || latestState.phase !== 'playing') return;
  const v = getInputVector();
  send({ type: 'input', x: v.x, y: v.y, dash: dashPulse });
  dashPulse = false;
}, 50);

window.addEventListener('keydown', (event) => {
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(event.code)) event.preventDefault();
  keys.add(event.code);
  if (['Space', 'ShiftLeft', 'ShiftRight'].includes(event.code) && latestState?.phase === 'playing') dashPulse = true;
});
window.addEventListener('keyup', (event) => keys.delete(event.code));
window.addEventListener('blur', () => {
  keys.clear();
  touchVector = { x: 0, y: 0 };
  dashPulse = false;
});

function updateJoystick(event) {
  const rect = $('joystick').getBoundingClientRect();
  const cx = rect.left + rect.width / 2, cy = rect.top + rect.height / 2;
  let dx = event.clientX - cx, dy = event.clientY - cy;
  const max = rect.width * 0.34;
  const distance = Math.hypot(dx, dy);
  if (distance > max) {
    dx = dx / distance * max;
    dy = dy / distance * max;
  }
  touchVector = { x: dx / max, y: dy / max };
  $('joystickKnob').style.transform = 'translate(' + dx + 'px, ' + dy + 'px)';
}
$('joystick').addEventListener('pointerdown', (event) => {
  event.preventDefault();
  joystickPointer = event.pointerId;
  $('joystick').setPointerCapture(event.pointerId);
  updateJoystick(event);
});
$('joystick').addEventListener('pointermove', (event) => {
  if (event.pointerId !== joystickPointer) return;
  event.preventDefault();
  updateJoystick(event);
});
function releaseJoystick(event) {
  if (event.pointerId !== joystickPointer) return;
  joystickPointer = null;
  touchVector = { x: 0, y: 0 };
  $('joystickKnob').style.transform = 'translate(0, 0)';
}
$('joystick').addEventListener('pointerup', releaseJoystick);
$('joystick').addEventListener('pointercancel', releaseJoystick);
$('dashButton').addEventListener('pointerdown', (event) => {
  event.preventDefault();
  if (latestState?.phase === 'playing') dashPulse = true;
});
$('dashButton').addEventListener('contextmenu', (event) => event.preventDefault());
$('joystick').addEventListener('contextmenu', (event) => event.preventDefault());

/* ================================= UI EVENTS ================================= */
joinButton.addEventListener('click', connectAndJoin);
$('nickname').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') connectAndJoin();
});
$('roomCode').addEventListener('input', (event) => {
  event.target.value = event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
});
$('startButton').addEventListener('click', () => send({ type: 'start' }));
$('rematchButton').addEventListener('click', () => send({ type: 'rematch' }));
$('leaveButton').addEventListener('click', () => disconnect(true));
$('resultLeaveButton').addEventListener('click', () => disconnect(true));
$('copyButton').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(myRoom);
    showToast('Код комнаты скопирован!');
  } catch {
    showToast('Код комнаты: ' + myRoom);
  }
});
