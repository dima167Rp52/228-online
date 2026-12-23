'use strict';
const $ = (id) => document.getElementById(id);
const home = $('homeScreen'), lobby = $('lobbyScreen'), game = $('gameScreen');
const arena = $('arena'), joinButton = $('joinButton');
let socket = null, myId = null, myRoom = '', isHost = false, state = null;
let THREE = null, scene = null, camera = null, renderer = null, clock = null, ready = false;
let yaw = 0, pitch = -0.015, moveStick = {f:0,s:0}, joyId = null, lookId = null;
let keys = new Set(), firing = false, fireLoop = null, recoil = 0, flashTime = 0;
let localX = 480, localY = 300, lastPlayers = new Map(), seenShots = new Set();
let weapon = null, muzzleLight = null, renderW = 0, renderH = 0;
const models = new Map(), effects = new Map();
const SX = 54/960, SZ = 34/600;

function screen(which) {
  home.classList.toggle('hidden', which !== 'home');
  lobby.classList.toggle('hidden', which !== 'lobby');
  game.classList.toggle('hidden', which !== 'game');
}
function send(data) {
  if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(data));
}
function toast(message) {
  const el = $('toast');
  el.textContent = message;
  el.classList.remove('hidden');
  clearTimeout(el._timer);
  el._timer = setTimeout(() => el.classList.add('hidden'), 2500);
}
function connected(value) {
  $('connectionLabel').textContent = value ? 'В СЕТИ' : 'НЕ В СЕТИ';
  document.querySelector('.online-pill').classList.toggle('connected', value);
}
function join() {
  const name = $('nickname').value.trim();
  const code = $('roomCode').value.trim().toUpperCase();
  $('homeError').textContent = '';
  if (!name) { $('homeError').textContent = 'Введи ник.'; return; }
  joinButton.disabled = true;
  joinButton.querySelector('.button-label').textContent = 'ПОДКЛЮЧЕНИЕ...';
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  socket = new WebSocket(proto + '//' + location.host);
  let joined = false;
  socket.onopen = () => { connected(true); send({type:'join',name:name,code:code}); };
  socket.onmessage = (event) => {
    let msg;
    try { msg = JSON.parse(event.data); } catch (e) { return; }
    if (msg.type === 'joined') {
      joined = true; myId = msg.id; myRoom = msg.code; isHost = msg.isHost;
      $('roomCodeDisplay').textContent = myRoom; $('gameRoomCode').textContent = myRoom;
      screen('lobby'); updateHost();
    } else if (msg.type === 'state') {
      receiveState(msg);
    } else if (msg.type === 'error') {
      $('homeError').textContent = msg.message; toast(msg.message);
      if (!joined) leave(false);
    }
  };
  socket.onclose = () => {
    connected(false); stopFire();
    joinButton.disabled = false;
    joinButton.querySelector('.button-label').textContent = 'ВОЙТИ В МАТЧ';
    if (myId) { myId = null; state = null; screen('home'); toast('Соединение потеряно.'); }
  };
  socket.onerror = () => { $('homeError').textContent = 'Не удалось подключиться к серверу.'; };
}
function leave(back) {
  stopFire();
  if (socket) { const old=socket; socket=null; old.close(); }
  myId=null; state=null; connected(false);
  joinButton.disabled=false;
  joinButton.querySelector('.button-label').textContent='ВОЙТИ В МАТЧ';
  if (back !== false) screen('home');
  $('resultModal').classList.add('hidden');
}
function updateHost() {
  $('startButton').classList.toggle('hidden',!isHost);
  $('lobbyHint').textContent=isHost?'Ты создатель комнаты. Начинай, когда друзья подключатся.':'Ждём создателя комнаты.';
}
function showLobby(s) {
  $('playerCount').textContent=s.players.length+' / '+s.maxPlayers;
  const list=$('playersList'); list.replaceChildren();
  s.players.forEach((p)=>{
    const row=document.createElement('div'); row.className='player-row';
    const dot=document.createElement('span'); dot.className='player-dot'; dot.style.background=p.color; dot.style.color=p.color;
    const name=document.createElement('span'); name.className='player-name'; name.textContent=p.name+(p.id===myId?' (ты)':'');
    row.append(dot,name);
    if(p.id===s.hostId){const tag=document.createElement('span');tag.className='host-tag';tag.textContent='СОЗДАТЕЛЬ';row.append(tag);}
    list.append(row);
  });
  updateHost();
}
function showScores(s) {
  const list=$('scoreList'); list.replaceChildren();
  s.players.slice().sort((a,b)=>(b.kills-a.kills)||(a.deaths-b.deaths)).forEach((p,i)=>{
    const row=document.createElement('div');row.className='score-row';
    const rank=document.createElement('span');rank.className='rank-number';rank.textContent=String(i+1).padStart(2,'0');
    const name=document.createElement('span');name.className='score-player';name.textContent=p.name;name.style.color=p.color;
    const score=document.createElement('b');score.className='score-number';score.textContent=p.kills+'/'+p.deaths;
    row.append(rank,name,score);list.append(row);
  });
}
function formatTime(v){return Math.floor(v/60)+':'+String(v%60).padStart(2,'0');}
function receiveState(s) {
  const newMap=new Map(s.players.map(p=>[p.id,p]));
  const me=newMap.get(myId);
  if(me){
    const old=lastPlayers.get(myId);
    if(!old||(!old.alive&&me.alive)){localX=me.x;localY=me.y;}
    if(old&&me.hp<old.hp) triggerDamageFlash();
  }
  (s.shots||[]).forEach((shot)=>{
    if(seenShots.has(shot.id))return;
    seenShots.add(shot.id); addBeam(shot);
    if(shot.shooterId===myId&&shot.hitId) hitMark();
  });
  if(seenShots.size>500)seenShots.clear();
  lastPlayers=newMap;state=s;isHost=s.hostId===myId;
  if(s.phase==='lobby'){screen('lobby');showLobby(s);$('resultModal').classList.add('hidden');}
  if(s.phase==='playing'){
    screen('game');$('timer').textContent=formatTime(s.timeLeft);
    $('matchEvent').textContent=s.event?s.event.label:'FREE FOR ALL';
    showScores(s);$('resultModal').classList.add('hidden');
  }
  if(s.phase==='finished'){
    screen('game');$('timer').textContent='0:00';showScores(s);stopFire();
    const w=s.winner;
    $('resultTitle').textContent=w&&w.id===myId?'ТЫ ПОБЕДИЛ!':w?w.name.toUpperCase()+' ВЫИГРАЛ!':'НИЧЬЯ!';
    $('resultText').textContent=w?'Побед: '+w.kills+'. Матч окончен.':'Время вышло.';
    $('rematchButton').classList.toggle('hidden',!isHost);
    $('resultModal').classList.remove('hidden');
  }
  updateHUD(s);
}
function updateHUD(s){
  const me=s.players.find(p=>p.id===myId);if(!me)return;
  $('healthValue').textContent=me.hp;
  $('healthBar').style.width=me.hp+'%';
  $('healthBar').style.background=me.hp>50?'linear-gradient(90deg,#5cffae,#baff89)':me.hp>25?'linear-gradient(90deg,#ffb75c,#ffe28a)':'linear-gradient(90deg,#ff627b,#ff9d8a)';
  $('deathsValue').textContent=me.deaths+' ПОРАЖЕНИЙ';
  $('ammoValue').innerHTML=me.ammo+' <span>/ 18</span>';
  if(!me.alive){
    $('respawnOverlay').classList.remove('hidden');
    $('respawnText').textContent='Возвращение через '+me.respawnIn+'...';
    $('roundStatus').textContent='RESPAWNING';
    stopFire();
  }else{
    $('respawnOverlay').classList.add('hidden');
    $('roundStatus').textContent='ALIVE';
  }
  $('reloadText').textContent=me.reloadIn>0?'ЗАРЯДКА: '+(me.reloadIn/10).toFixed(1)+' С':me.ammo===0?'ЗАРЯДКА ЭНЕРГИИ...':'ИМПУЛЬСНЫЙ БЛАСТЕР ГОТОВ';
}
function triggerDamageFlash(){const el=$('damageFlash');el.classList.remove('active');void el.offsetWidth;el.classList.add('active');}
function hitMark(){
  const el=$('hitMarker');el.classList.remove('hidden');clearTimeout(el._hide);
  el._hide=setTimeout(()=>el.classList.add('hidden'),180);
}

/* ------------------ 3D WORLD ------------------ */
function material(color,metal,rough,emissive){
  return new THREE.MeshStandardMaterial({color:color,metalness:metal===undefined?0.3:metal,roughness:rough===undefined?0.5:rough,emissive:emissive||0x000000});
}
function addBox(parent,size,mat,pos){
  const mesh=new THREE.Mesh(new THREE.BoxGeometry(size[0],size[1],size[2]),mat);
  mesh.position.set(pos[0],pos[1],pos[2]);mesh.castShadow=true;mesh.receiveShadow=true;parent.add(mesh);return mesh;
}
async function init3D(){
  THREE=await import('https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js');
  scene=new THREE.Scene();scene.background=new THREE.Color(0x080d19);scene.fog=new THREE.Fog(0x080d19,28,90);
  camera=new THREE.PerspectiveCamera(82,16/9,0.06,120);camera.rotation.order='YXZ';
  renderer=new THREE.WebGLRenderer({canvas:arena,antialias:true,powerPreference:'high-performance'});
  renderer.setPixelRatio(Math.min(devicePixelRatio||1,innerWidth<760?1.15:1.5));
  renderer.shadowMap.enabled=true;renderer.shadowMap.type=THREE.PCFSoftShadowMap;
  renderer.outputColorSpace=THREE.SRGBColorSpace;renderer.toneMapping=THREE.ACESFilmicToneMapping;renderer.toneMappingExposure=1.15;
  clock=new THREE.Clock();buildWorld();buildWeapon();resize3D();addEventListener('resize',resize3D);
  ready=true;$('graphicsStatus').classList.add('hidden');requestAnimationFrame(draw3D);
}
function buildWorld(){
  scene.add(new THREE.HemisphereLight(0xa5c8ff,0x151b2a,1.7));
  const sun=new THREE.DirectionalLight(0xd9efff,2.5);sun.position.set(-12,27,12);sun.castShadow=true;sun.shadow.mapSize.set(1024,1024);scene.add(sun);
  const blue=new THREE.PointLight(0x27cfff,28,42,2);blue.position.set(-13,8,-4);scene.add(blue);
  const violet=new THREE.PointLight(0x775bff,25,42,2);violet.position.set(15,7,7);scene.add(violet);
  const floor=new THREE.Mesh(new THREE.PlaneGeometry(56,36),material(0x151e30,.25,.8));floor.rotation.x=-Math.PI/2;floor.receiveShadow=true;scene.add(floor);
  const grid=new THREE.GridHelper(56,56,0x31617d,0x253851);grid.position.y=.013;grid.scale.z=36/56;
  (Array.isArray(grid.material)?grid.material:[grid.material]).forEach(m=>{m.transparent=true;m.opacity=.3;});scene.add(grid);
  const wall=material(0x1b2a41,.65,.35),trim=material(0x26d5f6,.3,.25,0x087ca4);
  const walls=[[[56,3.2,.7],[0,1.6,-17.8]],[[56,3.2,.7],[0,1.6,17.8]],[[.7,3.2,34.8],[-28,1.6,0]],[[.7,3.2,34.8],[28,1.6,0]]];
  walls.forEach(w=>{addBox(scene,w[0],wall,w[1]);addBox(scene,[w[0][0],.08,w[0][2]],trim,[w[1][0],3.2,w[1][2]]);});
  const crate=material(0x293b56,.58,.4),edge=material(0x496a8a,.7,.3);
  [[-21,-10],[-21,10],[21,-10],[21,10],[-11,-14],[11,-14],[-11,14],[11,14]].forEach((p,i)=>{
    const g=new THREE.Group();g.position.set(p[0],0,p[1]);
    const w=i%2?2.6:3.3,d=i%2?2.6:2.2;
    addBox(g,[w,1.6,d],crate,[0,.8,0]);addBox(g,[w+.06,.1,d+.06],edge,[0,1.58,0]);
    addBox(g,[.07,1.2,d+.08],trim,[-w/2,.82,0]);scene.add(g);
  });
  [-5.5,5.5].forEach(z=>{
    const g=new THREE.Group();g.position.z=z;
    addBox(g,[7.2,1.15,1.15],crate,[0,.58,0]);addBox(g,[7.3,.08,1.23],edge,[0,1.17,0]);scene.add(g);
  });
  [[-25,-15],[25,-15],[-25,15],[25,15]].forEach((p,i)=>{
    const g=new THREE.Group();g.position.set(p[0],0,p[1]);
    const pedestal=new THREE.Mesh(new THREE.CylinderGeometry(.85,1,.4,8),crate);pedestal.position.y=.2;g.add(pedestal);
    const core=new THREE.Mesh(new THREE.OctahedronGeometry(.58,0),material(i%2?0x8c7bff:0x55eaff,.4,.2,i%2?0x4d35ff:0x00b3dd));core.scale.y=2;core.position.y=1.4;g.add(core);scene.add(g);
  });
  const skyline=material(0x101b31,.55,.5);
  for(let i=0;i<20;i++){
    const side=i%4,offset=-25+(i%7)*8,h=5+(i%4)*2;
    const b=new THREE.Mesh(new THREE.BoxGeometry(2.4,h,2.2),skyline);
    if(side===0)b.position.set(offset,h/2,-23);
    if(side===1)b.position.set(offset,h/2,23);
    if(side===2)b.position.set(-35,h/2,offset*.65);
    if(side===3)b.position.set(35,h/2,offset*.65);
    scene.add(b);
  }
}
function buildWeapon(){
  weapon=new THREE.Group();weapon.position.set(.42,-.34,-.68);weapon.rotation.set(-.04,-.03,-.025);camera.add(weapon);scene.add(camera);
  const body=material(0x24364f,.78,.28),panel=material(0x456b8e,.7,.25),dark=material(0x0a1423,.6,.3),energy=material(0x70edff,.35,.18,0x1ccaff);
  addBox(weapon,[.23,.2,.5],body,[0,0,0]);addBox(weapon,[.17,.08,.26],panel,[0,.12,-.02]);addBox(weapon,[.12,.18,.17],dark,[0,-.14,.06]);addBox(weapon,[.14,.055,.28],energy,[0,.02,-.22]);
  const emitter=new THREE.Mesh(new THREE.CylinderGeometry(.09,.09,.07,12),energy);emitter.rotation.x=Math.PI/2;emitter.position.set(0,.02,-.3);weapon.add(emitter);
  const ring=new THREE.Mesh(new THREE.TorusGeometry(.105,.018,8,20),energy);ring.position.set(0,.02,-.34);weapon.add(ring);
  muzzleLight=new THREE.PointLight(0x69eaff,0,5,2);muzzleLight.position.set(0,.02,-.4);weapon.add(muzzleLight);
}
function makeOpponent(p){
  const g=new THREE.Group(),armor=material(p.color,.6,.34),dark=material(0x182941,.65,.34),visor=material(0x0b182a,.7,.2,p.color);
  addBox(g,[.72,.85,.42],armor,[0,1.3,0]);addBox(g,[.48,.34,.42],dark,[0,1.93,0]);addBox(g,[.4,.12,.06],visor,[0,1.96,.25]);
  addBox(g,[.16,.7,.22],armor,[-.48,1.32,0]);addBox(g,[.16,.7,.22],armor,[.48,1.32,0]);
  addBox(g,[.25,.76,.28],dark,[-.2,.38,0]);addBox(g,[.25,.76,.28],dark,[.2,.38,0]);
  const light=new THREE.Mesh(new THREE.BoxGeometry(.18,.1,.2),material(p.color,.3,.2,p.color));light.position.y=2.28;g.add(light);
  g.position.set((p.x-480)*SX,0,(p.y-300)*SZ);g.userData={id:p.id};scene.add(g);models.set(p.id,g);return g;
}
function syncOpponents(players,dt){
  const active=new Set();
  players.forEach(p=>{
    active.add(p.id);if(p.id===myId)return;
    let g=models.get(p.id);if(!g)g=makeOpponent(p);
    const x=(p.x-480)*SX,z=(p.y-300)*SZ,k=1-Math.exp(-dt*12);
    g.position.x=THREE.MathUtils.lerp(g.position.x,x,k);g.position.z=THREE.MathUtils.lerp(g.position.z,z,k);
    g.rotation.y=Math.PI-(p.yaw||0);g.visible=p.alive;
  });
  models.forEach((g,id)=>{if(!active.has(id)){scene.remove(g);models.delete(id);}});
}
function addBeam(shot){
  const start=new THREE.Vector3((shot.fromX-480)*SX,1.5,(shot.fromY-300)*SZ);
  const end=shot.hitId?new THREE.Vector3((shot.hitX-480)*SX,1.25,(shot.hitY-300)*SZ):new THREE.Vector3(start.x+Math.sin(shot.fromYaw)*27,1.5,start.z-Math.cos(shot.fromYaw)*27);
  const geometry=new THREE.BufferGeometry().setFromPoints([start,end]);
  const matLine=new THREE.LineBasicMaterial({color:shot.hitId?0xdafcff:0x64ddff,transparent:true,opacity:.9});
  const line=new THREE.Line(geometry,matLine);scene.add(line);
  effects.set(shot.id,{line:line,until:performance.now()+190});
}
function clearEffects(){
  const now=performance.now();
  effects.forEach((e,id)=>{if(now<e.until)return;scene.remove(e.line);e.line.geometry.dispose();e.line.material.dispose();effects.delete(id);});
}
function resize3D(){
  if(!renderer||!camera)return;const r=arena.getBoundingClientRect();if(!r.width||!r.height)return;
  renderer.setSize(r.width,r.height,false);renderW=r.width;renderH=r.height;camera.aspect=r.width/r.height;camera.updateProjectionMatrix();
}
function draw3D(){
  requestAnimationFrame(draw3D);if(!ready)return;
  const dt=Math.min(clock.getDelta(),.05),time=clock.elapsedTime,r=arena.getBoundingClientRect();
  if(r.width&&(r.width!==renderW||r.height!==renderH))resize3D();
  const me=state&&state.players.find(p=>p.id===myId);
  if(me&&state.phase==='playing'&&me.alive){const k=1-Math.exp(-dt*12);localX=THREE.MathUtils.lerp(localX,me.x,k);localY=THREE.MathUtils.lerp(localY,me.y,k);}
  camera.position.set((localX-480)*SX,1.62,(localY-300)*SZ);
  camera.rotation.order='YXZ';camera.rotation.y=-yaw;camera.rotation.x=pitch;
  if(state&&state.phase==='playing')syncOpponents(state.players,dt);
  clearEffects();
  if(weapon){const moving=Math.abs(moveStick.f)+Math.abs(moveStick.s)>0.1||keys.has('KeyW')||keys.has('KeyA')||keys.has('KeyS')||keys.has('KeyD');weapon.position.y=-.34+(moving?Math.sin(time*10)*.012:Math.sin(time*2)*.004)-recoil*.12;weapon.rotation.x=-.04+recoil*.08;recoil=Math.max(0,recoil-dt*4);flashTime=Math.max(0,flashTime-dt);muzzleLight.intensity=flashTime>0?6*flashTime/.09:0;}
  renderer.render(scene,camera);
}
init3D().catch((e)=>{console.error(e);$('graphicsStatus').textContent='3D не загрузилась. Проверь интернет и обнови страницу.';});

/* ------------------ Controls ------------------ */
function movement(){
  let f=moveStick.f,s=moveStick.s;
  if(keys.has('KeyW')||keys.has('ArrowUp'))f++;
  if(keys.has('KeyS')||keys.has('ArrowDown'))f--;
  if(keys.has('KeyA')||keys.has('ArrowLeft'))s--;
  if(keys.has('KeyD')||keys.has('ArrowRight'))s++;
  const len=Math.hypot(f,s);if(len>1){f/=len;s/=len;}return {f:f,s:s};
}
setInterval(()=>{
  if(!state||state.phase!=='playing')return;
  const m=movement();send({type:'input',forward:m.f,strafe:m.s,sprint:keys.has('ShiftLeft')||keys.has('ShiftRight'),yaw:yaw});
},50);
function look(dx,dy,sensitivity){yaw+=dx*sensitivity;pitch=Math.max(-1.1,Math.min(1.1,pitch-dy*sensitivity));}
function shoot(){
  if(!state||state.phase!=='playing')return;
  const me=state.players.find(p=>p.id===myId);if(!me||!me.alive||me.ammo<=0||me.reloadIn>0)return;
  send({type:'shoot',yaw:yaw,pitch:pitch});recoil=Math.min(1,recoil+.55);flashTime=.09;
}
function startFire(){if(firing)return;firing=true;shoot();fireLoop=setInterval(shoot,115);}
function stopFire(){firing=false;if(fireLoop)clearInterval(fireLoop);fireLoop=null;}
function reload(){send({type:'reload'});$('reloadText').textContent='ЗАРЯДКА ЭНЕРГИИ...';}
window.addEventListener('keydown',(e)=>{
  if(['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Space'].includes(e.code))e.preventDefault();
  keys.add(e.code);if(e.code==='KeyR'&&!e.repeat)reload();
});
window.addEventListener('keyup',(e)=>keys.delete(e.code));
window.addEventListener('blur',()=>{keys.clear();stopFire();moveStick={f:0,s:0};});
arena.addEventListener('pointerdown',(e)=>{
  if(e.pointerType==='touch'){e.preventDefault();lookId=e.pointerId;arena.setPointerCapture(e.pointerId);arena._lx=e.clientX;arena._ly=e.clientY;return;}
  if(!document.pointerLockElement&&arena.requestPointerLock)arena.requestPointerLock();
});
arena.addEventListener('pointermove',(e)=>{
  if(e.pointerType==='touch'&&e.pointerId===lookId){const dx=e.clientX-arena._lx,dy=e.clientY-arena._ly;arena._lx=e.clientX;arena._ly=e.clientY;look(dx,dy,.005);}
});
function releaseLook(e){if(e.pointerId===lookId)lookId=null;}
arena.addEventListener('pointerup',releaseLook);arena.addEventListener('pointercancel',releaseLook);
document.addEventListener('pointerlockchange',()=>{$('lookHint').classList.toggle('hidden',document.pointerLockElement===arena);});
document.addEventListener('mousemove',(e)=>{if(document.pointerLockElement===arena)look(e.movementX,e.movementY,.0022);});
document.addEventListener('mousedown',(e)=>{if(e.button===0&&document.pointerLockElement===arena)startFire();});
document.addEventListener('mouseup',(e)=>{if(e.button===0)stopFire();});
window.addEventListener('contextmenu',(e)=>{if(e.target===arena||e.target.closest('.mobile-controls'))e.preventDefault();});

function updateJoy(e){
  const r=$('joystick').getBoundingClientRect(),cx=r.left+r.width/2,cy=r.top+r.height/2;
  let dx=e.clientX-cx,dy=e.clientY-cy,max=r.width*.34,d=Math.hypot(dx,dy);
  if(d>max){dx=dx/d*max;dy=dy/d*max;}
  moveStick.s=dx/max;moveStick.f=-dy/max;$('joystickKnob').style.transform='translate('+dx+'px,'+dy+'px)';
}
$('joystick').addEventListener('pointerdown',(e)=>{e.preventDefault();joyId=e.pointerId;$('joystick').setPointerCapture(e.pointerId);updateJoy(e);});
$('joystick').addEventListener('pointermove',(e)=>{if(e.pointerId===joyId){e.preventDefault();updateJoy(e);}});
function releaseJoy(e){if(e.pointerId!==joyId)return;joyId=null;moveStick={f:0,s:0};$('joystickKnob').style.transform='translate(0,0)';}
$('joystick').addEventListener('pointerup',releaseJoy);$('joystick').addEventListener('pointercancel',releaseJoy);
$('fireButton').addEventListener('pointerdown',(e)=>{e.preventDefault();startFire();});
$('fireButton').addEventListener('pointerup',(e)=>{e.preventDefault();stopFire();});
$('fireButton').addEventListener('pointercancel',stopFire);
$('fireButton').addEventListener('pointerleave',(e)=>{if(e.buttons===0)stopFire();});
$('reloadButton').addEventListener('pointerdown',(e)=>{e.preventDefault();reload();});

/* ------------------ UI ------------------ */
joinButton.addEventListener('click',join);
$('nickname').addEventListener('keydown',(e)=>{if(e.key==='Enter')join();});
$('roomCode').addEventListener('input',(e)=>{e.target.value=e.target.value.toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,5);});
$('startButton').addEventListener('click',()=>send({type:'start'}));
$('rematchButton').addEventListener('click',()=>send({type:'rematch'}));
$('leaveButton').addEventListener('click',()=>leave(true));
$('resultLeaveButton').addEventListener('click',()=>leave(true));
$('copyButton').addEventListener('click',async()=>{
  try{await navigator.clipboard.writeText(myRoom);toast('Код комнаты скопирован!');}
  catch(e){toast('Код комнаты: '+myRoom);}
});
