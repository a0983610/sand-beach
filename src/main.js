/* ============================================================
   main.js — 開場、主迴圈、相機、滑鼠鍵盤、畫面上的按鈕、存檔、上一步、音效接線、拍照、叫浪、小螃蟹（見 開發筆記 D018～D022、D025～D030）
   classic script：three、sim、mesher、look、tools 都已經掛在 window 上
   ============================================================ */
(function () {
'use strict';

const VERSION = '0.9.0';     // 版本號只放這裡，每次 commit 都跳（見 開發筆記 D012）
const SIM_HZ = 90;               // 模擬一秒跑幾步（沙一步最多掉一格）
const MESH_BUDGET_MS = 7;        // 一幀最多花多久重建網格

function boot() {
  const canvas = document.getElementById('cv');
  let renderer;
  try { renderer = new THREE.WebGLRenderer({ canvas, antialias: true }); }
  catch (e) { showError('這台電腦的瀏覽器開不了 3D（WebGL）。換 Chrome 或 Edge 試試看。'); return; }
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.setSize(innerWidth, innerHeight, false);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(38, innerWidth / innerHeight, 1, 3000);
  const sim = SandSim;
  // 玩的範圍 256×256 格（原本 128×128，畫面上一大片沙灘不能玩，見 開發筆記 D038）。地形照原本那張的座標算，中間靠海那一塊跟原本一樣
  const world = sim.createWorld({ nx: 256, nz: 256 });
  sim.initBeach(world);
  const NX = world.NX, NZ = world.NZ;
  const look = Look.build(renderer, scene, world, sim);
  const mesher = SandMesher.createMesher(world);

  /* ---------- 一個區塊一個網格：沙、水分開 ---------- */
  const nch = world.CX * world.CY * world.CZ;
  const sandMeshes = new Array(nch).fill(null), waterMeshes = new Array(nch).fill(null);
  function setMesh(list, ci, data, mat, water) {
    let mesh = list[ci];
    if (!data) { if (mesh) mesh.visible = false; return; }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(data.pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(data.nrm, 3));
    if (!water) g.setAttribute('color', new THREE.BufferAttribute(data.col, 3));
    g.setAttribute('aWet', new THREE.BufferAttribute(data.wet, 1));     // 沙：濕度；水：附近有多少水
    g.setIndex(new THREE.BufferAttribute(data.idx, 1));
    g.computeBoundingSphere();
    if (!mesh) {
      mesh = new THREE.Mesh(g, mat);
      mesh.castShadow = !water; mesh.receiveShadow = true;
      if (water) mesh.renderOrder = 1;
      scene.add(mesh); list[ci] = mesh;
    } else { mesh.geometry.dispose(); mesh.geometry = g; mesh.visible = true; }
  }
  function rebuild(ci, water) {
    const cx = ci % world.CX, cz = Math.floor(ci / world.CX) % world.CZ, cy = Math.floor(ci / (world.CX * world.CZ));
    const d = SandMesher.meshChunk(mesher, world, sim, cx, cy, cz, water ? 'water' : 'sand');
    setMesh(water ? waterMeshes : sandMeshes, ci, d, water ? look.waterMat : look.sandMat, water);
  }
  function rebuildAll() {
    for (let ci = 0; ci < nch; ci++) { rebuild(ci, false); rebuild(ci, true); }
    world.dirty.fill(0); world.wdirty.fill(0);
  }
  const tb = performance.now();
  rebuildAll();
  const bootMeshMs = performance.now() - tb;
  let meshCursor = 0;
  function rebuildDirty() {
    const t0 = performance.now();
    let n = 0;
    for (let k = 0; k < nch; k++) {
      const ci = (meshCursor + k) % nch;
      if (world.dirty[ci]) { world.dirty[ci] = 0; rebuild(ci, false); n++; }
      if (world.wdirty[ci]) { world.wdirty[ci] = 0; rebuild(ci, true); n++; }
      if (performance.now() - t0 > MESH_BUDGET_MS) { meshCursor = (ci + 1) % nch; break; }
    }
    return n;
  }

  /* ---------- 相機：繞著沙灘中間轉；右鍵拖曳轉、滾輪拉近拉遠 ---------- */
  // 一開始看的地方：離海邊的距離跟原本一樣（網格放大是往兩邊、往內陸加，D038）
  const cam = { theta: Math.PI + 0.35, phi: 0.98, r: 178, goal: { theta: Math.PI + 0.35, phi: 0.98, r: 178 },
                target: new THREE.Vector3(0, 16, 4 + NZ / 2 - 64) };
  const fwd = new THREE.Vector3();
  function placeCamera(dt) {
    const k = Math.min(1, dt * 9);
    cam.theta += (cam.goal.theta - cam.theta) * k;
    cam.phi += (cam.goal.phi - cam.phi) * k;
    cam.r += (cam.goal.r - cam.r) * k;
    keepIn();                                          // 拉遠的時候看的地方跟著往中間收
    const s = Math.sin(cam.phi);
    camera.position.set(cam.target.x + cam.r * s * Math.sin(cam.theta), cam.target.y + cam.r * Math.cos(cam.phi), cam.target.z + cam.r * s * Math.cos(cam.theta));
    camera.lookAt(cam.target);
    fwd.set(Math.sin(cam.theta), 0, Math.cos(cam.theta));
  }
  const turn = (d) => { cam.goal.theta += d; };
  const tilt = (d) => { cam.goal.phi = Math.max(0.38, Math.min(1.28, cam.goal.phi + d)); };
  // 最遠 260：整個玩的範圍（256 格寬）剛好看得完，再遠就只是多看到範圍外的沙灘（原本 320，D038）
  const zoom = (f) => { cam.goal.r = Math.max(70, Math.min(260, cam.goal.r * f)); };
  /* WASD 移動看的地方（見 D022）：照畫面的方向走（W 往畫面裡面、D 往右），拉得越遠走得越快。
     看的地方離範圍邊至少「拉多遠 × 0.45」（大約是畫面左右邊剛好到範圍邊），畫面上才不會一大片範圍外的沙灘；
     靠海那邊外面是海，可以走到離海邊 16 格（見 D038；原本最多走到沙灘外 10 格） */
  function keepIn() {
    const m = cam.r * 0.45, hx = Math.max(0, NX / 2 - m);
    cam.target.x = Math.max(-hx, Math.min(hx, cam.target.x));
    cam.target.z = Math.max(Math.min(-NZ / 2 + m, NZ / 2 - 16), Math.min(NZ / 2 - 16, cam.target.z));
  }
  function pan(mx, mz, dt) {
    const sp = cam.r * 0.4 * dt / Math.hypot(mx, mz);
    // fwd 是從看的地方指向相機（水平），畫面右邊是 (fwd.z, 0, -fwd.x)
    cam.target.x += (fwd.z * mx + fwd.x * mz) * sp;
    cam.target.z += (-fwd.x * mx + fwd.z * mz) * sp;
    keepIn();
  }
  placeCamera(1);

  /* ---------- 滑鼠 ---------- */
  const ptr = { x: 0, y: 0, inside: false, down: false, pressed: false, rot: false, lx: 0, ly: 0,
                hit: null, hitW: null, fwd, dir: new THREE.Vector3() };
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
  canvas.addEventListener('pointermove', e => {
    ptr.x = e.clientX; ptr.y = e.clientY; ptr.inside = true;
    if (ptr.rot) { turn(-(e.clientX - ptr.lx) * 0.0065); tilt(-(e.clientY - ptr.ly) * 0.005); ptr.lx = e.clientX; ptr.ly = e.clientY; }
  });
  canvas.addEventListener('pointerleave', () => { ptr.inside = false; });
  canvas.addEventListener('pointerdown', e => {
    canvas.setPointerCapture(e.pointerId);
    ptr.x = e.clientX; ptr.y = e.clientY; ptr.inside = true;
    if (e.button === 0) { ptr.down = true; ptr.pressed = true; }
    else if (e.button === 2 || e.button === 1) { ptr.rot = true; ptr.lx = e.clientX; ptr.ly = e.clientY; }
  });
  canvas.addEventListener('pointerup', e => {
    if (e.button === 0) ptr.down = false;
    if (e.button === 2 || e.button === 1) ptr.rot = false;
  });
  canvas.addEventListener('contextmenu', e => e.preventDefault());
  canvas.addEventListener('wheel', e => { e.preventDefault(); zoom(Math.exp(e.deltaY * 0.0011)); }, { passive: false });
  addEventListener('blur', () => { ptr.down = false; ptr.rot = false; });

  function castPointer() {
    ptr.hit = ptr.hitW = ptr.prop = null;
    if (!ptr.inside) return;
    ndc.set((ptr.x / innerWidth) * 2 - 1, -(ptr.y / innerHeight) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const o = ray.ray.origin, d = ray.ray.direction;
    ptr.dir.copy(d);
    const gx = o.x + NX / 2, gz = o.z + NZ / 2;
    ptr.org = { x: gx, y: o.y, z: gz };           // 射線起點（網格座標）：水道鏟拖的時候拿來跟水平面求交點（D035）
    ptr.hit = sim.raycast(world, gx, o.y, gz, d.x, d.y, d.z, 900, true);
    ptr.hitW = sim.raycast(world, gx, o.y, gz, d.x, d.y, d.z, 900, false);
    // 小東西工具：指到的是放好的小東西（比沙面近）就是要拿起來（見 D027）
    if (tools.state.tool === 'deco') {
      const pk = props.pick(gx, o.y, gz, d.x, d.y, d.z);
      if (pk && (!ptr.hit || pk.t < ptr.hit.t + 0.5)) ptr.prop = pk.prop;
    }
    // 小手：指到小東西、小螃蟹（比沙面近）就可以抓起來（見 D034）；拿著東西的時候不用找
    ptr.grab = null;
    if (tools.state.tool === 'hand' && !tools.state.held) {
      const pk = props.pick(gx, o.y, gz, d.x, d.y, d.z), ck = crabs.pick(gx, o.y, gz, d.x, d.y, d.z, ptr.hit);
      const near = t => !ptr.hit || t < ptr.hit.t + 0.5;
      if (ck && near(ck.t) && (!pk || ck.t <= pk.t)) ptr.grab = { kind: 'crab', ref: ck.crab };
      else if (pk && near(pk.t)) ptr.grab = { kind: 'prop', ref: pk.prop };
    }
  }

  /* ---------- 畫面上的字與按鈕 ---------- */
  const $ = (id) => document.getElementById(id);
  const hintEl = $('hint'), toastEl = $('toast');
  let hintText = '';
  function onHint(s) { if (s !== hintText) { hintText = s; hintEl.textContent = s; } }
  let toastTimer = 0;
  function toast(s, sec) {
    toastEl.textContent = s; toastEl.classList.add('show');
    toastTimer = sec || 4;
  }
  /* 乾沙挖隧道會塌（見 D018）：挖的是乾乾的沙，而且挖在沙堆的斜坡、或挖出了懸空（洞頂上面還有沙），
     1.2 秒後洞被塌下來的沙填回四成五以上，就教一下要先弄濕。平地往下挖的不算（往下挖本來就會滑一點下來） */
  let clock = 0, lastCollapseToast = -99, tunnelCheck = null;
  function onAction(kind, r) {
    // 音效（見 D025）：挖到沙才沙沙響，濕沙比較悶
    if (kind === 'dig' || kind === 'scoop') { if (r && r.mass > 0) Sound.play(kind, { wet: r.wet > 150 }); }
    if (kind === 'dig' && r && r.mass > 0) crabs.noteHole(r.cx, r.cy, r.cz);   // 小螃蟹跑去躲（D030）
    else if (kind === 'deco') { if (r.ok) Sound.play('deco'); else toast('沙灘上的小東西放滿了（最多 ' + props.MAX + ' 個），拿起幾個再放吧', 3); }
    else if (kind === 'grab') { Sound.play('grab'); if (r.kind === 'crab') Sound.play('crab'); }   // 小手抓起來（D034）
    else if (kind === 'drop') Sound.play('drop');
    else Sound.play(kind);
    if (kind !== 'dig' || !r) return;
    if (r.mass === 0) { toast('這裡挖不到沙喔'); return; }
    const overhang = sim.massNear(world, r.cx, r.cy + r.r + 0.8, r.cz, 1.2) > 255 * 2;   // 緊貼洞頂上面有沒有沙
    if (r.wet < 120 && (overhang || r.ny < 0.9)) tunnelCheck = { at: clock + 1.2, x: r.cx, y: r.cy, z: r.cz, r: r.r * 0.75 };
  }
  function checkTunnel() {
    if (!tunnelCheck || clock < tunnelCheck.at) return;
    const c = tunnelCheck; tunnelCheck = null;
    const full = 4 / 3 * Math.PI * c.r * c.r * c.r * 255;
    if (sim.massNear(world, c.x, c.y, c.z, c.r) > full * 0.45 && clock - lastCollapseToast > 12) {
      toast('乾乾的沙撐不住，塌下來了！先倒點水、用小手拍一拍，再挖隧道看看', 5);
      lastCollapseToast = clock;
    }
  }

  /* 浪把小東西帶上岸、帶走（D039）：上岸的叮一聲、閃一下；被帶走的咕嚕一聲 */
  function onWash(kind, p) {
    Sound.play(kind === 'came' ? 'deco' : 'plop');
    if (kind === 'came') tools.twinkle(p.x, p.y + 1, p.z);
  }
  const props = Props.create({ scene, world, sim, onWash });
  const crabs = Crabs.create({ scene, world, sim, props });       // 小螃蟹會推貝殼、繞過小旗子（D034）
  const tools = Tools.create({ scene, world, sim, look, props, crabs, onHint, onAction, onBegin: () => remember() });

  /* ---------- 上一步（見 D026）：每次要改沙灘之前記一次，Ctrl+Z 或「上一步」退回去 ---------- */
  const hist = sim.createHistory(world);
  const undoBtn = $('btnUndo');
  function extraNow() {
    const st = tools.state;
    return { water: st.water, load: { mass: st.load.mass, wet: st.load.wet }, sieve: { mass: st.sieve.mass, wet: st.sieve.wet },
             big: { mass: st.big.mass, wet: st.big.wet }, props: props.list() };
  }
  function remember() { hist.mark(extraNow()); undoBtn.disabled = false; }
  function undo() {
    tools.endStamp();                            // 模具還在翻：先壓好，這一步退掉的就是它（D040）
    if (!hist.count) { toast('沒有上一步了', 1.5); return; }
    const st = tools.state;
    tools.setTool(st.tool);                      // 停掉正在播的動畫
    world.wave = null;                           // 浪打到一半退回去：浪也停掉（D029）
    const e = hist.undo();
    st.water = e.water;
    st.load.mass = e.load.mass; st.load.wet = e.load.wet;
    st.sieve.mass = e.sieve.mass; st.sieve.wet = e.sieve.wet;
    st.big.mass = e.big.mass; st.big.wet = e.big.wet;
    props.setAll(e.props);
    undoBtn.disabled = !hist.count;
    Sound.play('undo');
  }
  undoBtn.addEventListener('click', undo);
  undoBtn.disabled = true;

  /* ---------- 音效（見 D025）：第一次按滑鼠、鍵盤才能開聲音；右上角可以關 ---------- */
  addEventListener('pointerdown', Sound.unlock, true);
  addEventListener('keydown', Sound.unlock, true);
  const muteBtn = $('btnMute');
  const showMute = () => { muteBtn.textContent = Sound.muted ? '🔇' : '🔊'; muteBtn.title = Sound.muted ? '打開聲音' : '關掉聲音'; };
  muteBtn.addEventListener('click', () => { Sound.setMuted(!Sound.muted); showMute(); });
  showMute();
  const TOOL_LIST = [['shovel', '小鏟子', '1'], ['hand', '小手', '2'], ['bucket', '小水桶', '3'], ['mold', '模具', '4'],
                     ['rake', '耙子', '5'], ['sieve', '篩子', '6'], ['hose', '水管', '7'], ['deco', '小東西', '8'],
                     ['big', '大鏟子', '9'], ['trench', '水道鏟', '0']];                 // D035
  const bar = $('toolbar');
  const toolBtn = {};
  for (const [id, name, key] of TOOL_LIST) {
    const b = document.createElement('button');
    b.className = 'tbtn'; b.dataset.tool = id; b.title = name + '（' + key + '）';
    b.innerHTML = '<img alt=""><span></span>' + (id === 'bucket' ? '<i class="meter"><i></i></i>' : '') + (id === 'shovel' || id === 'sieve' || id === 'big' ? '<i class="load"></i>' : '');
    b.querySelector('img').src = tools.icons[id];
    b.querySelector('span').textContent = name;
    b.addEventListener('click', () => pickTool(id));
    bar.appendChild(b); toolBtn[id] = b;
  }
  const moldBar = $('molds');
  const moldBtn = {};
  for (const id of Object.keys(sim.MOLDS)) {
    const b = document.createElement('button');
    b.className = 'mbtn'; b.dataset.mold = id;
    b.innerHTML = '<img alt=""><span></span>';
    b.querySelector('img').src = tools.icons['mold-' + id];
    b.querySelector('span').textContent = sim.MOLDS[id].name;
    b.addEventListener('click', () => pickMold(id));
    moldBar.appendChild(b); moldBtn[id] = b;
  }
  const turnBtn = document.createElement('button');
  turnBtn.className = 'mbtn turn'; turnBtn.title = '轉方向（R）';
  turnBtn.innerHTML = '<b>↻</b><span>轉方向</span>';
  turnBtn.addEventListener('click', () => tools.turnMold());
  moldBar.appendChild(turnBtn);
  /* 小東西的種類（見 D027）：跟模具一樣在工具列上面多一排 */
  const decoBar = $('decos');
  const decoBtn = {};
  for (const id of Object.keys(props.KINDS)) {
    const b = document.createElement('button');
    b.className = 'mbtn'; b.dataset.deco = id;
    b.innerHTML = '<img alt=""><span></span>';
    b.querySelector('img').src = tools.icons['deco-' + id];
    b.querySelector('span').textContent = props.KINDS[id].name;
    b.addEventListener('click', () => pickDeco(id));
    decoBar.appendChild(b); decoBtn[id] = b;
  }

  function pickTool(id) {
    if (id !== tools.state.tool) Sound.play('click');
    tools.endStamp();
    tools.setTool(id);
    for (const k in toolBtn) toolBtn[k].classList.toggle('on', k === id);
    moldBar.classList.toggle('show', id === 'mold');
    decoBar.classList.toggle('show', id === 'deco');
    document.body.classList.toggle('mold-open', id === 'mold' || id === 'deco');
  }
  function pickDeco(id) {
    tools.setDeco(id);
    for (const k in decoBtn) decoBtn[k].classList.toggle('on', k === id);
    toolBtn.deco.querySelector('img').src = tools.icons['deco-' + id];
  }
  function pickMold(id) {
    tools.setMold(id);
    for (const k in moldBtn) moldBtn[k].classList.toggle('on', k === id);
    toolBtn.mold.querySelector('img').src = tools.icons['mold-' + id];
  }
  pickTool('shovel'); pickMold('tower'); pickDeco('flag');

  /* 相機按鈕：按住一直轉 */
  const hold = { l: 0, r: 0, in: 0, out: 0 };
  for (const [id, key] of [['camL', 'l'], ['camR', 'r'], ['zoomIn', 'in'], ['zoomOut', 'out']]) {
    const b = $(id);
    b.addEventListener('pointerdown', e => { hold[key] = 1; b.setPointerCapture(e.pointerId); });
    b.addEventListener('pointerup', () => { hold[key] = 0; });
    b.addEventListener('pointercancel', () => { hold[key] = 0; });
  }
  /* WASD 移動、QE 轉向：按住一直動，所以記著哪些鍵按著（見 D022）。用 e.code 認鍵：注音輸入法開著也認得到 */
  const keys = {};
  const MOVE_KEYS = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE'];
  addEventListener('keyup', e => { keys[e.code] = false; });
  addEventListener('blur', () => { for (const k in keys) keys[k] = false; });
  addEventListener('keydown', e => {
    if (e.code === 'KeyZ' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); if (!e.repeat) undo(); return; }
    if (MOVE_KEYS.includes(e.code) && !e.ctrlKey && !e.altKey && !e.metaKey) { keys[e.code] = true; return; }
    if (e.repeat && !/Arrow/.test(e.key)) return;
    const t = TOOL_LIST.find(x => x[2] === e.key);
    if (t) pickTool(t[0]);
    else if (e.key === 'r' || e.key === 'R') tools.turnMold();
    else if (e.key === 'ArrowLeft') turn(0.06);
    else if (e.key === 'ArrowRight') turn(-0.06);
    else if (e.key === 'ArrowUp') tilt(-0.04);
    else if (e.key === 'ArrowDown') tilt(0.04);
    else if (e.key === '+' || e.key === '=') zoom(0.9);
    else if (e.key === '-') zoom(1.1);
    else if (e.key === 'Escape') { $('card').classList.remove('show'); $('confirm').hidden = true; $('saves').classList.remove('show'); $('photo').classList.remove('show'); }
  });

  /* 整平：先問一次 */
  $('btnReset').addEventListener('click', () => { $('confirm').hidden = false; });
  $('cfNo').addEventListener('click', () => { $('confirm').hidden = true; });
  $('cfYes').addEventListener('click', () => {
    $('confirm').hidden = true;
    remember();                                  // 不小心整平了，按「上一步」拿得回來
    sim.initBeach(world);
    rebuildAll();
    props.clear();
    look.setWetUpTo(-1e9);                       // 網格外被浪打濕的沙也回到一開始
    tools.state.load.mass = 0; tools.state.sieve.mass = 0; tools.state.big.mass = 0; tools.state.water = tools.BUCKET_CAP * 0.6;
    toast('沙灘整平了，重新開始吧！', 2.5);
  });

  /* ---------- 存檔（見 D021）：三格，存在瀏覽器的 localStorage ----------
     格子用 sim.snapshot 轉成位元組（約 3.9 MB）→ gzip（約 100 KB）→ base64；連同縮圖、相機、水桶和鏟子、篩子裡的東西一起存 */
  const SAVE_KEY = 'sand-beach.save.', SAVE_SLOTS = 3;
  const savesEl = $('saves'), slotsEl = $('slots');
  async function gzip(bytes, back) {
    const s = new Blob([bytes]).stream().pipeThrough(back ? new DecompressionStream('gzip') : new CompressionStream('gzip'));
    return new Uint8Array(await new Response(s).arrayBuffer());
  }
  function toB64(u8) { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); }
  function fromB64(str) { const s = atob(str), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; }
  function readSlot(n) { try { return JSON.parse(localStorage.getItem(SAVE_KEY + n)); } catch (e) { return null; } }
  /* 縮圖：畫一幀、在同一個 task 裡拷出來（畫面還沒被清掉），裁成 16:10 */
  function thumb() {
    renderer.render(scene, camera);
    const src = renderer.domElement, c = document.createElement('canvas');
    c.width = 240; c.height = 150;
    const sw = Math.min(src.width, src.height * 1.6), sh = sw / 1.6;
    c.getContext('2d').drawImage(src, (src.width - sw) / 2, (src.height - sh) / 2, sw, sh, 0, 0, 240, 150);
    return c.toDataURL('image/jpeg', 0.82);
  }
  let saving = false;
  async function saveSlot(n) {
    if (saving) return;
    saving = true;
    try {
      const st = tools.state;
      // 格子、縮圖、相機都在 await 之前拿（同一瞬間的樣子）
      const rec = { time: Date.now(), thumb: thumb(),
        cam: { theta: cam.goal.theta, phi: cam.goal.phi, r: cam.goal.r, tx: cam.target.x, tz: cam.target.z },
        tools: { water: st.water, load: { mass: st.load.mass, wet: st.load.wet }, sieve: { mass: st.sieve.mass, wet: st.sieve.wet },
                 big: { mass: st.big.mass, wet: st.big.wet } },   // 大鏟子（D035）；舊存檔沒有這一欄＝空的
        props: props.list() };                 // 小東西（D027）；舊存檔沒有這一欄＝沒有小東西
      rec.data = toB64(await gzip(sim.snapshot(world)));
      localStorage.setItem(SAVE_KEY + n, JSON.stringify(rec));
      toast('存好了！', 2);
    } catch (e) { toast('存不起來…（瀏覽器不讓存，或是空間滿了）', 4); }
    saving = false;
    showSlots();
  }
  async function loadSlot(n) {
    const rec = readSlot(n);
    if (!rec) return;
    let ok = false, bytes = null;
    try { bytes = await gzip(fromB64(rec.data), true); } catch (e) { bytes = null; }
    if (bytes) { remember(); ok = sim.restore(world, bytes); if (!ok) hist.undo(); }   // 讀不出來的不留這一步
    if (!ok) { undoBtn.disabled = !hist.count; toast('這個存檔讀不出來…', 3); return; }
    world.wave = null;
    rebuildAll();
    const st = tools.state, t = rec.tools, c = rec.cam;
    tools.setTool(st.tool);                      // 停掉正在播的動畫
    st.water = t.water;
    st.load.mass = t.load.mass; st.load.wet = t.load.wet;
    st.sieve.mass = t.sieve.mass; st.sieve.wet = t.sieve.wet;
    st.big.mass = t.big ? t.big.mass : 0; st.big.wet = t.big ? t.big.wet : 0;
    // 範圍放大之前的存檔（D038）：格子貼在中間靠海那一塊（ok.ox、ok.oz），小東西（網格座標）跟著移；
    // 相機是世界座標（以網格中間為原點）：左右不用動，前後移 oz / 2
    props.setAll((rec.props || []).map(p => Object.assign({}, p, { x: p.x + ok.ox, z: p.z + ok.oz })));
    // 相機直接跳過去（不慢慢轉，不然轉過好幾圈的會一直轉）
    cam.theta = cam.goal.theta = c.theta; cam.phi = cam.goal.phi = c.phi; cam.r = cam.goal.r = c.r;
    cam.target.x = c.tx; cam.target.z = c.tz + ok.oz / 2;
    cam.goal.r = Math.min(cam.goal.r, 260);
    savesEl.classList.remove('show');
    toast('拿出來了，繼續玩吧！', 2.5);
  }
  const two = v => String(v).padStart(2, '0');
  function showSlots() {
    slotsEl.textContent = '';
    for (let n = 1; n <= SAVE_SLOTS; n++) {
      const rec = readSlot(n);
      const el = document.createElement('div');
      el.className = 'slot'; el.dataset.slot = n;
      el.innerHTML = '<div class="pic"></div><div class="when"></div><button class="sv">存在這裡</button><button class="ld">拿出來玩</button>';
      const pic = el.querySelector('.pic'), sv = el.querySelector('.sv'), ld = el.querySelector('.ld');
      if (rec) { const img = new Image(); img.src = rec.thumb; pic.appendChild(img); }
      else pic.textContent = '空的';
      const d = rec && new Date(rec.time);
      el.querySelector('.when').textContent = rec ? (d.getMonth() + 1) + '/' + d.getDate() + ' ' + two(d.getHours()) + ':' + two(d.getMinutes()) : '第 ' + n + ' 格';
      ld.disabled = !rec;
      // 已經存過的格子：先問一次再蓋掉
      sv.addEventListener('click', () => {
        if (rec && !sv.classList.contains('warn')) { sv.classList.add('warn'); sv.textContent = '蓋掉舊的？再按一次'; return; }
        saveSlot(n);
      });
      ld.addEventListener('click', () => loadSlot(n));
      slotsEl.appendChild(el);
    }
  }
  $('btnSave').addEventListener('click', () => { showSlots(); savesEl.classList.add('show'); });
  $('savesClose').addEventListener('click', () => savesEl.classList.remove('show'));

  /* ---------- 拍照（見 D028）：藏起工具畫一張，閃一下、喀嚓，給看照片，可以存到電腦 ---------- */
  const photoEl = $('photo'), photoImg = $('photoImg'), photoSave = $('photoSave'), flashEl = $('flash');
  function takePhoto() {
    let url = '';
    // 同一個 task 裡畫完馬上拷出來（畫面還沒被清掉，跟縮圖一樣）
    tools.hideWhile(() => { renderer.render(scene, camera); url = renderer.domElement.toDataURL('image/png'); });
    flashEl.classList.remove('go'); void flashEl.offsetWidth; flashEl.classList.add('go');
    Sound.play('photo');
    const d = new Date();
    photoImg.src = url; photoSave.href = url;
    photoSave.download = '沙灘照片-' + d.getFullYear() + two(d.getMonth() + 1) + two(d.getDate()) + '-' + two(d.getHours()) + two(d.getMinutes()) + two(d.getSeconds()) + '.png';
    photoEl.classList.add('show');
  }
  $('btnPhoto').addEventListener('click', takePhoto);
  $('photoClose').addEventListener('click', () => photoEl.classList.remove('show'));

  /* ---------- 海浪（見 D029）：按「叫浪來」來一道浪；浪還在的時候按鈕按不了 ---------- */
  const waveBtn = $('btnWave');
  let waveTold = false;
  function callWave() {
    if (world.wave) return;
    remember();                                  // 浪沖壞了，按「上一步」拿得回來
    sim.startWave(world, 5 + Math.random() * 2); // 海面漲 5～7 格：照地形算大約打到離海 18～28 格的地方
    Sound.play('wave');
    waveBtn.disabled = true;
    if (!waveTold) { toast('浪來了！在靠海的濕沙上蓋城堡、挖護城河，看擋不擋得住', 4.5); waveTold = true; }
  }
  waveBtn.addEventListener('click', callWave);
  /* 浪過了：說一下帶來了什麼、沖走了什麼（D039） */
  function tellWash() {
    const r = props.takeWash();
    if (r.came && r.lost) toast('浪帶來了 ' + r.came + ' 個貝殼、海星，也沖走了 ' + r.lost + ' 個小東西！', 3.5);
    else if (r.came) toast('浪帶來了 ' + r.came + ' 個貝殼、海星！用小手撿起來裝飾城堡吧', 3.5);
    else if (r.lost) toast('有 ' + r.lost + ' 個小東西被浪沖走了（小石頭比較重，沖不走）', 3.5);
  }
  /* 說明卡：一開始就打開 */
  const card = $('card');
  card.querySelectorAll('[data-icon]').forEach(img => { img.src = tools.icons[img.dataset.icon]; });
  $('btnHelp').addEventListener('click', () => card.classList.add('show'));
  $('start').addEventListener('click', () => card.classList.remove('show'));
  card.classList.add('show');

  $('ver').textContent = 'v' + VERSION;
  addEventListener('resize', () => {
    renderer.setSize(innerWidth, innerHeight, false);
    camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
  });

  /* ---------- 主迴圈 ---------- */
  const stats = { fps: 0, simMs: 0, meshMs: 0, steps: 0, awake: 0, bootMeshMs };
  const debugEl = /[?&]debug/.test(location.search) ? $('debug') : null;
  if (debugEl) debugEl.hidden = false;
  let last = performance.now(), acc = 0, fpsAcc = 0, fpsN = 0;
  function frame(now) {
    requestAnimationFrame(frame);
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    clock += dt;
    if (hold.l || keys.KeyQ) turn(1.4 * dt); if (hold.r || keys.KeyE) turn(-1.4 * dt);
    if (hold.in) zoom(Math.exp(-1.2 * dt)); if (hold.out) zoom(Math.exp(1.2 * dt));
    const mx = (keys.KeyD ? 1 : 0) - (keys.KeyA ? 1 : 0), mz = (keys.KeyS ? 1 : 0) - (keys.KeyW ? 1 : 0);
    if (mx || mz) pan(mx, mz, dt);
    placeCamera(dt);

    acc += dt;
    let steps = 0;
    const t0 = performance.now();
    while (acc >= 1 / SIM_HZ && steps < 3) { stats.awake = sim.step(world); props.waveStep(cam.target.x + NX / 2); acc -= 1 / SIM_HZ; steps++; }
    if (steps === 3) acc = 0;
    const t1 = performance.now();
    rebuildDirty();
    const t2 = performance.now();
    stats.simMs = stats.simMs * 0.9 + (t1 - t0) * 0.1;
    stats.meshMs = stats.meshMs * 0.9 + (t2 - t1) * 0.1;
    stats.steps += steps;

    checkTunnel();

    castPointer();
    ptr.toolScale = Math.max(0.55, Math.min(1.15, cam.r / 170));      // 工具跟著相機遠近縮放
    tools.update(dt, ptr);
    props.update(dt);
    const seaLv = sim.waveLevel(world);
    look.setSeaLevel(seaLv);
    look.setSeaMask(!!world.wave, seaLv);                     // 浪水跟網格外的海用同一支 shader 畫（D032）
    if (seaLv > look.wetUpTo + 0.1) look.setWetUpTo(seaLv);   // 網格外的沙也照浪打到的高度變濕（D029）
    if (waveBtn.disabled && !world.wave) { waveBtn.disabled = false; tellWash(); }
    crabs.update(dt, { level: seaLv, threat: ptr.down && ptr.hit && ptr.hit.inGrid ? ptr.hit : null });
    Sound.loop(tools.state.flow);
    ptr.pressed = false;
    updateBadges();
    look.update(clock);
    if (toastTimer > 0) { toastTimer -= dt; if (toastTimer <= 0) toastEl.classList.remove('show'); }

    renderer.render(scene, camera);
    fpsAcc += dt; fpsN++;
    if (fpsAcc > 0.5) {
      stats.fps = fpsN / fpsAcc; fpsAcc = 0; fpsN = 0;
      if (debugEl) debugEl.textContent = 'fps ' + stats.fps.toFixed(0) + '  模擬 ' + stats.simMs.toFixed(2) + 'ms  網格 ' + stats.meshMs.toFixed(2) +
        'ms  醒著 ' + stats.awake + ' 區塊  draw ' + renderer.info.render.calls;
    }
  }
  function updateBadges() {
    const st = tools.state;
    const m = toolBtn.bucket.querySelector('.meter > i');
    m.style.height = (100 * st.water / tools.BUCKET_CAP).toFixed(0) + '%';
    toolBtn.shovel.classList.toggle('loaded', st.load.mass > 0);
    toolBtn.sieve.classList.toggle('loaded', st.sieve.mass > 0);
    toolBtn.big.classList.toggle('loaded', st.big.mass > 0);
  }
  requestAnimationFrame(frame);

  /* ---------- 給測試用的把手（e2e、探針） ---------- */
  const v = new THREE.Vector3();
  window.__sand = {
    version: VERSION, world, sim, tools, camera, stats, scene, renderer, cam,
    pickTool, pickMold, pickDeco, hist, undo, props, crabs, look,
    /* 相機轉到某個角度、看網格的某一點（探針、截圖用） */
    setCam(theta, phi, r, tx, tz) {
      cam.goal.theta = theta; cam.goal.phi = phi; cam.goal.r = r;
      if (tx != null) cam.target.set(tx - NX / 2, cam.target.y, tz - NZ / 2);
    },
    /* 畫出來的水：水網格裡「附近有水」（會畫出來）的頂點有幾個 */
    meshStats() {
      let waterVisible = 0, sandChunks = 0;
      for (const m of waterMeshes) if (m && m.visible) { const a = m.geometry.attributes.aWet.array; for (let k = 0; k < a.length; k++) if (a[k] >= 0.08) waterVisible++; }
      for (const m of sandMeshes) if (m && m.visible) sandChunks++;
      return { waterVisible, sandChunks };
    },
    /* 網格座標 → 螢幕座標（CSS px），e2e 拿來用真的滑鼠點 */
    screenOf(gx, gy, gz) {
      v.set(gx - NX / 2, gy, gz - NZ / 2).project(camera);
      return { x: (v.x + 1) / 2 * innerWidth, y: (1 - v.y) / 2 * innerHeight };
    },
    ready: true,
  };
}

function showError(s) {
  const e = document.getElementById('err');
  e.textContent = s; e.hidden = false;
}

addEventListener('error', (e) => { if (!window.__sand) showError('開場出錯了：' + (e.message || e)); });
boot();
})();
