'use strict';

const $ = (id) => document.getElementById(id);
const homeScreen = $('homeScreen');
const lobbyScreen = $('lobbyScreen');
const gameScreen = $('gameScreen');
const resultModal = $('resultModal');
const connectionLabel = $('connectionLabel');
const joinButton = $('joinButton');
const homeError = $('homeError');
const arena = $('arena');
const ctx = arena.getContext('2d');
const W = 960, H = 600;
let socket = null;
let myId = null;
let myRoom = '';
let isHost = false;
let latestState = null;
let toastTimer = null;
let previousFrame = 0;
let dashPulse = false;
let touchVector = { x: 0, y: 0 };
let joystickPointer = null;
const keys = new Set();
const stars = Array.from({ length: 75 }, () => ({ x: Math.random() * W, y: Math.random() * H, r: .5 + Math.random() * 1.5, a: .15 + Math.random() * .45 }));

function show(screen) {
  homeScreen.classList.toggle('hidden', screen !== 'home');
  lobbyScreen.classList.toggle('hidden', screen !== 'lobby');
  gameScreen.classList.toggle('hidden', screen !== 'game');
}

function setConnected(connected) {
  connectionLabel.textContent = connected ? 'В СЕТИ' : 'НЕ В СЕТИ';
  document.querySelector('.online-pill').classList.toggle('connected', connected);
}

function showToast(message) {
  const toast = $('toast');
  toast.textContent = message;
  toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.add('hidden'), 2300);
}

function send(data) {
  if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(data));
}

function connectAndJoin() {
  const name = $('nickname').value.trim();
  const code = $('roomCode').value.trim().toUpperCase();
  homeError.textContent = '';
  if (!name) { homeError.textContent = 'Сначала введи свой ник.'; $('nickname').focus(); return; }
  joinButton.disabled = true;
  joinButton.querySelector('span').textContent = 'ПОДКЛЮЧЕНИЕ...';
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  socket = new WebSocket(`${protocol}//${location.host}`);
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
    joinButton.querySelector('span').textContent = 'ИГРАТЬ';
    if (myId) {
      show('home');
      resultModal.classList.add('hidden');
      showToast('Соединение потеряно. Зайди в комнату ещё раз.');
      myId = null;
      latestState = null;
    }
  });
  socket.addEventListener('error', () => {
    homeError.textContent = 'Не удалось подключиться к серверу.';
    setConnected(false);
  });
}

function disconnect(returnHome = true) {
  if (socket) { socket.close(); socket = null; }
  setConnected(false);
  myId = null;
  latestState = null;
  if (returnHome) { show('home'); resultModal.classList.add('hidden'); }
  joinButton.disabled = false;
  joinButton.querySelector('span').textContent = 'ИГРАТЬ';
}

function updateStartButton() {
  const button = $('startButton');
  button.classList.toggle('hidden', !isHost);
  $('lobbyHint').textContent = isHost
    ? 'Ты создатель комнаты. Начинай, когда друзья подключатся!'
    : 'Ждём создателя комнаты. Пока можешь отправить код друзьям.';
}

function renderLobby(data) {
  $('playerCount').textContent = `${data.players.length} / ${data.maxPlayers}`;
  const list = $('playersList');
  list.replaceChildren();
  for (const p of data.players) {
    const row = document.createElement('div');
    row.className = 'player-row';
    const dot = document.createElement('span'); dot.className = 'player-dot'; dot.style.color = p.color; dot.style.background = p.color;
    const name = document.createElement('span'); name.className = 'player-name'; name.textContent = p.name + (p.id === myId ? ' (ты)' : '');
    row.append(dot, name);
    if (p.id === data.hostId) { const tag = document.createElement('span'); tag.className = 'host-tag'; tag.textContent = 'СОЗДАТЕЛЬ'; row.append(tag); }
    list.append(row);
  }
  if (data.players.length < data.maxPlayers) {
    const waiting = document.createElement('div'); waiting.className = 'waiting-row'; waiting.textContent = `Ещё можно пригласить ${data.maxPlayers - data.players.length} игроков`;
    list.append(waiting);
  }
  isHost = data.hostId === myId;
  updateStartButton();
}

function renderScores(data) {
  const list = $('scoreList');
  list.replaceChildren();
  const sorted = [...data.players].sort((a, b) => b.score - a.score);
  sorted.forEach((p, index) => {
    const row = document.createElement('div'); row.className = 'score-row';
    const rank = document.createElement('span'); rank.className = 'rank-number'; rank.textContent = String(index + 1).padStart(2, '0');
    const name = document.createElement('span'); name.className = 'score-player'; name.textContent = p.name + (p.id === myId ? ' •' : ''); name.style.color = p.color;
    const score = document.createElement('b'); score.className = 'score-number'; score.textContent = p.score;
    row.append(rank, name, score); list.append(row);
  });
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
    renderScores(data);
    showResult(data);
  }
}

function formatTime(seconds) {
  const m = Math.floor(seconds / 60), s = seconds % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function renderEvent(event) {
  const banner = $('eventBanner');
  if (!event) { banner.classList.add('hidden'); return; }
  banner.classList.remove('hidden');
  $('eventTitle').textContent = event.label;
  $('eventDetail').textContent = event.detail;
  $('eventTimer').textContent = `${event.seconds}с`;
}

function showResult(data) {
  const winner = data.winner;
  const mine = winner && winner.id === myId;
  $('resultTitle').textContent = mine ? 'ТЫ ПОБЕДИЛ!' : winner ? `${winner.name.toUpperCase()} ВЫИГРАЛ!` : 'НИЧЬЯ!';
  $('resultText').textContent = winner ? `Результат: ${winner.score} очков. Отличный раунд!` : 'Время вышло. Попробуйте ещё раз!';
  $('rematchButton').classList.toggle('hidden', !isHost);
  $('resultLeaveButton').textContent = 'Выйти из комнаты';
  resultModal.classList.remove('hidden');
}

function drawRoundedGlow(x, y, r, color, phase) {
  const pulse = 1 + Math.sin(performance.now() / 260 + phase) * .12;
  const radius = r * pulse;
  const glow = ctx.createRadialGradient(x, y, 1, x, y, radius * 3.1);
  glow.addColorStop(0, color + 'bb'); glow.addColorStop(.35, color + '45'); glow.addColorStop(1, color + '00');
  ctx.fillStyle = glow; ctx.beginPath(); ctx.arc(x, y, radius * 3.1, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = color; ctx.beginPath(); ctx.arc(x, y, radius, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#ffffffcc'; ctx.beginPath(); ctx.arc(x - radius * .25, y - radius * .25, Math.max(1.5, radius * .22), 0, Math.PI * 2); ctx.fill();
}

function drawArena(now) {
  // Keep the render loop alive even while the canvas is hidden on the menu.
  // Otherwise the first frame sees a 0x0 canvas and the arena stays black forever.
  requestAnimationFrame(drawArena);
  const rect = arena.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const width = Math.round(rect.width * dpr), height = Math.round(rect.height * dpr);
  if (arena.width !== width || arena.height !== height) { arena.width = width; arena.height = height; }
  ctx.setTransform(width / W, 0, 0, height / H, 0, 0);

  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#111934'); bg.addColorStop(.52, '#0a1530'); bg.addColorStop(1, '#171333');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
  const halo = ctx.createRadialGradient(W * .5, H * .45, 20, W * .5, H * .45, 520);
  halo.addColorStop(0, '#3e6a9a22'); halo.addColorStop(1, '#080c1b00'); ctx.fillStyle = halo; ctx.fillRect(0, 0, W, H);

  ctx.strokeStyle = 'rgba(129,166,224,.075)'; ctx.lineWidth = 1;
  for (let x = 0; x <= W; x += 40) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); }
  for (let y = 0; y <= H; y += 40) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
  for (const s of stars) { ctx.globalAlpha = s.a * (.7 + Math.sin(now / 900 + s.x) * .3); ctx.fillStyle = '#bde9ff'; ctx.beginPath(); ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2); ctx.fill(); }
  ctx.globalAlpha = 1;

  // Softly glowing arena boundary.
  ctx.strokeStyle = 'rgba(110,194,255,.26)'; ctx.lineWidth = 2; ctx.strokeRect(9, 9, W - 18, H - 18);
  ctx.strokeStyle = 'rgba(177,126,255,.12)'; ctx.lineWidth = 1; ctx.strokeRect(15, 15, W - 30, H - 30);

  const data = latestState;
  if (data) {
    for (const orb of data.orbs) drawRoundedGlow(orb.x, orb.y, orb.r, '#69e7ff', orb.phase || 0);
    for (const p of data.players) {
      const isMe = p.id === myId;
      const radius = isMe ? 16 : 14;
      const glow = ctx.createRadialGradient(p.x, p.y, 2, p.x, p.y, 42);
      glow.addColorStop(0, p.color + '55'); glow.addColorStop(1, p.color + '00');
      ctx.fillStyle = glow; ctx.beginPath(); ctx.arc(p.x, p.y, 42, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = p.color; ctx.beginPath(); ctx.arc(p.x, p.y, radius, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#11172c'; ctx.beginPath(); ctx.arc(p.x, p.y, radius * .58, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(p.x - 4, p.y - 3, 2.3, 0, Math.PI * 2); ctx.arc(p.x + 4, p.y - 3, 2.3, 0, Math.PI * 2); ctx.fill();
      if (isMe) { ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(p.x, p.y, radius + 4, 0, Math.PI * 2); ctx.stroke(); }
      ctx.font = '800 12px Manrope, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
      ctx.fillStyle = 'rgba(5,8,20,.8)'; ctx.fillText(p.name, p.x + 1, p.y - radius - 8 + 1);
      ctx.fillStyle = '#f2f5ff'; ctx.fillText(p.name, p.x, p.y - radius - 9);
    }
  }
}

function getKeyboardVector() {
  let x = 0, y = 0;
  if (keys.has('KeyA') || keys.has('ArrowLeft')) x -= 1;
  if (keys.has('KeyD') || keys.has('ArrowRight')) x += 1;
  if (keys.has('KeyW') || keys.has('ArrowUp')) y -= 1;
  if (keys.has('KeyS') || keys.has('ArrowDown')) y += 1;
  if (x || y) return { x, y };
  return touchVector;
}

setInterval(() => {
  if (!latestState || latestState.phase !== 'playing') return;
  const vector = getKeyboardVector();
  send({ type: 'input', x: vector.x, y: vector.y, dash: dashPulse });
  dashPulse = false;
}, 50);

window.addEventListener('keydown', (event) => {
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(event.code)) event.preventDefault();
  keys.add(event.code);
  if ((event.code === 'Space' || event.code === 'ShiftLeft' || event.code === 'ShiftRight') && latestState?.phase === 'playing') dashPulse = true;
});
window.addEventListener('keyup', (event) => keys.delete(event.code));
window.addEventListener('blur', () => keys.clear());

function updateJoystick(event) {
  const rect = $('joystick').getBoundingClientRect();
  const cx = rect.left + rect.width / 2, cy = rect.top + rect.height / 2;
  let dx = event.clientX - cx, dy = event.clientY - cy;
  const max = rect.width * .33;
  const distance = Math.hypot(dx, dy);
  if (distance > max) { dx = dx / distance * max; dy = dy / distance * max; }
  touchVector = { x: dx / max, y: dy / max };
  $('joystickKnob').style.transform = `translate(${dx}px, ${dy}px)`;
}
$('joystick').addEventListener('pointerdown', (event) => { event.preventDefault(); joystickPointer = event.pointerId; $('joystick').setPointerCapture(event.pointerId); updateJoystick(event); });
$('joystick').addEventListener('pointermove', (event) => { if (event.pointerId === joystickPointer) { event.preventDefault(); updateJoystick(event); } });
function releaseJoystick(event) { if (event.pointerId !== joystickPointer) return; joystickPointer = null; touchVector = { x: 0, y: 0 }; $('joystickKnob').style.transform = 'translate(0, 0)'; }
$('joystick').addEventListener('pointerup', releaseJoystick);
$('joystick').addEventListener('pointercancel', releaseJoystick);
$('dashButton').addEventListener('pointerdown', (event) => { event.preventDefault(); dashPulse = true; });
$('dashButton').addEventListener('contextmenu', (event) => event.preventDefault());
$('joystick').addEventListener('contextmenu', (event) => event.preventDefault());

joinButton.addEventListener('click', connectAndJoin);
$('nickname').addEventListener('keydown', (e) => { if (e.key === 'Enter') connectAndJoin(); });
$('roomCode').addEventListener('input', (e) => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5); });
$('startButton').addEventListener('click', () => send({ type: 'start' }));
$('rematchButton').addEventListener('click', () => send({ type: 'rematch' }));
$('leaveButton').addEventListener('click', () => disconnect(true));
$('resultLeaveButton').addEventListener('click', () => disconnect(true));
$('copyButton').addEventListener('click', async () => {
  const code = myRoom;
  try { await navigator.clipboard.writeText(code); showToast('Код комнаты скопирован!'); }
  catch { showToast(`Код комнаты: ${code}`); }
});

requestAnimationFrame(drawArena);
