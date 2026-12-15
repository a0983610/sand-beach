/* ============================================================
   tools.js — 玩沙工具：Q 版的樣子、動畫、粒子，按下去叫 sim.js 改格子（見 開發筆記 D015、D018、D019、D020；小東西 D027）
   classic script，掛在 window.Tools。工具的座標系：+Y 朝上（握把）、-Y 是尖端、+Z 朝玩家
   ============================================================ */
(function () {
'use strict';

const OUTLINE = 0x6b4426;        // 描邊用暖暖的深咖啡（Q 版的線）
const TS = 1.5;                  // 鏟子、手、水桶放大幾倍（Q 版大大的；模具不放大，要跟壓出來的沙一樣大）
const SHOVEL_R = 4.3;            // 一鏟挖多大
const BIG_R = 6.2;               // 大鏟子一鏟挖多大：沙量約小鏟子的 3 倍（見 開發筆記 D035）
const BIG_K = 1.45;              // 大鏟子的模型比小鏟子大幾倍
/* 小鏟子、大鏟子共用一套操作，差在挖多大、模型多大、沙裝在哪 */
const SHOVELS = { shovel: { r: SHOVEL_R, k: 1, load: 'load' }, big: { r: BIG_R, k: BIG_K, load: 'big' } };
const BUCKET_CAP = 255 * 110;    // 水桶裝多少水
const POUR_PER_SEC = 255 * 85;   // 一秒倒多少（照時間算，不管一秒幾幀都一樣）
const SIEVE_DIG_R = 4.0;         // 篩子舀一次多大
const SIEVE_R = 5.5;             // 篩子灑沙的範圍（半徑）
const SIFT_PER_SEC = 255 * 70;   // 篩子一秒灑多少
const HOSE_PER_SEC = 255 * 110;  // 水管一秒噴多少（水用不完）
/* 壓模具的動畫（秒，見 開發筆記 D040）：翻過來 → 扣到地上 → 小手拍兩下 → 提起來（這時候沙灘才真的多出沙） */
const STAMP = { flip: 0.36, slam: 0.46, pat: 0.82, dur: 1.36 };

const easeOut = t => 1 - (1 - t) * (1 - t);
const easeIn = t => t * t;
const smooth = t => t * t * (3 - 2 * t);
const clamp01 = t => t < 0 ? 0 : t > 1 ? 1 : t;

function outlineMat(thick) {
  const m = new THREE.MeshBasicMaterial({ color: OUTLINE, side: THREE.BackSide });
  m.onBeforeCompile = sh => {
    sh.vertexShader = sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed += normalize(normal) * ' + thick.toFixed(3) + ';');
  };
  // three 預設拿 onBeforeCompile 的原始碼當快取鍵；粗細在閉包裡，不分開的話兩種粗細會共用同一支程式
  m.customProgramCacheKey = () => 'outline' + thick;
  return m;
}
const OUT_THIN = outlineMat(0.16), OUT = outlineMat(0.24);
function part(geo, mat, outline) {
  const m = new THREE.Mesh(geo, mat);
  m.castShadow = true;
  if (outline !== false) { const o = new THREE.Mesh(geo, outline || OUT); m.add(o); }
  return m;
}
const plastic = (c, r) => new THREE.MeshStandardMaterial({ color: c, roughness: r != null ? r : 0.32, metalness: 0 });

/* ---------- 小鏟子 ---------- */
function makeShovel(big) {
  const g = new THREE.Group();
  // 大鏟子：藍色的鏟面、綠色的柄，整支放大 BIG_K 倍（D035）
  const yellow = plastic(big ? 0x6fd64f : 0xffcf33), red = plastic(big ? 0x43b0ff : 0xff5a5f);
  const handle = part(new THREE.CapsuleGeometry(0.8, 8.5, 6, 14), yellow); handle.position.y = 7.6;
  const grip = part(new THREE.TorusGeometry(1.55, 0.6, 10, 24), yellow); grip.position.y = 13.4;
  const neck = part(new THREE.CylinderGeometry(0.95, 1.4, 2.2, 14), red); neck.position.y = 2.7;
  const dish = new THREE.SphereGeometry(3.4, 28, 14, 0, Math.PI * 2, 0, 1.2);
  dish.scale(1, 0.45, 1.3);
  dish.rotateX(-Math.PI / 2);
  const blade = part(dish, new THREE.MeshStandardMaterial({ color: big ? 0x43b0ff : 0xff5a5f, roughness: 0.32, side: THREE.DoubleSide }), OUT_THIN);
  blade.position.set(0, -0.6, 0.2);
  const load = new THREE.Mesh(new THREE.SphereGeometry(2.7, 18, 12), new THREE.MeshStandardMaterial({ color: 0xe8c48a, roughness: 1 }));
  load.scale.set(1, 1.05, 0.55); load.position.set(0, -0.8, 0.9); load.castShadow = true;
  load.visible = false;
  g.add(handle, grip, neck, blade, load);
  if (big) {
    // 鏟面上一顆白色的小星星貼紙，跟小鏟子分得出來
    const star = new THREE.Mesh(new THREE.CircleGeometry(0.75, 5), plastic(0xffffff, 0.5)); star.position.set(0, -0.2, 2.35); star.rotation.set(-0.35, 0, Math.PI / 2);
    g.add(star);
    g.scale.setScalar(BIG_K);
  }
  g.userData = { load };
  return g;
}
/* ---------- 水道鏟：寬寬的鏟片橫在柄的底下，像小鋤頭（D035）。鏟片寬＝挖出來的溝寬，所以不跟著相機縮放 ---------- */
function makeTrench(tr) {
  const g = new THREE.Group();
  const teal = plastic(0x2fc2a0), orange = plastic(0xff9f43);
  const wd = tr.half * 2.2 / TS;
  // 一片弧形的鏟片，凹的那面朝前（-Z）；高約 4.4、寬跟溝一樣
  const blade = part(new THREE.CylinderGeometry(3.2, 3.2, wd, 24, 1, true, -0.75, 1.5), new THREE.MeshStandardMaterial({ color: 0x2fc2a0, roughness: 0.32, side: THREE.DoubleSide }), OUT_THIN);
  blade.rotation.z = Math.PI / 2; blade.position.set(0, 0.4, -2.75);
  const neck = part(new THREE.CylinderGeometry(0.55, 0.85, 1.8, 12), teal); neck.position.set(0, 2.6, 0.25);
  const handle = part(new THREE.CapsuleGeometry(0.62, 7, 6, 12), orange); handle.position.y = 7.0;
  const knob = part(new THREE.SphereGeometry(1.0, 16, 12), plastic(0xffffff, 0.5), OUT_THIN); knob.position.y = 11.4;
  // 鏟片背面一道藍色的水波紋（看得出是挖水道的）
  const wave = part(new THREE.TorusGeometry(1.1, 0.22, 6, 16, Math.PI), plastic(0x43b0ff), false); wave.position.set(0, 0.5, 0.48);
  g.add(blade, neck, handle, knob, wave);
  g.userData = { tip: 1.8 };                   // 鏟片的底在原點下面多遠
  return g;
}
/* ---------- 小手（肉肉的） ---------- */
function makeHand() {
  const g = new THREE.Group();
  const skin = plastic(0xffcca4, 0.55), sleeve = plastic(0x6cc4ff), cuffW = plastic(0xffffff, 0.5);
  const palm = part(new THREE.SphereGeometry(3, 26, 16), skin); palm.scale.set(1.15, 0.55, 1.25);
  g.add(palm);
  const fing = new THREE.CapsuleGeometry(0.8, 2.1, 6, 12);
  const fingers = [];
  [-1.95, -0.65, 0.65, 1.95].forEach((x, k) => {
    const f = part(fing, skin);
    f.rotation.x = Math.PI / 2 + 0.18;
    f.position.set(x, -0.15, 3.7 + (k === 1 || k === 2 ? 0.35 : 0));
    g.add(f); fingers.push(f);
  });
  const thumb = part(fing, skin);
  thumb.rotation.set(Math.PI / 2, 0, -0.9); thumb.position.set(3.4, 0, 0.6);
  g.add(thumb);
  const cuff = part(new THREE.CylinderGeometry(2.0, 2.2, 2.2, 20), sleeve); cuff.rotation.x = Math.PI / 2; cuff.position.set(0, 0.25, -4.1);
  const ring = part(new THREE.TorusGeometry(2.05, 0.42, 10, 24), cuffW, OUT_THIN); ring.position.set(0, 0.25, -3.0);
  g.add(cuff, ring);
  /* 抓東西的時候手指往下彎（c：0 張開～1 抓緊，見 D034） */
  g.userData = {
    curl(c) {
      fingers.forEach((f, k) => { f.rotation.x = Math.PI / 2 + 0.18 + c * 1.05; f.position.y = -0.15 - c * 1.3; f.position.z = 3.7 + (k === 1 || k === 2 ? 0.35 : 0) - c * 0.9; });
      thumb.rotation.z = -0.9 + c * 0.7; thumb.position.y = -c * 1.0;
    },
  };
  return g;
}
/* ---------- 小水桶 ---------- */
function makeBucket(waterMat) {
  const g = new THREE.Group();
  const blue = new THREE.MeshStandardMaterial({ color: 0x43b0ff, roughness: 0.3, side: THREE.DoubleSide });
  const body = part(new THREE.CylinderGeometry(4.4, 3.4, 6.5, 30, 1, true), blue);
  const bottom = new THREE.Mesh(new THREE.CircleGeometry(3.4, 30), blue); bottom.rotation.x = Math.PI / 2; bottom.position.y = -3.25;
  const rim = part(new THREE.TorusGeometry(4.4, 0.45, 10, 30), plastic(0x8fd4ff), OUT_THIN); rim.rotation.x = Math.PI / 2; rim.position.y = 3.25;
  const band = part(new THREE.TorusGeometry(3.95, 0.25, 8, 30), plastic(0xffffff, 0.5), false); band.rotation.x = Math.PI / 2; band.position.y = 0.4;
  const handle = part(new THREE.TorusGeometry(4.6, 0.32, 8, 26, Math.PI), plastic(0xffcf33), OUT_THIN); handle.position.y = 3.25;
  const water = new THREE.Mesh(new THREE.CircleGeometry(1, 30), waterMat); water.rotation.x = -Math.PI / 2;
  g.add(body, bottom, rim, band, handle, water);
  // 小貼紙：一隻小魚
  const fish = new THREE.Mesh(new THREE.CircleGeometry(1.1, 16), plastic(0xffd23f, 0.5)); fish.scale.set(1.3, 0.8, 1); fish.position.set(0, 0.6, 4.08);
  fish.rotation.x = 0.15;                      // 桶壁往上張開，貼紙跟著朝下一點
  g.add(fish);
  g.userData = { water };
  return g;
}
/* ---------- 耙子：耙齒的間距跟 sim.RAKE 一樣（耙出來的溝對得上齒），所以耙子不跟著相機縮放 ---------- */
function makeRake(rk) {
  const g = new THREE.Group();
  const green = plastic(0x6fd64f), orange = plastic(0xff9f43);
  const gap = rk.gap / TS, n = rk.tines;
  const head = part(new THREE.CapsuleGeometry(0.75, (n - 1) * gap + 0.4, 6, 14), green);
  head.rotation.z = Math.PI / 2; head.position.y = 0.95;
  g.add(head);
  const tine = new THREE.CapsuleGeometry(0.42, 1.5, 4, 10);
  for (let k = 0; k < n; k++) { const t = part(tine, green, OUT_THIN); t.position.set((k - (n - 1) / 2) * gap, -0.5, 0); g.add(t); }
  const neck = part(new THREE.CylinderGeometry(0.65, 1.05, 1.6, 14), green); neck.position.y = 2.3;
  const handle = part(new THREE.CapsuleGeometry(0.62, 11, 6, 12), orange); handle.position.y = 9.2;
  const knob = part(new THREE.SphereGeometry(1.0, 16, 12), plastic(0xffffff, 0.5), OUT_THIN); knob.position.y = 15.6;
  g.add(neck, handle, knob);
  g.userData = { tip: 1.67 };                   // 齒尖在原點下面多遠（放在沙面上用）
  return g;
}
/* ---------- 篩子：粉紅的圈＋白色網子，裝了沙看得到 ---------- */
function gridTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const x = c.getContext('2d');
  x.strokeStyle = '#fff'; x.lineWidth = 5;
  for (let k = 8; k < 128; k += 16) { x.beginPath(); x.moveTo(k, 0); x.lineTo(k, 128); x.moveTo(0, k); x.lineTo(128, k); x.stroke(); }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(1.5, 1.5);
  return t;
}
function makeSieve() {
  const g = new THREE.Group();
  const pink = new THREE.MeshStandardMaterial({ color: 0xff7eb6, roughness: 0.32, side: THREE.DoubleSide });
  const wall = part(new THREE.CylinderGeometry(4.3, 4.0, 2.2, 32, 1, true), pink);
  const rim = part(new THREE.TorusGeometry(4.3, 0.5, 10, 32), plastic(0xffb0d4), OUT_THIN); rim.rotation.x = Math.PI / 2; rim.position.y = 1.1;
  const net = new THREE.Mesh(new THREE.CircleGeometry(4.0, 32), new THREE.MeshStandardMaterial({ color: 0xffffff, map: gridTexture(), transparent: true, alphaTest: 0.3, side: THREE.DoubleSide, roughness: 0.6 }));
  net.rotation.x = -Math.PI / 2; net.position.y = -1.0;
  const ear = new THREE.TorusGeometry(1.0, 0.35, 8, 16, Math.PI);
  const e1 = part(ear, pink, OUT_THIN); e1.rotation.set(Math.PI / 2, 0, -Math.PI / 2); e1.position.set(4.3, 0.6, 0);
  const e2 = part(ear, pink, OUT_THIN); e2.rotation.set(Math.PI / 2, 0, Math.PI / 2); e2.position.set(-4.3, 0.6, 0);
  const load = new THREE.Mesh(new THREE.SphereGeometry(3.7, 22, 10, 0, Math.PI * 2, 0, Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0xe8c48a, roughness: 1 }));
  load.position.y = -0.95; load.visible = false;
  const star = new THREE.Mesh(new THREE.CircleGeometry(0.8, 5), plastic(0xffd23f, 0.5)); star.position.set(0, 0, 4.17); star.rotation.z = Math.PI / 2;
  g.add(wall, rim, net, e1, e2, load, star);
  g.userData = { load };
  return g;
}
/* ---------- 水管：噴頭的出水口在原點、往 -Y 噴，後面拖一段捲捲的水管 ---------- */
function makeHose() {
  const g = new THREE.Group();
  const yellow = plastic(0xffcf33), red = plastic(0xff5a5f);
  const tip = part(new THREE.CylinderGeometry(0.8, 0.6, 1.3, 16), red); tip.position.y = 0.65;
  const barrel = part(new THREE.CylinderGeometry(0.95, 0.85, 5, 18), yellow); barrel.position.y = 3.8;
  const ring = part(new THREE.TorusGeometry(0.98, 0.3, 8, 18), red, OUT_THIN); ring.rotation.x = Math.PI / 2; ring.position.y = 1.5;
  const grip = part(new THREE.CapsuleGeometry(0.8, 3.0, 6, 12), yellow); grip.position.set(0, 6.4, 1.7); grip.rotation.x = 1.0;
  const trig = part(new THREE.CapsuleGeometry(0.3, 1.2, 4, 8), red, OUT_THIN); trig.position.set(0, 4.9, 1.7); trig.rotation.x = 0.6;
  // 水管從握把尾巴出來，捲兩圈半往外拖
  const p0 = new THREE.Vector3(0, 7.6, 3.6), D = new THREE.Vector3(0.75, 0.45, 0.5).normalize();
  const U = new THREE.Vector3(0, 1, 0).cross(D).normalize(), V = D.clone().cross(U);
  const pts = [];
  for (let k = 0; k <= 60; k++) {
    const t = k / 60, a = t * Math.PI * 5, rr = 1.7 * Math.min(1, t * 5);
    pts.push(p0.clone().addScaledVector(D, t * 9).addScaledVector(U, Math.cos(a) * rr - rr).addScaledVector(V, Math.sin(a) * rr));
  }
  const tube = part(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 180, 0.5, 8, false), plastic(0x2fc2a0), OUT_THIN);
  g.add(tip, barrel, ring, grip, trig, tube);
  return g;
}

/* ---------- 模具：用 sim 的造型距離做網格（跟壓出來的沙一模一樣），塑膠版＋沙子預覽＋裝在裡面的沙 ----------
   顏色、濕度照 stamp 壓出來的沙（235）算，裝在模具裡的那塊沙跟壓出來的看起來才一樣（D040） */
function moldGeometry(sim, mold) {
  const w = sim.createWorld({ nx: 32, ny: 32, nz: 32, flat: true, base: -10 });
  for (let y = 0; y < 32; y++) for (let z = 0; z < 32; z++) for (let x = 0; x < 32; x++) {
    const sd = mold.sd(x - 16, y, z - 16);
    const f = Math.max(0, Math.min(1, 0.5 - sd));
    const i = (y * 32 + z) * 32 + x;
    w.D[i] = Math.round(f * 255); w.W[i] = 235; w.F[i] = 235;
  }
  const zero = { sampleD: () => 0, sampleW: () => 0 };
  const m = SandMesher.createMesher(w);
  const parts = [];
  for (let cy = 0; cy < 2; cy++) for (let cz = 0; cz < 2; cz++) for (let cx = 0; cx < 2; cx++) {
    const r = SandMesher.meshChunk(m, w, zero, cx, cy, cz, 'sand');
    if (r) parts.push(r);
  }
  let nv = 0, ni = 0;
  for (const p of parts) { nv += p.nv; ni += p.ni; }
  const pos = new Float32Array(nv * 3), nrm = new Float32Array(nv * 3), col = new Float32Array(nv * 3), wet = new Float32Array(nv), idx = new Uint32Array(ni);
  let ov = 0, oi = 0;
  for (const p of parts) {
    pos.set(p.pos, ov * 3); nrm.set(p.nrm, ov * 3); col.set(p.col, ov * 3); wet.set(p.wet, ov);
    for (let k = 0; k < p.ni; k++) idx[oi + k] = p.idx[k] + ov;
    ov += p.nv; oi += p.ni;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('aWet', new THREE.BufferAttribute(wet, 1));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  return g;
}
/* 塑膠殼（D040）：沿法線往外推 SHELL 格包住沙（整個放大的話，城牆的城垛凹進去的地方沙會露出來），
   把造型的底面拿掉，開口朝上的時候看得到裡面的沙；開口那一圈另外回傳一條曲線，做成圓圓的邊
   （網格一格一格的，直接拿掉底面的話開口會一鋸一鋸） */
const SHELL = 0.45;
function openBottom(geo) {
  const g = new THREE.BufferGeometry(), p = geo.attributes.position.clone(), n = geo.attributes.normal, ix = geo.index.array, out = [], next = new Map();
  for (let i = 0; i < p.count; i++) p.setXYZ(i, p.getX(i) + n.getX(i) * SHELL, p.getY(i) + n.getY(i) * SHELL, p.getZ(i) + n.getZ(i) * SHELL);
  g.setAttribute('position', p); g.setAttribute('normal', n);
  // 區塊接縫上同一個位置有兩個頂點，用位置當鍵才連得成一圈
  const key = i => p.getX(i).toFixed(2) + ',' + p.getY(i).toFixed(2) + ',' + p.getZ(i).toFixed(2), bottom = i => p.getY(i) < 0.4 && n.getY(i) < -0.85;
  for (let k = 0; k < ix.length; k += 3) {
    const t = [ix[k], ix[k + 1], ix[k + 2]];
    if (t.some(bottom)) continue;
    out.push(...t);
    for (let e = 0; e < 3; e++) {                       // 只有一邊有三角形的邊＝開口
      const a = key(t[e]), b = key(t[(e + 1) % 3]);
      if (next.get(b + '|' + a)) next.delete(b + '|' + a); else next.set(a + '|' + b, [a, b]);
    }
  }
  g.setIndex(out);
  const to = new Map([...next.values()]), loop = [];
  for (let at = to.keys().next().value, k = 0; at && k < to.size; k++) { loop.push(new THREE.Vector3(...at.split(',').map(Number))); at = to.get(at); }
  for (let r = 0; r < 2; r++) loop.forEach((v, k) => v.lerp(loop[(k + 1) % loop.length].clone().add(loop[(k + loop.length - 1) % loop.length]).multiplyScalar(0.5), 0.5));
  for (const v of loop) v.y = -0.25;
  return { geo: g, rim: new THREE.CatmullRomCurve3(loop, true) };
}
const MOLD_COLOR = { tower: 0xff9f43, wall: 0xa66cff, star: 0xffd23f, shell: 0xff7eb6 };
function makeMold(geo, id, sandMat) {
  const g = new THREE.Group();
  const open = openBottom(geo), mat = new THREE.MeshStandardMaterial({ color: MOLD_COLOR[id], roughness: 0.28, side: THREE.DoubleSide });
  const body = part(open.geo, mat, OUT_THIN);
  body.add(part(new THREE.TubeGeometry(open.rim, 160, 0.55, 8, true), mat, OUT_THIN));
  const fill = new THREE.Mesh(geo, sandMat);     // 裝在裡面的沙：只從開口看得到
  g.add(body, fill);
  g.userData = { fill };
  return g;
}

/* ---------- 粒子：沙粒、水滴（圓點）、亮晶晶（星星，相加混色） ---------- */
function dotTexture(star) {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const x = c.getContext('2d');
  if (star) {
    const gr = x.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.25, 'rgba(255,250,220,0.9)'); gr.addColorStop(1, 'rgba(255,240,180,0)');
    x.fillStyle = gr; x.fillRect(0, 0, 64, 64);
    x.fillStyle = 'rgba(255,255,255,0.95)';
    x.beginPath(); x.moveTo(32, 2); x.lineTo(36, 28); x.lineTo(62, 32); x.lineTo(36, 36); x.lineTo(32, 62); x.lineTo(28, 36); x.lineTo(2, 32); x.lineTo(28, 28); x.closePath(); x.fill();
  } else {
    x.fillStyle = '#fff'; x.beginPath(); x.arc(32, 32, 28, 0, Math.PI * 2); x.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
function makeParticles(scene, max, star) {
  const pos = new Float32Array(max * 3), col = new Float32Array(max * 3), vel = new Float32Array(max * 3), life = new Float32Array(max), grav = new Float32Array(max);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const mat = new THREE.PointsMaterial({
    size: star ? 3.2 : 1.1, vertexColors: true, map: dotTexture(star), transparent: true, depthWrite: false,
    alphaTest: star ? 0 : 0.4, blending: star ? THREE.AdditiveBlending : THREE.NormalBlending, sizeAttenuation: true,
  });
  const pts = new THREE.Points(geo, mat);
  pts.frustumCulled = false;
  scene.add(pts);
  let next = 0;
  for (let i = 0; i < max; i++) pos[i * 3 + 1] = -999;
  const tmp = new THREE.Color();
  return {
    emit(x, y, z, n, color, speed, up, g, spread) {
      tmp.set(color);
      for (let k = 0; k < n; k++) {
        const i = next; next = (next + 1) % max;
        pos[i * 3] = x + (Math.random() - 0.5) * (spread || 1); pos[i * 3 + 1] = y; pos[i * 3 + 2] = z + (Math.random() - 0.5) * (spread || 1);
        const a = Math.random() * Math.PI * 2, s = speed * (0.4 + Math.random() * 0.6);
        vel[i * 3] = Math.cos(a) * s; vel[i * 3 + 1] = up * (0.6 + Math.random() * 0.6); vel[i * 3 + 2] = Math.sin(a) * s;
        const v = 0.85 + Math.random() * 0.3;
        col[i * 3] = tmp.r * v; col[i * 3 + 1] = tmp.g * v; col[i * 3 + 2] = tmp.b * v;
        life[i] = star ? 0.6 + Math.random() * 0.5 : 0.7 + Math.random() * 0.6;
        grav[i] = g;
      }
    },
    update(dt) {
      for (let i = 0; i < max; i++) {
        if (life[i] <= 0) continue;
        life[i] -= dt;
        if (life[i] <= 0) { pos[i * 3 + 1] = -999; continue; }
        vel[i * 3 + 1] -= grav[i] * dt;
        pos[i * 3] += vel[i * 3] * dt; pos[i * 3 + 1] += vel[i * 3 + 1] * dt; pos[i * 3 + 2] += vel[i * 3 + 2] * dt;
        if (star) { const f = Math.min(1, life[i] * 2); col[i * 3] *= 0.985 + 0.015 * f; col[i * 3 + 1] *= 0.985 + 0.015 * f; col[i * 3 + 2] *= 0.985 + 0.015 * f; }
      }
      geo.attributes.position.needsUpdate = true;
      geo.attributes.color.needsUpdate = true;
    },
  };
}

/* ---------- 工具的圖示：用同一個模型拍一張（跟場景裡長得一樣） ---------- */
function renderIcons(items) {
  const r = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  r.setSize(160, 160, false);
  r.toneMapping = THREE.ACESFilmicToneMapping;
  r.toneMappingExposure = 1.1;
  const sc = new THREE.Scene();
  sc.add(new THREE.HemisphereLight(0xffffff, 0xf3d9a4, 1.6));
  const dl = new THREE.DirectionalLight(0xffffff, 2.2); dl.position.set(-3, 6, 8); sc.add(dl);
  const cam = new THREE.PerspectiveCamera(30, 1, 0.1, 200);
  const out = {};
  for (const it of items) {
    const o = it.obj;
    sc.add(o);
    o.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(o), c = box.getCenter(new THREE.Vector3()), s = box.getSize(new THREE.Vector3());
    const d = Math.max(s.x, s.y, s.z) * 2.05;
    const dir = (it.view || new THREE.Vector3(0.45, 0.55, 1)).clone().normalize();
    cam.position.copy(c).addScaledVector(dir, d);
    cam.lookAt(c);
    r.render(sc, cam);
    out[it.id] = r.domElement.toDataURL('image/png');
    sc.remove(o);
  }
  r.dispose();
  if (r.forceContextLoss) r.forceContextLoss();
  return out;
}

/* ============================================================ */
function create(ctx) {
  const { scene, world, sim, look } = ctx;
  const NX = world.NX, NZ = world.NZ;
  const toWorld = (v, gx, gy, gz) => v.set(gx - NX / 2, gy, gz - NZ / 2);
  const sandParts = makeParticles(scene, 1400, false);
  const sparkles = makeParticles(scene, 300, true);

  const bucketWaterMat = new THREE.MeshStandardMaterial({ color: 0x52c6ee, roughness: 0.1, transparent: true, opacity: 0.85, emissive: 0x0b4a6e, emissiveIntensity: 0.35 });
  const models = { shovel: makeShovel(false), hand: makeHand(), bucket: makeBucket(bucketWaterMat), rake: makeRake(sim.RAKE), sieve: makeSieve(), hose: makeHose(),
                   big: makeShovel(true), trench: makeTrench(sim.TRENCH) };
  const moldGeo = {}, molds = {};
  for (const id of Object.keys(sim.MOLDS)) { moldGeo[id] = moldGeometry(sim, sim.MOLDS[id]); molds[id] = makeMold(moldGeo[id], id, look.sandMat); }

  /* 圖示（先拍，拍完才放進場景） */
  const iconItems = [
    { id: 'shovel', obj: models.shovel, view: new THREE.Vector3(0.6, 0.15, 1) },
    { id: 'hand', obj: models.hand, view: new THREE.Vector3(0.3, 1, 0.5) },
    { id: 'bucket', obj: models.bucket, view: new THREE.Vector3(0.2, 0.5, 1) },
    { id: 'rake', obj: models.rake, view: new THREE.Vector3(0.25, 0.35, 1) },
    { id: 'sieve', obj: models.sieve, view: new THREE.Vector3(0.1, 0.9, 1) },
    { id: 'hose', obj: models.hose, view: new THREE.Vector3(1, 0.3, 0.45) },
    { id: 'big', obj: models.big, view: new THREE.Vector3(0.6, 0.15, 1) },
    { id: 'trench', obj: models.trench, view: new THREE.Vector3(0.55, 0.35, 1) },
  ];
  for (const id of Object.keys(molds)) iconItems.push({ id: 'mold-' + id, obj: molds[id], view: new THREE.Vector3(0.5, 0.75, 1) });
  for (const id of Object.keys(Props.KINDS)) iconItems.push({ id: 'deco-' + id, obj: Props.makeModel(id, 0), view: new THREE.Vector3(0.35, id === 'flag' ? 0.35 : 1.1, 1) });
  models.shovel.userData.load.visible = true; models.sieve.userData.load.visible = true; models.big.userData.load.visible = true;
  const icons = renderIcons(iconItems);
  models.shovel.userData.load.visible = false; models.sieve.userData.load.visible = false; models.big.userData.load.visible = false;
  icons.mold = icons['mold-tower'];
  icons.deco = icons['deco-flag'];

  /* 每個工具外面包一層「手」：位置、朝向由這層決定，動畫改裡面那層 */
  const holders = {};
  for (const id of ['shovel', 'hand', 'bucket', 'mold', 'rake', 'sieve', 'hose', 'deco', 'big', 'trench']) {
    const h = new THREE.Group(); h.visible = false; scene.add(h); holders[id] = h;
    if (models[id]) { h.add(models[id]); h.scale.setScalar(TS); }
  }
  for (const id of Object.keys(molds)) { molds[id].visible = false; molds[id].position.y = -sim.MOLDS[id].h / 2; holders.mold.add(molds[id]); }   // 繞著模具中間翻（D040）

  /* 模具的沙子預覽（透明）＋地上的圈 */
  const ghostMat = new THREE.MeshStandardMaterial({ color: 0xf2d39a, transparent: true, opacity: 0.38, roughness: 1, depthWrite: false });
  const ghost = new THREE.Mesh(moldGeo.tower, ghostMat); ghost.visible = false; scene.add(ghost);
  /* 提起模具時套在沙堡外面的一層沙：被模具往上吸得長長的，再彈回來晃兩下（D040） */
  const jelly = new THREE.Mesh(moldGeo.tower, look.sandMat); jelly.visible = false; jelly.castShadow = jelly.receiveShadow = true; scene.add(jelly);
  const ringMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.7, depthWrite: false });
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.86, 1, 40), ringMat);
  ring.visible = false; ring.renderOrder = 3; scene.add(ring);

  /* 水桶倒水的水柱 */
  const streamMat = new THREE.MeshStandardMaterial({ color: 0x7fd8f7, transparent: true, opacity: 0.7, roughness: 0.1, emissive: 0x0b4a6e, emissiveIntensity: 0.3, depthWrite: false });
  const stream = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.85, 1, 12, 1, true), streamMat);
  stream.visible = false; scene.add(stream);
  /* 水管噴出去的水：一條拋物線，每幀照噴頭、目標重做 */
  const arc = new THREE.Mesh(new THREE.BufferGeometry(), streamMat);
  arc.visible = false; arc.frustumCulled = false; scene.add(arc);
  const arcCurve = new THREE.QuadraticBezierCurve3(new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3());

  const st = {
    tool: 'shovel', mold: 'tower', moldTurn: 0, moldFill: 0,   // moldFill：模具裡的沙裝到幾分滿（倒出來之後重新裝滿，D040）
    load: { mass: 0, wet: 0 },
    sieve: { mass: 0, wet: 0 },
    needRelease: false,         // 篩子剛舀完：放開滑鼠再按才開始灑（不然會灑回原地）
    rakeLast: null, rakeDir: new THREE.Vector3(0, 0, 1),
    water: BUCKET_CAP * 0.6,
    anim: null,                 // 正在播的動畫 { kind, t, dur, hit, ... }
    patCool: 0, bob: 0,
    lastHit: null,
    deco: 'flag', decoColor: 0, decoSpin: 0,   // 小東西：放哪一種、下一個什麼顏色、轉多少（見 D027）
    flow: null,                 // 這一幀在一直響的聲音：'water'／'rake'／'sift'（見 D025）
    rakeT: 0,                   // 耙子剛耙過多久還算「在耙」（滑鼠停住就不響）
    stroke: false,              // 這次按住已經記過「上一步」了（見 D026）
    big: { mass: 0, wet: 0 },   // 大鏟子裡的沙（D035）
    trLast: null, trDir: new THREE.Vector3(0, 0, 1), trT: 0,   // 水道鏟：上一個點、拖的方向、剛挖過多久還算「在挖」
    held: null, heldAt: null, heldY: 0,   // 小手抓著的：{ kind: 'prop'|'crab', ref }、拿到哪裡（網格座標）、跟著滑鼠走的那個水平面多高（見 D034）
  };
  const v1 = new THREE.Vector3(), v2 = new THREE.Vector3(), v3 = new THREE.Vector3(), vR = new THREE.Vector3(), vA = new THREE.Vector3();
  const Y = new THREE.Vector3(), Z = new THREE.Vector3(), X = new THREE.Vector3(), M4 = new THREE.Matrix4();

  /* 讓工具的 +Y 對齊 up、+Z 盡量朝 fwd */
  function orient(obj, up, fwd) {
    Y.copy(up).normalize();
    Z.copy(fwd).addScaledVector(Y, -fwd.dot(Y));
    if (Z.lengthSq() < 1e-6) Z.set(0, 0, 1).addScaledVector(Y, -Y.z);
    Z.normalize();
    X.crossVectors(Y, Z);
    M4.makeBasis(X, Y, Z);
    obj.quaternion.setFromRotationMatrix(M4);
  }
  const sandColor = 0xe9c891, wetSandColor = 0xc69d68, waterColor = 0x6fd0f5;

  function moldYaw(fwd) {
    // 預設讓造型正面朝玩家，再加上玩家轉的角度
    return Math.atan2(fwd.x, fwd.z) + st.moldTurn;
  }

  /* 這一下要改沙灘了：先叫 main 記下現在的樣子，「上一步」才回得來（見 D026）。
     點一下就做完的（挖、倒、壓模具…）每次都記；按住一直做的（拍、倒水、耙、灑）一次按住只記一次 */
  function begin(each) {
    if (st.stroke && !each) return;
    st.stroke = true;
    ctx.onBegin && ctx.onBegin();
  }

  function setTool(t) {
    letGo();
    st.tool = t;
    st.anim = null;
    for (const id in holders) holders[id].visible = false;
    ghost.visible = false; ring.visible = false; stream.visible = false; arc.visible = false; jelly.visible = false;
    st.rakeLast = null; st.trLast = null;
  }
  /* 小手放開抓著的東西（D034）：換工具、上一步、讀檔也會放開 */
  function letGo() {
    const h = st.held;
    if (!h) return;
    st.held = null;
    models.hand.userData.curl(0);
    if (h.kind === 'crab') ctx.crabs.release(h.ref);
    else if (ctx.props.items.includes(h.ref)) ctx.props.release(h.ref);
    ctx.onAction && ctx.onAction('drop', { kind: h.kind });
  }
  /* 抓著東西的每一幀：東西浮在滑鼠指到的沙面上方跟著走，手在它上面、手指彎著；放開滑鼠就放下去 */
  function carryHeld(dt, ptr) {
    const h = st.held, holder = holders.hand;
    if (h.kind === 'prop' && !ctx.props.items.includes(h.ref)) { st.held = null; models.hand.userData.curl(0); return; }   // 整平了
    // 東西跟著滑鼠走：滑鼠射線跟「抓起來那時的高度」的水平面求交點，東西一直在游標底下。
    // 不用射線打到的沙面：洞、水道很深的時候打到的是靠鏡頭那邊的洞緣，東西就停在洞緣上方放不進去（e2e 抓到的）
    const o = ptr.org, d = ptr.dir;
    if (ptr.inside && o && d.y < -0.05) {
      const t = (st.heldY - o.y) / d.y;
      st.heldAt = { x: Math.max(1, Math.min(world.NX - 2, o.x + d.x * t)), z: Math.max(1, Math.min(world.NZ - 2, o.z + d.z * t)) };
    }
    const p = st.heldAt, crab = h.kind === 'crab';
    const gy = ctx.crabs.heightAt(p.x, p.z) + (crab ? 5.5 : 4.5) + Math.sin(st.bob * 3) * 0.3;
    if (crab) ctx.crabs.carry(h.ref, p.x, gy, p.z); else ctx.props.carry(h.ref, p.x, gy, p.z);
    const ks = ptr.toolScale || 1, fwd = ptr.fwd;
    holder.visible = true;
    holder.scale.setScalar(TS * ks);
    orient(holder, UP, v3.set(-fwd.z * 0.85 - fwd.x * 0.5, 0, fwd.x * 0.85 - fwd.z * 0.5));
    holder.position.copy(toWorld(v1, p.x, gy + (crab ? 5.2 : 3.4) + 1.6 * ks, p.z));
    models.hand.rotation.x = 0.15; models.hand.scale.set(1, 1, 1);
    models.hand.userData.curl(1);
    ring.visible = false; ghost.visible = false;
    if (!ptr.down) letGo();
    hint(crab ? '小螃蟹在手上踢腳！拖到想放的地方，放開滑鼠（放進洞裡牠會躲起來）' : '拖到想放的地方，放開滑鼠');
  }
  /* ---------- 模具倒扣（見 開發筆記 D040）：裝滿沙、開口朝上拿在旁邊 → 翻過來扣下去 → 拍兩下 → 提起來 ---------- */
  const qM = new THREE.Quaternion(), vM = new THREE.Vector3();
  /* 翻到幾度、朝哪：先照 yaw 轉好，再繞著「朝玩家的水平軸」翻（turn 0＝倒扣、-PI＝開口朝上） */
  function moldPose(fwd, turn, yaw) { holders.mold.quaternion.setFromAxisAngle(vM.copy(fwd), turn).multiply(qM.setFromAxisAngle(UP, yaw)); }
  /* 拿在手上的位置：目標的右邊，不擋住要壓的地方 */
  function moldRest(out, p, fwd, h) { return out.set(p.x + fwd.z * 15, p.y + h / 2 + 5 + Math.sin(st.bob * 3) * 0.35, p.z - fwd.x * 15); }
  const MOLD_UP = -Math.PI + 0.2;                // 開口朝上，稍微往左歪（像要倒出來）
  function setMoldFill(k) {
    const f = molds[st.mold].userData.fill;
    f.visible = k > 0.02; f.scale.setScalar(Math.max(0.02, k));      // 從開口中間往外長滿（原點在開口），不會穿出殼
  }
  /* 沙灘真的多出沙：開始提起模具的那一刻（被模具和 jelly 蓋著，看不到突然冒出來）。
     不在扣到地上時就壓：小手拍的時候模具會變扁，沙會從上面穿出來 */
  function stampNow(a) {
    if (a.done) return;
    a.done = true;
    begin(true);
    a.added = sim.stamp(world, a.mold, a.hit.x, a.hit.y, a.hit.z, a.yaw);
  }
  function stampSound(a) { if (!a.told) { a.told = true; ctx.onAction && ctx.onAction('stamp', { added: a.added, mold: a.mold }); } }
  /* 動畫播到一半就換工具、換模具、按上一步：沙先壓好、動畫收掉（不然小朋友點了卻沒有壓出來） */
  function endStamp() {
    const a = st.anim;
    if (!a || a.kind !== 'stamp') return;
    stampNow(a); stampSound(a);
    st.anim = null; st.moldFill = 0;
    jelly.visible = false; holders.hand.visible = false;
  }
  function stampAnim(a, ptr) {
    const t = a.t, holder = holders.mold, m = molds[a.mold], h = sim.MOLDS[a.mold].h, base = a.p.y - 1;
    const hand = holders.hand, ks = ptr.toolScale || 1;
    ghost.visible = false;
    m.scale.setScalar(1); m.position.y = -h / 2;
    if (t < STAMP.flip) {
      // 翻過來：往左劃一道弧線，一邊轉半圈，開口的沙灑出來一點
      const k = smooth(t / STAMP.flip);
      moldRest(v1, a.p, a.fwd, h);
      holder.position.lerpVectors(v1, v2.set(a.p.x, base + h / 2 + 4.5, a.p.z), k); holder.position.y += Math.sin(k * Math.PI) * 5;
      moldPose(a.fwd, MOLD_UP * (1 - k), a.yaw);
      if (k > 0.35 && k < 0.8) sandParts.emit(holder.position.x, holder.position.y, holder.position.z, 2, wetSandColor, 4, 2, 45, 8);
    } else if (t < STAMP.slam) {
      const k = easeIn((t - STAMP.flip) / (STAMP.slam - STAMP.flip));
      holder.position.set(a.p.x, base + h / 2 + 4.5 * (1 - k), a.p.z);
      moldPose(a.fwd, 0, a.yaw);
    } else if (t < STAMP.pat) {
      if (!a.landed) { a.landed = true; dustRing(a, 40); thump(); }
      // 小手在上面拍兩下，模具跟著扁一下
      const u = (t - STAMP.slam) / (STAMP.pat - STAMP.slam), s = Math.pow(Math.abs(Math.sin(u * Math.PI * 2)), 2);
      m.scale.set(1 + s * 0.05, 1 - s * 0.1, 1 + s * 0.05);
      holder.position.set(a.p.x, base + h / 2, a.p.z);
      moldPose(a.fwd, 0, a.yaw + Math.sin(u * Math.PI * 4) * 0.03);
      m.position.y = -h / 2;
      const n = u > 0.75 ? 2 : u > 0.25 ? 1 : 0;
      if (n > (a.pats || 0)) { a.pats = n; dustRing(a, 12); thump(); }
      hand.visible = true;
      hand.scale.setScalar(TS * ks);
      orient(hand, UP, v3.set(-a.fwd.z * 0.85 - a.fwd.x * 0.5, 0, a.fwd.x * 0.85 - a.fwd.z * 0.5));
      hand.position.set(a.p.x, base + topOf(a.mold) * (1 - s * 0.1) + 1.7 * TS * ks + (1 - s) * 5, a.p.z);
      models.hand.rotation.x = 0.15; models.hand.scale.set(1 + s * 0.1, 1 - s * 0.15, 1 + s * 0.06); models.hand.userData.curl(0);
    } else {
      stampNow(a); hand.visible = false;
      if (!a.lift) { a.lift = true; setMoldFill(0); st.moldFill = 0; jelly.geometry = moldGeo[a.mold]; jelly.rotation.set(0, a.yaw, 0); jelly.position.set(a.p.x, base, a.p.z); }
      // 提起來：先黏住慢慢拔、沙被吸得長長的，「啵」一聲放開，模具翻回去拿在旁邊
      const u = clamp01((t - STAMP.pat) / (STAMP.dur - STAMP.pat)), POP = 0.28;
      const stick = Math.min(1, u / POP), free = clamp01((u - POP) / (1 - POP));
      const now = ptr.hit && ptr.hit.inGrid ? toWorld(v2, ptr.hit.x, ptr.hit.y, ptr.hit.z) : v2.copy(a.p);
      moldRest(v1, now, ptr.fwd, h);
      const go = smooth(clamp01((free - 0.3) / 0.7));                // 先往上離開沙堡，才往旁邊翻
      v3.set(a.p.x, base + h / 2 + easeIn(stick) * h * 0.14 + easeOut(clamp01(free / 0.5)) * (h + 3), a.p.z);
      holder.position.lerpVectors(v3, v1, go);
      let dy = moldYaw(ptr.fwd) - a.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      moldPose(ptr.fwd, MOLD_UP * go + (u < POP ? Math.sin(u * 70) * 0.03 : 0), a.yaw + dy * go);
      // 套在外面的那層沙永遠比裡面真的沙大一點，晃的時候才不會穿出來；晃完就收掉
      const q = u < POP ? easeIn(stick) * 0.14 : 0.14 * Math.exp(-free * 5) * Math.abs(Math.cos(free * 16));
      jelly.visible = u < 0.9; jelly.scale.set(1.012 - q * 0.04, 1.006 + q, 1.012 - q * 0.04);
      if (u >= POP) {
        if (!a.told) { stampSound(a); sparkles.emit(a.p.x, base + h * 0.7, a.p.z, 16, 0xfff3b0, 8, 7, 0, 10); }
        // 模具口邊上黏著的沙一粒一粒掉下來
        if (free < 0.45) crumbs(a, holder.position.y - h / 2);
        if (Math.random() < 0.4) sparkles.emit(a.p.x + (Math.random() - 0.5) * 14, base + Math.random() * h, a.p.z + (Math.random() - 0.5) * 14, 1, 0xfff3b0, 2, 3, 0, 1);
      }
    }
  }
  const thump = () => ctx.onAction && ctx.onAction('pat', null);
  /* 模具真的多高（造型的格子高 h 有的留了餘裕） */
  function topOf(id) { const g = moldGeo[id]; if (!g.boundingBox) g.computeBoundingBox(); return g.boundingBox.max.y + SHELL; }
  function dustRing(a, n) {
    for (let k = 0; k < n; k++) { const b = Math.random() * 6.283; sandParts.emit(a.p.x + Math.cos(b) * 8, a.p.y + 0.4, a.p.z + Math.sin(b) * 8, 1, wetSandColor, 8, 6, 40, 1.5); }
  }
  function crumbs(a, y) {
    for (let k = 0; k < 3; k++) { const b = Math.random() * 6.283; sandParts.emit(a.p.x + Math.cos(b) * 7, y, a.p.z + Math.sin(b) * 7, 1, wetSandColor, 1, -3, 45, 1); }
  }
  function setMold(id) {
    endStamp();
    st.mold = id;
    for (const k in molds) molds[k].visible = k === id;
    ghost.geometry = moldGeo[id];
  }
  setMold('tower');
  /* 小東西：手上拿的那一個（換種類、換顏色就重做一個） */
  let decoModel = null;
  function setDeco(id) {
    if (id) st.deco = id;
    if (decoModel) holders.deco.remove(decoModel);
    decoModel = Props.makeModel(st.deco, st.decoColor);
    holders.deco.add(decoModel);
  }
  setDeco('flag');
  const UP = new THREE.Vector3(0, 1, 0), qA = new THREE.Quaternion(), qB = new THREE.Quaternion();
  const decoYaw = fwd => Math.atan2(fwd.x, fwd.z) + st.decoSpin;

  /* ---------- 每一幀 ----------
     ptr: { hit（沙；網格座標）, hitW（含水、海）, down, pressed, released, fwd（水平朝玩家的方向）, camPos } */
  function update(dt, ptr) {
    sandParts.update(dt); sparkles.update(dt);
    st.bob += dt;
    st.patCool -= dt;
    const tool = st.tool;
    const holder = holders[tool];
    const hit = tool === 'bucket' || tool === 'hose' ? ptr.hitW : ptr.hit;
    const usable = hit && (hit.inGrid || (tool === 'bucket' && hit.kind === 'sea'));
    let msg = null;
    st.flow = null;
    st.rakeT -= dt;
    if (!ptr.down) { st.needRelease = false; st.stroke = false; }

    // 動畫中：照動畫走，不跟著滑鼠；這時候點的先記著，播完馬上接著做（小朋友會連點）
    if (st.anim) {
      if (ptr.pressed) st.queued = true;
      stepAnim(dt, ptr);
      return;
    }
    if (st.queued) { st.queued = false; ptr.pressed = true; }
    if (st.held) { carryHeld(dt, ptr); return; }

    if (!hit) { holder.visible = false; ghost.visible = false; ring.visible = false; stream.visible = false; arc.visible = false; st.rakeLast = null; return hint(); }
    holder.visible = true;
    // 工具跟著相機遠近縮放：拉近時不會大到擋住沙堡（模具、耙子不縮，要跟壓出來的沙、耙出來的溝一樣大）
    const ks = ptr.toolScale || 1;
    if (tool !== 'mold' && tool !== 'rake' && tool !== 'deco' && tool !== 'trench') holder.scale.setScalar(TS * ks);
    toWorld(v1, hit.x, hit.y, hit.z);
    const n = v2.set(hit.nx, hit.ny, hit.nz);
    const fwd = ptr.fwd;
    const right = vR.set(fwd.z, 0, -fwd.x);            // 畫面的右邊（水平）
    const bob = Math.sin(st.bob * 3) * 0.35;

    if (tool === 'shovel' || tool === 'big') {
      // 斜斜地拿：握把往右上、鏟面朝玩家，看得出是一支鏟子（大鏟子一樣拿法，只是大一號，D035）
      const S = SHOVELS[tool], md = models[tool], ld = st[S.load];
      const up = v3.copy(n).multiplyScalar(0.55).addScaledVector(fwd, 0.45).addScaledVector(right, 0.7);
      orient(holder, up, fwd);
      holder.position.copy(v1).addScaledVector(Y, 4.8 * S.k * TS * ks + bob);
      md.position.set(0, 0, 0); md.rotation.set(0, 0, 0);
      md.userData.load.visible = ld.mass > 0;
      if (ld.mass > 0) {
        const s = 0.55 + 0.45 * Math.min(1, ld.mass / (45000 * S.k * S.k * S.k));
        md.userData.load.scale.set(s, s * 1.05, s * 0.55);
        md.userData.load.material.color.set(ld.wet > 150 ? wetSandColor : sandColor);
      }
      ring.visible = usable;
      placeRing(v1, n, S.r * (ld.mass ? 1.1 : 1));
      if (ptr.pressed && usable) {
        if (ld.mass > 0) st.anim = { kind: 'dump', tool, t: 0, dur: 0.42, hit, n: n.clone(), p: v1.clone(), fwd: fwd.clone(), done: false };
        else st.anim = { kind: 'dig', tool, t: 0, dur: 0.46, hit, n: n.clone(), p: v1.clone(), fwd: fwd.clone(), done: false, dir: ptr.dir.clone() };
      }
    } else if (tool === 'trench') {
      // 水道鏟（D035）：按住拖過去，每走 0.7 格挖一段；跳太遠（滑過沙堡、滑出去）就從新的地方重來。
      // 溝底照滑鼠指到的沙面算（前面還沒挖的地方），所以上一個點的高度要在挖之前記下來
      const digging = ptr.down && usable;
      // 拖的時候不用射線打到的沙面：會被剛挖起來的堤擋住、或掉進溝裡，打到的點前後跳 2～4 格、高低跳 3 格，溝就一段一段橫著挖（e2e 抓到的）。
      // 改用射線跟「上一個點那個高度的水平面」的交點，高度再取那裡的沙面（前面還沒挖的地方），溝底才順著地形走
      let pt = hit;
      if (digging && st.trLast && ptr.org && ptr.dir.y < -0.05) {
        const t = (st.trLast.y - ptr.org.y) / ptr.dir.y, px = ptr.org.x + ptr.dir.x * t, pz = ptr.org.z + ptr.dir.z * t;
        if (px >= 0 && pz >= 0 && px <= world.NX - 1 && pz <= world.NZ - 1) {
          const x0 = Math.floor(px), z0 = Math.floor(pz), fx = px - x0, fz = pz - z0;
          const s = (a, b) => sim.surfaceY(world, Math.min(world.NX - 1, a), Math.min(world.NZ - 1, b));
          pt = { x: px, y: (s(x0, z0) * (1 - fx) + s(x0 + 1, z0) * fx) * (1 - fz) + (s(x0, z0 + 1) * (1 - fx) + s(x0 + 1, z0 + 1) * fx) * fz, z: pz };
          toWorld(v1, pt.x, pt.y, pt.z);
        }
      }
      if (digging && st.trLast) {
        const dx = pt.x - st.trLast.x, dz = pt.z - st.trLast.z, len = Math.hypot(dx, dz);
        if (len > 12) st.trLast = { x: pt.x, y: pt.y, z: pt.z };
        else if (len >= 0.7) {
          begin(false);
          st.trT = 0.15;
          const moved = sim.trench(world, st.trLast.x, st.trLast.z, pt.x, pt.z, st.trLast.y, pt.y);
          st.trDir.lerp(v3.set(dx / len, 0, dz / len), 0.5).normalize();
          st.trLast = { x: pt.x, y: pt.y, z: pt.z };
          if (moved) {
            // 沙往兩邊撥出去
            const sx = -st.trDir.z, sz = st.trDir.x, wet = 0xd8b07a;
            sandParts.emit(v1.x + sx * 4, v1.y + 0.8, v1.z + sz * 4, 3, wet, 4, 7, 40, 2);
            sandParts.emit(v1.x - sx * 4, v1.y + 0.8, v1.z - sz * 4, 3, wet, 4, 7, 40, 2);
          }
        }
      } else if (digging) st.trLast = { x: hit.x, y: hit.y, z: hit.z };
      else { st.trLast = null; st.trDir.lerp(fwd, Math.min(1, dt * 4)).normalize(); }
      st.trT -= dt;
      if (digging && st.trT > 0) st.flow = 'trench';
      // 鏟片橫在溝上、跟拖的方向垂直，柄往後斜（像拉著鋤頭往前挖）
      const d = st.trDir;
      const up = v3.copy(n).multiplyScalar(0.75).addScaledVector(d, -0.65).normalize();
      orient(holder, up, vA.copy(d).multiplyScalar(-1));
      holder.position.copy(v1).addScaledVector(Y, models.trench.userData.tip * TS + (digging ? 0 : 1.6 + bob));
      ring.visible = usable && !digging; placeRing(v1, n, sim.TRENCH.half + 0.4);
    } else if (tool === 'hand') {
      // 指到小東西、小螃蟹（比沙面近）：按下去就抓起來（D034）；沒指到才是拍沙
      const tg = ptr.grab;
      if (tg && !(ptr.down && !ptr.pressed)) {
        const obj = tg.ref.obj;
        orient(holder, UP, v3.set(-fwd.z * 0.85 - fwd.x * 0.5, 0, fwd.x * 0.85 - fwd.z * 0.5));
        holder.position.copy(obj.position).addScaledVector(UP, (tg.kind === 'crab' ? 6.5 : 4.5) + 1.6 * ks + bob);
        models.hand.rotation.x = 0.15; models.hand.scale.set(1, 1, 1);
        models.hand.userData.curl(0.25);
        ring.visible = true; placeRing(vA.copy(obj.position), v3.set(0, 1, 0), tg.kind === 'crab' ? 4 : 3.2);
        if (ptr.pressed) {
          if (tg.kind === 'prop') { begin(true); ctx.props.grab(tg.ref); }   // 小東西換位置記進上一步；小螃蟹不記（D030）
          else ctx.crabs.grab(tg.ref);
          st.held = tg;
          st.heldAt = { x: tg.ref.x, z: tg.ref.z };
          st.heldY = ctx.crabs.heightAt(tg.ref.x, tg.ref.z) + (tg.kind === 'crab' ? 5.5 : 4.5);   // 拿著走的那個水平面（carryHeld）
          sparkles.emit(vA.x, vA.y + 2, vA.z, 6, 0xfff3b0, 3, 4, 0, 2);
          ctx.onAction && ctx.onAction('grab', { kind: tg.kind });
          ptr.pressed = false;
          return carryHeld(dt, ptr);
        }
        return hint(tg.kind === 'crab' ? '按住把小螃蟹抓起來，拖到別的地方放開' : '按住把它抓起來，拖到別的地方放開');
      }
      models.hand.userData.curl(0);
      // 手指朝畫面左邊、稍微往遠處（像右手從右邊伸過來）：看得到手背和手指，不會只看到袖口
      orient(holder, n, v3.set(-fwd.z * 0.85 - fwd.x * 0.5, 0, fwd.x * 0.85 - fwd.z * 0.5));
      const press = ptr.down && usable;
      holder.position.copy(v1).addScaledVector(n, (press ? 1.2 : 2.6) * TS * ks + bob);
      models.hand.scale.set(1, 1, 1);
      models.hand.rotation.x = 0.15;              // 手腕微微抬起、手指朝下
      ring.visible = usable; placeRing(v1, n, 4.4);
      if (press && st.patCool <= 0) {
        st.anim = { kind: 'pat', t: 0, dur: 0.2, hit, n: n.clone(), p: v1.clone(), fwd: fwd.clone(), done: false };
        st.patCool = 0.2;
      }
    } else if (tool === 'bucket') {
      ring.visible = false;
      const pouring = ptr.down && hit.inGrid && st.water > 0 && hit.kind !== 'sea' && !(hit.kind === 'water' && st.water < BUCKET_CAP - 1);
      // 水桶停在目標的右邊、桶口朝目標倒（不擋住倒水的地方）
      const lift = 11 * ks + bob;
      holder.position.copy(v1).add(v3.set(0, lift, 0)).addScaledVector(right, 7.5 * ks);
      orient(holder, v3.set(0, 1, 0), right);
      const tilt = pouring ? -1.15 : 0;
      models.bucket.rotation.x += (tilt - models.bucket.rotation.x) * Math.min(1, dt * 10);
      setBucketLevel();
      if (pouring) {
        begin(false);
        st.flow = 'water';
        const amt = Math.min(st.water, POUR_PER_SEC * dt);
        const got = sim.pour(world, hit.x, hit.y, hit.z, amt);
        st.water -= got;
        showStream(v1);
        if (Math.random() < 0.6) sandParts.emit(v1.x, v1.y + 1, v1.z, 2, waterColor, 7, 9, 40, 2);
      } else stream.visible = false;
      if (ptr.pressed && st.water < BUCKET_CAP - 1) {
        if (hit.kind === 'sea') st.anim = { kind: 'fill', t: 0, dur: 0.6, p: v1.clone(), fwd: fwd.clone(), from: 'sea', done: false };
        else if (hit.kind === 'water' && hit.inGrid) st.anim = { kind: 'fill', t: 0, dur: 0.6, p: v1.clone(), fwd: fwd.clone(), from: 'pool', hit, done: false };
      }
    } else if (tool === 'mold') {
      const yaw = moldYaw(fwd);
      // 裝滿沙、開口朝上拿在目標右邊；剛倒完的很快又裝滿（D040）
      st.moldFill = Math.min(1, st.moldFill + dt * 4);
      setMoldFill(easeOut(st.moldFill));
      moldPose(fwd, MOLD_UP, yaw);
      moldRest(holder.position, v1, fwd, sim.MOLDS[st.mold].h);
      ghost.visible = usable; ghost.position.set(v1.x, v1.y - 1, v1.z); ghost.rotation.set(0, yaw, 0);
      ring.visible = false;
      if (ptr.pressed && usable) { setMoldFill(1); st.anim = { kind: 'stamp', t: 0, dur: STAMP.dur, hit, p: v1.clone(), fwd: fwd.clone(), yaw, mold: st.mold, done: false }; }
    } else if (tool === 'rake') {
      // 按住拖：每移動 0.7 格耙一段；跳太遠（滑過沙堡、滑出去）就從新的地方重來
      const raking = ptr.down && usable;
      if (raking && st.rakeLast) {
        const dx = hit.x - st.rakeLast.x, dz = hit.z - st.rakeLast.z, len = Math.hypot(dx, dz);
        if (len > 12) st.rakeLast = { x: hit.x, z: hit.z };
        else if (len >= 0.7) {
          begin(false);
          st.rakeT = 0.15;
          const moved = sim.rake(world, st.rakeLast.x, st.rakeLast.z, hit.x, hit.z, hit.y);
          st.rakeDir.lerp(v3.set(dx / len, 0, dz / len), 0.5).normalize();
          st.rakeLast = { x: hit.x, z: hit.z };
          if (moved && Math.random() < 0.7) sandParts.emit(v1.x, v1.y + 0.5, v1.z, 3, sandColor, 6, 5, 40, 8);
        }
      } else if (raking) st.rakeLast = { x: hit.x, z: hit.z };
      else { st.rakeLast = null; st.rakeDir.lerp(fwd, Math.min(1, dt * 4)).normalize(); }
      if (raking && st.rakeT > 0) st.flow = 'rake';
      // 耙齒排成一橫，跟拖的方向垂直；握把往拖的方向斜（像拉著耙子走，沒在拖的時候朝玩家）
      const d = st.rakeDir;
      const up = v3.copy(n).multiplyScalar(0.8).addScaledVector(d, 0.6).normalize();
      vA.set(-d.z, 0, d.x);                       // 耙齒排的方向
      orient(holder, up, vA.cross(up));
      holder.position.copy(v1).addScaledVector(Y, models.rake.userData.tip * TS + (raking ? 0 : 1.6 + bob));
    } else if (tool === 'sieve') {
      // 空的：點沙子舀一篩；有沙：按住搖，沙從網子灑下來
      orient(holder, v3.set(0, 1, 0), fwd);
      const shaking = ptr.down && usable && st.sieve.mass > 0 && !st.needRelease;
      holder.position.copy(v1).add(v3.set(0, (shaking ? 7 : 8.5) * ks + bob, 0));
      models.sieve.position.set(shaking ? Math.sin(st.bob * 38) * 0.45 : 0, 0, shaking ? Math.cos(st.bob * 31) * 0.3 : 0);
      setSieveLoad();
      ring.visible = usable; placeRing(v1, v2.set(0, 1, 0), st.sieve.mass ? SIEVE_R : SIEVE_DIG_R);
      if (shaking) {
        begin(false);
        st.flow = 'sift';
        const got = sim.sprinkle(world, hit.x, hit.z, Math.min(st.sieve.mass, SIFT_PER_SEC * dt), st.sieve.wet, SIEVE_R);
        st.sieve.mass -= got;
        if (st.sieve.mass < 1) st.sieve.mass = 0;
        // 落下來的沙粒比地上的沙深一點，才看得出在灑
        sandParts.emit(v1.x, v1.y + 6 * ks, v1.z, 7, st.sieve.wet > 150 ? 0xa97f4c : 0xc99a5e, 0.5, -2, 30, SIEVE_R * 1.5);
      } else if (ptr.pressed && usable && !st.sieve.mass) {
        st.anim = { kind: 'scoop', t: 0, dur: 0.5, hit, p: v1.clone(), done: false, dir: ptr.dir.clone() };
      }
    } else if (tool === 'hose') {
      // 噴頭停在目標右上方，水畫一道弧線落在點的地方；水用不完
      ring.visible = false;
      const spraying = ptr.down && usable;
      const P = v3.copy(v1).addScaledVector(right, 9 * ks).addScaledVector(fwd, 5 * ks);
      P.y += (spraying ? 10 : 11) * ks + bob;
      holder.position.copy(P);
      const C = arcCurve.v1.copy(P).add(v1).multiplyScalar(0.5); C.y += 5 * ks;
      orient(holder, vR.copy(P).sub(C), fwd);
      if (spraying) {
        begin(false);
        st.flow = 'water';
        arcCurve.v0.copy(P); arcCurve.v2.copy(v1);
        arc.geometry.dispose();
        arc.geometry = new THREE.TubeGeometry(arcCurve, 20, 0.5 * ks, 8, false);
        arc.visible = true;
        const amt = HOSE_PER_SEC * dt / 3;
        for (let k = 0; k < 3; k++) sim.pour(world, hit.x + (Math.random() - 0.5) * 3, hit.y, hit.z + (Math.random() - 0.5) * 3, amt);
        if (Math.random() < 0.7) sandParts.emit(v1.x, v1.y + 0.8, v1.z, 3, waterColor, 8, 8, 40, 3);
      } else arc.visible = false;
    } else if (tool === 'deco') {
      // 指到已經放好的小東西：點一下拿起來；指到沙：手上的小東西在上面晃，點一下放下去（見 D027）
      const pk = ptr.prop;
      ring.visible = false;
      if (pk) {
        holder.visible = false;
        ring.visible = true; placeRing(vA.copy(pk.obj.position), v3.set(0, 1, 0), 3.2);
        if (ptr.pressed) {
          begin(true);
          ctx.props.remove(pk);
          sparkles.emit(vA.x, vA.y + 1.5, vA.z, 8, 0xfff3b0, 4, 4, 0, 3);
          ctx.onAction && ctx.onAction('pick', null);
        }
        return hint('點一下，把它拿起來');
      }
      const nn = Props.KINDS[st.deco].upright ? v3.set(0, 1, 0) : n;
      const yaw = decoYaw(fwd);
      holder.quaternion.copy(qA.setFromUnitVectors(UP, nn)).multiply(qB.setFromAxisAngle(UP, yaw));
      holder.position.copy(v1).addScaledVector(nn, 2.5 + bob);
      if (ptr.pressed && usable) st.anim = { kind: 'place', t: 0, dur: 0.22, hit, p: v1.clone(), n: nn.clone(), yaw, done: false };
    }
    hint();
  }

  function placeRing(p, n, r) {
    ring.position.copy(p).addScaledVector(n, 0.25);
    ring.scale.setScalar(r);
    ring.lookAt(v3.copy(ring.position).add(n));
  }
  function setBucketLevel() {
    const lv = st.water / BUCKET_CAP;
    const wm = models.bucket.userData.water;
    wm.visible = lv > 0.01;
    wm.position.y = -3.2 + lv * 6.1;
    const r = 3.35 + lv * 0.95;
    wm.scale.set(r, r, r);
  }
  function setSieveLoad() {
    const ld = models.sieve.userData.load;
    ld.visible = st.sieve.mass > 0;
    if (ld.visible) {
      const s = 0.45 + 0.55 * Math.min(1, st.sieve.mass / 40000);
      ld.scale.set(s, s * 0.55, s);
      ld.material.color.set(st.sieve.wet > 150 ? wetSandColor : sandColor);
    }
  }
  function showStream(target) {
    const lip = v3.set(0, 3.3, -4.4);            // 往遠離玩家那邊倒，水從那一側的桶緣出來
    models.bucket.localToWorld(lip);
    const len = lip.distanceTo(target);
    stream.visible = true;
    stream.position.copy(lip).add(target).multiplyScalar(0.5);
    stream.scale.set(1 + Math.sin(st.bob * 30) * 0.08, len, 1);
    stream.lookAt(target); stream.rotateX(Math.PI / 2);
  }

  function stepAnim(dt, ptr) {
    const a = st.anim;
    a.t += dt;
    if (a.kind === 'stamp' && st.queued && a.t > STAMP.pat) a.t += dt;   // 下一個已經點了：提起來那段快一倍（D040）
    const k = clamp01(a.t / a.dur);
    if (a.kind === 'dig') {
      const S = SHOVELS[a.tool], sh = models[a.tool], ld = st[S.load];
      // 往下戳進沙裡 → 挖起來（往後翹）
      const down = k < 0.45 ? easeIn(k / 0.45) : 1 - easeOut((k - 0.45) / 0.55);
      sh.position.set(0, -down * 3.2 * S.k, -down * 0.6 * S.k);
      sh.rotation.x = k < 0.45 ? 0.25 * (k / 0.45) : 0.25 - 0.95 * easeOut((k - 0.45) / 0.55);
      if (!a.done && k >= 0.45) {
        a.done = true;
        begin(true);
        const r = sim.dig(world, a.hit.x, a.hit.y, a.hit.z, a.dir.x, a.dir.y, a.dir.z, S.r);
        if (r.mass > 0) { ld.mass = r.mass; ld.wet = r.wet; }
        sh.userData.load.visible = r.mass > 0;
        if (r.mass > 0) sh.userData.load.material.color.set(r.wet > 150 ? wetSandColor : sandColor);
        sandParts.emit(a.p.x, a.p.y + 1, a.p.z, Math.round(40 * S.k), r.wet > 150 ? wetSandColor : sandColor, 10 * S.k, 14, 45, 3 * S.k);
        r.ny = a.n.y; r.r = S.r;                // 挖的地方是平地還是側面（側面才算挖隧道）
        ctx.onAction && ctx.onAction('dig', r);
      }
    } else if (a.kind === 'dump') {
      const S = SHOVELS[a.tool], sh = models[a.tool], ld = st[S.load];
      const tip = k < 0.5 ? easeOut(k / 0.5) : 1 - easeIn((k - 0.5) / 0.5);
      sh.rotation.x = tip * 1.5;
      sh.position.set(0, tip * 1.5 * S.k, tip * 1.2 * S.k);
      if (!a.done && k >= 0.5) {
        a.done = true;
        begin(true);
        const put = sim.dump(world, a.hit.x, a.hit.y, a.hit.z, ld.mass, ld.wet);
        sandParts.emit(a.p.x, a.p.y + 4, a.p.z, Math.round(46 * S.k), ld.wet > 150 ? wetSandColor : sandColor, 6, 2, 50, 4 * S.k);
        ctx.onAction && ctx.onAction('dump', { mass: put });
        ld.mass = 0; ld.wet = 0;
        sh.userData.load.visible = false;
      }
    } else if (a.kind === 'pat') {
      const holder = holders.hand, hd = models.hand;
      const s = Math.sin(k * Math.PI);
      holder.position.copy(a.p).addScaledVector(a.n, (2.6 - s * 2.3) * TS * (ptr.toolScale || 1));
      hd.scale.set(1 + s * 0.12, 1 - s * 0.22, 1 + s * 0.08);
      hd.rotation.x = 0.15 - s * 0.12;
      if (!a.done && k >= 0.5) {
        a.done = true;
        begin(false);
        sim.press(world, a.hit.x, a.hit.y, a.hit.z, a.n.x, a.n.y, a.n.z, 4.4, 0.8);
        sandParts.emit(a.p.x, a.p.y + 0.5, a.p.z, 8, sandColor, 9, 4, 40, 6);
        ctx.onAction && ctx.onAction('pat', null);
      }
    } else if (a.kind === 'fill') {
      const holder = holders.bucket, b = models.bucket;
      const dip = Math.sin(k * Math.PI);
      holder.position.copy(a.p).add(v3.set(0, 11 - dip * 10, 0));
      b.rotation.x = -0.6 * dip;
      b.rotation.z = Math.sin(k * Math.PI * 4) * 0.12 * dip;
      if (!a.done && k >= 0.5) {
        a.done = true;
        if (a.from === 'sea') st.water = BUCKET_CAP;
        else { begin(true); st.water += sim.takeWater(world, a.hit.x, a.hit.y, a.hit.z, 4, BUCKET_CAP - st.water); }
        sandParts.emit(a.p.x, a.p.y + 0.5, a.p.z, 36, waterColor, 12, 16, 45, 3);
        ctx.onAction && ctx.onAction('fill', null);
      }
      setBucketLevel();
    } else if (a.kind === 'scoop') {
      // 篩子往下舀進沙裡、再抬起來
      const dip = Math.sin(k * Math.PI);
      holders.sieve.position.copy(a.p).add(v3.set(0, (8.5 - dip * 8) * (ptr.toolScale || 1), 0));
      models.sieve.rotation.x = -0.35 * dip;
      if (!a.done && k >= 0.5) {
        a.done = true;
        begin(true);
        const r = sim.dig(world, a.hit.x, a.hit.y, a.hit.z, a.dir.x, a.dir.y, a.dir.z, SIEVE_DIG_R);
        if (r.mass > 0) { st.sieve.mass = r.mass; st.sieve.wet = r.wet; st.needRelease = true; }
        setSieveLoad();
        sandParts.emit(a.p.x, a.p.y + 1, a.p.z, 30, r.wet > 150 ? wetSandColor : sandColor, 9, 12, 45, 4);
        ctx.onAction && ctx.onAction('scoop', r);
      }
    } else if (a.kind === 'place') {
      // 小東西往下放，碰到沙就留在那裡
      holders.deco.position.copy(a.p).addScaledVector(a.n, 2.5 * (1 - easeIn(k)));
      if (!a.done && k >= 1) {
        a.done = true;
        const full = ctx.props.count >= ctx.props.MAX;
        if (!full) begin(true);
        const p = full ? null : ctx.props.add(st.deco, a.hit.x, a.hit.y, a.hit.z, a.n.x, a.n.y, a.n.z, a.yaw, st.decoColor);
        if (p) {
          sparkles.emit(a.p.x, a.p.y + 1.5, a.p.z, 10, 0xfff3b0, 4, 5, 0, 3);
          // 下一個換個顏色、轉個角度
          st.decoColor = (st.decoColor + 1 + ((Math.random() * 2) | 0)) % Props.KINDS[st.deco].colors.length;
          st.decoSpin = (Math.random() - 0.5) * 1.2;
          setDeco();
        }
        ctx.onAction && ctx.onAction('deco', { ok: !!p });
      }
    } else if (a.kind === 'stamp') stampAnim(a, ptr);
    if (a.t >= a.dur) {
      st.anim = null;
      models.shovel.position.set(0, 0, 0); models.shovel.rotation.set(0, 0, 0);
      models.big.position.set(0, 0, 0); models.big.rotation.set(0, 0, 0);
      models.hand.scale.set(1, 1, 1);
      models.bucket.rotation.set(0, 0, 0);
      models.sieve.rotation.set(0, 0, 0);
      for (const id in molds) molds[id].scale.setScalar(1);
      jelly.visible = false;
    }
  }

  function hint(over) {
    const t = st.tool;
    let s;
    if (over) s = over;
    else if (t === 'deco') s = '點沙灘放一個「' + Props.KINDS[st.deco].name + '」；點放好的小東西可以拿起來';
    else if (t === 'shovel') s = st.load.mass ? '鏟子裡有沙！再點一下倒出來（濕濕的沙堆得比較高喔）' : '點一下沙子，挖一鏟起來';
    else if (t === 'big') s = st.big.mass ? '大鏟子裡裝了好多沙！再點一下倒出來' : '點一下沙子，挖一大鏟起來';
    else if (t === 'trench') s = '按住拖過去挖水道；水道通到海邊、叫浪來就會灌滿水；在乾沙上倒水，水會被沙吸走喔';
    else if (t === 'hand') s = '按住滑過去，把沙拍平、拍實；指到小東西、小螃蟹可以抓起來';
    else if (t === 'bucket') s = st.water > 1 ? '按住倒水；點海水或水窪可以裝水' : '水桶空了，點一下海水把它裝滿';
    else if (t === 'rake') s = '按住拖過去，耙出一條一條的線（濕濕的沙耙得比較清楚）';
    else if (t === 'sieve') s = st.sieve.mass ? '按住搖一搖，細細的沙會灑下來' : '點一下沙子，舀一篩沙';
    else if (t === 'hose') s = '按住噴水，水管的水用不完喔';
    else s = '點沙灘壓出「' + sim.MOLDS[st.mold].name + '」！按 R 或 ↻ 轉方向';
    ctx.onHint && ctx.onHint(s);
  }

  /* 拍照用：先把工具、圈圈、預覽、水柱藏起來畫一張，畫完照原樣放回去（不停動畫，見 D028） */
  function hideWhile(fn) {
    const objs = [...Object.values(holders), ghost, jelly, ring, stream, arc];
    const was = objs.map(o => o.visible);
    objs.forEach(o => { o.visible = false; });
    try { fn(); } finally { objs.forEach((o, k) => { o.visible = was[k]; }); }
  }

  return {
    icons, setTool, setMold, setDeco, update, hideWhile, endStamp,
    /* 網格座標的一點閃一下（浪把貝殼帶上岸，D039） */
    twinkle(gx, gy, gz) { toWorld(v1, gx, gy, gz); sparkles.emit(v1.x, v1.y, v1.z, 10, 0xfff3b0, 4, 5, 0, 3); },
    get state() { return st; },
    turnMold() { st.moldTurn += Math.PI / 4; },
    BUCKET_CAP,
  };
}

/* Q 版的做法給小東西、小螃蟹共用（props.js、crabs.js） */
window.Tools = { create, kit: { part, plastic, OUT, OUT_THIN } };
})();
