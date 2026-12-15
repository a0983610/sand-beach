/* ============================================================
   props.js — 擺在沙灘上的小東西：小旗子、貝殼、海星、小石頭（見 開發筆記 D027）
   classic script，掛在 window.Props；要在 tools.js 之後載（用 Tools.kit 的 Q 版描邊）。
   小東西不改格子：位置用網格座標記著，每幀看底下還有沒有沙，沒有就往下掉；被沙蓋住就埋在裡面看不到。
   浪來的時候貝殼、海星、小旗子會被沖走，浪也會帶新的貝殼、海星上岸（規則在 sim.js 的 washStep，見 D039）。
   ============================================================ */
(function () {
'use strict';

const MAX = 80;                       // 沙灘上最多放幾個
const GRAV = 70;                      // 掉下去的重力（格／秒²）
const GIFT_MAX = 40;                  // 沙灘上已經有這麼多個，浪就不再帶新的來（留位子給小朋友自己擺，見 D039）
const KINDS = {
  flag:   { name: '小旗子', colors: [0xff5a5f, 0xffcf33, 0x43b0ff, 0x6fd64f, 0xff7eb6], upright: true, sink: 0.9 },
  shell:  { name: '貝殼',   colors: [0xffc6d9, 0xfff0e0, 0xffb38a, 0xf2d0ff], sink: 0.15 },
  star:   { name: '海星',   colors: [0xff8a5c, 0xff6f91, 0xffa94d, 0xb07cff], sink: 0.1 },
  pebble: { name: '小石頭', colors: [0x9fb4c7, 0xc9b49a, 0x8fd3c8, 0xe6e1d8], sink: 0.35 },
};

/* ---------- 樣子：+Y 朝上（貼著沙面的法線），原點在底面 ---------- */
function starGeometry() {
  const s = new THREE.Shape();
  for (let k = 0; k < 10; k++) {
    const a = k / 10 * Math.PI * 2 + Math.PI / 2, r = k % 2 ? 1.05 : 2.6;
    if (k === 0) s.moveTo(Math.cos(a) * r, Math.sin(a) * r); else s.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  const g = new THREE.ExtrudeGeometry(s, { depth: 0.35, bevelEnabled: true, bevelThickness: 0.35, bevelSize: 0.35, bevelSegments: 3 });
  g.rotateX(-Math.PI / 2);
  g.translate(0, 0.35, 0);
  g.computeVertexNormals();
  return g;
}
/* 扇貝：半個圓頂，邊上一條一條的稜 */
function shellGeometry() {
  const g = new THREE.SphereGeometry(2.2, 32, 10, 0, Math.PI, 0, Math.PI / 2);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const a = Math.atan2(z, x), k = 1 + 0.08 * Math.cos(a * 11);
    p.setXYZ(i, x * k, y * 0.5 * (0.92 + 0.08 * Math.cos(a * 11)), z * k - 0.9);
  }
  g.computeVertexNormals();
  return g;
}
const GEO = {};
function geo(name) {
  if (GEO[name]) return GEO[name];
  if (name === 'star') GEO.star = starGeometry();
  else if (name === 'shell') GEO.shell = shellGeometry();
  else if (name === 'pebble') { const g = new THREE.SphereGeometry(1.45, 22, 14); g.scale(1.2, 0.62, 0.95); g.translate(0, 0.62, 0); GEO.pebble = g; }
  else if (name === 'stick') { const g = new THREE.CylinderGeometry(0.2, 0.24, 8, 10); g.translate(0, 4, 0); GEO.stick = g; }
  else if (name === 'pennant') {
    const s = new THREE.Shape(); s.moveTo(0, 0); s.lineTo(3.3, -1.05); s.lineTo(0, -2.1); s.closePath();
    const g = new THREE.ExtrudeGeometry(s, { depth: 0.12, bevelEnabled: true, bevelThickness: 0.08, bevelSize: 0.08, bevelSegments: 1 });
    g.translate(0.15, 7.9, -0.06); GEO.pennant = g;
  }
  return GEO[name];
}
function makeModel(kind, colorIdx) {
  const K = Tools.kit, k = KINDS[kind];
  const color = k.colors[((colorIdx | 0) % k.colors.length + k.colors.length) % k.colors.length];
  const g = new THREE.Group();
  const anim = {};
  if (kind === 'flag') {
    g.add(K.part(geo('stick'), K.plastic(0xf3d9a4, 0.6), K.OUT_THIN));
    const pen = K.part(geo('pennant'), new THREE.MeshStandardMaterial({ color, roughness: 0.5, side: THREE.DoubleSide }), K.OUT_THIN);
    const knob = K.part(new THREE.SphereGeometry(0.42, 12, 8), K.plastic(0xffffff, 0.5), K.OUT_THIN); knob.position.y = 8.1;
    g.add(pen, knob);
    anim.pennant = pen;
  } else if (kind === 'shell') {
    g.add(K.part(geo('shell'), new THREE.MeshStandardMaterial({ color, roughness: 0.45, side: THREE.DoubleSide }), K.OUT_THIN));
    const hinge = K.part(new THREE.BoxGeometry(1.4, 0.5, 0.7), K.plastic(color, 0.45), K.OUT_THIN); hinge.position.set(0, 0.25, -1.15);
    g.add(hinge);
  } else if (kind === 'star') {
    g.add(K.part(geo('star'), K.plastic(color, 0.55), K.OUT_THIN));
  } else {
    g.add(K.part(geo('pebble'), K.plastic(color, 0.4), K.OUT_THIN));
  }
  g.userData.anim = anim;
  return g;
}

function create(ctx) {
  const { scene, world, sim } = ctx;
  const NX = world.NX, NZ = world.NZ;
  const group = new THREE.Group();
  scene.add(group);
  const items = [];
  const up = new THREE.Vector3(0, 1, 0), n = new THREE.Vector3(), q = new THREE.Quaternion(), qy = new THREE.Quaternion();
  const lx = new THREE.Vector3(), ly = new THREE.Vector3(), m4 = new THREE.Matrix4();
  let clock = 0;

  /* 被浪沖倒的小旗子（D039）：旗桿躺在沙面上、朝 yaw 的方向，旗面平貼著；tip 0～1 是從站著倒下去的過程 */
  function placeLying(p) {
    n.set(p.nx, p.ny, p.nz).normalize();
    ly.set(Math.sin(p.yaw), 0, Math.cos(p.yaw)).addScaledVector(n, -(Math.sin(p.yaw) * n.x + Math.cos(p.yaw) * n.z)).normalize();
    lx.crossVectors(ly, n);
    q.setFromRotationMatrix(m4.makeBasis(lx, ly, n));
    const t = p.tip * p.tip * (3 - 2 * p.tip);
    if (p.q0 && t < 1) q.slerpQuaternions(p.q0, q, t);
    p.obj.quaternion.copy(q);
    p.obj.position.set(p.x - NX / 2, p.y - KINDS.flag.sink * (1 - t), p.z - NZ / 2).addScaledVector(n, 0.3 * t);
  }
  function place(p) {
    if (p.lying) return placeLying(p);
    const k = KINDS[p.kind];
    if (k.upright) n.set(0, 1, 0); else n.set(p.nx, p.ny, p.nz).normalize();
    q.setFromUnitVectors(up, n);
    qy.setFromAxisAngle(up, p.yaw);
    p.obj.quaternion.copy(q).multiply(qy);
    p.obj.position.set(p.x - NX / 2, p.y, p.z - NZ / 2).addScaledVector(n, -k.sink);
  }
  /* 底下的沙面朝哪邊（沙量的梯度） */
  function normalAt(x, y, z) {
    const e = 0.6, f = (a, b, c) => sim.sandAt(world, a, b, c);
    let gx = f(x + e, y, z) - f(x - e, y, z), gy = f(x, y + e, z) - f(x, y - e, z), gz = f(x, y, z + e) - f(x, y, z - e);
    const l = Math.hypot(gx, gy, gz);
    if (l < 1e-3) return [0, 1, 0];
    return [-gx / l, -gy / l, -gz / l];
  }

  function add(kind, x, y, z, nx, ny, nz, yaw, color) {
    if (!KINDS[kind] || items.length >= MAX) return null;
    const p = { kind, color: color | 0, x, y, z, nx, ny, nz, yaw: yaw || 0, vy: 0, falling: false, phase: Math.random() * 6 };
    p.obj = makeModel(kind, p.color);
    p.obj.traverse(o => { o.userData.prop = p; if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    group.add(p.obj);
    items.push(p);
    place(p);
    return p;
  }
  function remove(p) {
    const i = items.indexOf(p);
    if (i < 0) return false;
    items.splice(i, 1);
    group.remove(p.obj);
    return true;
  }
  function clear() { for (const p of items) group.remove(p.obj); items.length = 0; wash.came = wash.lost = 0; }
  /* 存起來／上一步用：只記位置和樣子（l：1＝被浪沖倒的旗子；漂在網格外海上的不記，D039） */
  function list() {
    return items.filter(p => p.z <= NZ - 1).map(p => Object.assign({ k: p.kind, c: p.color, x: +p.x.toFixed(3), y: +p.y.toFixed(3), z: +p.z.toFixed(3),
                             nx: +p.nx.toFixed(3), ny: +p.ny.toFixed(3), nz: +p.nz.toFixed(3), yaw: +p.yaw.toFixed(3) }, p.lying ? { l: 1 } : null));
  }
  function setAll(arr) {
    clear();
    for (const a of arr || []) {
      const p = add(a.k, a.x, a.y, a.z, a.nx, a.ny, a.nz, a.yaw, a.c);
      if (p && a.l) { p.lying = true; p.tip = 1; place(p); }
    }
  }
  const ray = new THREE.Raycaster();
  /* 滑鼠指到哪一個（射線用網格座標的起點、方向，回傳距離跟 sim.raycast 的 t 同一個單位） */
  function pick(ox, oy, oz, dx, dy, dz) {
    if (!items.length) return null;
    ray.set(new THREE.Vector3(ox - NX / 2, oy, oz - NZ / 2), new THREE.Vector3(dx, dy, dz));
    const hits = ray.intersectObject(group, true);
    for (const h of hits) if (h.object.userData.prop && h.object.material.side !== THREE.BackSide) return { prop: h.object.userData.prop, t: h.distance };
    return null;
  }

  /* ---------- 小手抓起來（見 開發筆記 D034）：抓著的時候不管底下有沒有沙，跟著手走；放開就往下掉 ---------- */
  function grab(p) { p.held = true; p.falling = false; p.vy = 0; p.afloat = false; p.gift = false; p.lying = false; }   // 倒掉的旗子拿起來就扶正了
  function carry(p, x, y, z) {
    p.x = Math.max(0, Math.min(NX - 1, x)); p.z = Math.max(0, Math.min(NZ - 1, z)); p.y = y;
    p.nx = 0; p.ny = 1; p.nz = 0;
    place(p);
    p.obj.rotation.z += Math.sin(clock * 9 + p.phase) * 0.12;      // 拎著晃一晃
  }
  function release(p) { p.held = false; p.falling = true; p.vy = 0; }
  /* 被小螃蟹推（D034）：往旁邊挪一點、貼回那裡的沙面、轉一點角度；前面太高（爬不上去）就推不動，回傳 false */
  function surfaceAt(x, z) {
    const x0 = Math.floor(x), z0 = Math.floor(z), fx = x - x0, fz = z - z0;
    const h = (a, b) => sim.surfaceY(world, Math.max(0, Math.min(NX - 1, a)), Math.max(0, Math.min(NZ - 1, b)));
    return (h(x0, z0) * (1 - fx) + h(x0 + 1, z0) * fx) * (1 - fz) + (h(x0, z0 + 1) * (1 - fx) + h(x0 + 1, z0 + 1) * fx) * fz;
  }
  function nudge(p, dx, dz) {
    const x = Math.max(1, Math.min(NX - 2, p.x + dx)), z = Math.max(1, Math.min(NZ - 2, p.z + dz));
    const h = surfaceAt(x, z);
    if (h > p.y + 1.2) return false;
    p.x = x; p.z = z; p.y = h + 0.05;
    const nn = normalAt(p.x, p.y, p.z);
    p.nx = nn[0]; p.ny = nn[1]; p.nz = nn[2];
    p.yaw += (Math.random() - 0.5) * 0.25;
    place(p);
    return true;
  }

  /* ---------- 浪（見 開發筆記 D039）：main 每走一步模擬就叫一次 ----------
     貝殼、海星、小旗子照 sim.washStep 漂；每一道浪剛漲的時候，在網格外的海上放 2～4 個新的貝殼、海星，跟著浪漂上岸。
     focusX：現在看的地方（網格座標），新的從那附近上岸，才看得到 */
  const wash = { came: 0, lost: 0, gifted: null };     // 這一道浪帶來幾個、沖走幾個
  function bringGifts(focusX) {
    if (items.length >= GIFT_MAX) return;
    const n = 2 + (Math.random() * 3 | 0);
    for (let k = 0; k < n; k++) {
      const tx = Math.max(6, Math.min(NX - 7, focusX + ((k + Math.random()) / n - 0.5) * 80));
      const kind = Math.random() < 0.6 ? 'shell' : 'star';
      const p = add(kind, tx + (Math.random() - 0.5) * 12, sim.waveLevel(world) - 0.3, NZ + 5 + Math.random() * 6, 0, 1, 0, Math.random() * 6.28, (Math.random() * 4) | 0);
      if (p) Object.assign(p, { afloat: true, gift: true, tx, tz: NZ - 8 - Math.random() * 14, vx: 0, vz: 0 });
    }
  }
  function waveStep(focusX) {
    const v = world.wave;
    if (v && v.t >= 20 && wash.gifted !== v) { wash.gifted = v; if (v.t < 60) bringGifts(focusX); }
    if (!v && !items.some(p => p.afloat)) return;
    for (const p of items.slice()) {
      const e = sim.washStep(world, p);
      if (e === 'lift') {
        p.falling = false;
        if (p.kind === 'flag' && !p.lying) {           // 旗子：往水流的方向倒
          p.lying = true; p.tip = 0; p.q0 = p.obj.quaternion.clone();
          p.yaw = (v.t < sim.WAVE.rise + sim.WAVE.hold ? Math.PI : 0) + (Math.random() - 0.5) * 1.6;
        }
      } else if (e === 'strand') {
        p.falling = true; p.vy = 0;
        if (p.gift) { p.gift = false; wash.came++; ctx.onWash && ctx.onWash('came', p); }
      } else if (e === 'out') {
        remove(p);
        if (!p.gift) { wash.lost++; ctx.onWash && ctx.onWash('lost', p); }
      }
    }
  }
  /* 這一道浪的結果（浪過了 main 拿去跳提示），拿完歸零 */
  function takeWash() { const r = { came: wash.came, lost: wash.lost }; wash.came = wash.lost = 0; return r; }

  function update(dt) {
    clock += dt;
    for (const p of items) {
      const k = KINDS[p.kind];
      if (p.lying && p.tip < 1) { p.tip = Math.min(1, p.tip + dt * 3); if (!p.afloat && !p.falling) place(p); }
      if (p.held) {
        // 抓著的：位置由 carry 給
      } else if (p.afloat) {
        // 浮在水上：跟著水面左右晃、慢慢打轉（位置是 waveStep 給的）
        p.nx = Math.sin(clock * 3.1 + p.phase) * 0.22; p.ny = 1; p.nz = Math.cos(clock * 2.6 + p.phase * 1.7) * 0.22;
        p.yaw += Math.sin(p.phase * 3) * dt * 1.4;
        place(p);
      } else if (!p.falling) {
        // 底下沒沙了（被挖走、塌掉、浪沖掉）就往下掉
        if (sim.sandAt(world, p.x, p.y - 0.7, p.z) < 128 && sim.sandAt(world, p.x, p.y + 0.3, p.z) < 128) { p.falling = true; p.vy = 0; }
      } else {
        p.vy -= GRAV * dt;
        const ny = p.y + p.vy * dt;
        if (sim.sandAt(world, p.x, ny - 0.2, p.z) >= 128 || ny < 0) {
          // 落地：往上找到沙面
          let y = Math.max(0, ny);
          for (let i = 0; i < 30 && sim.sandAt(world, p.x, y, p.z) >= 128; i++) y += 0.1;
          p.y = y; p.falling = false; p.vy = 0;
          const nn = normalAt(p.x, y, p.z);
          p.nx = nn[0]; p.ny = nn[1]; p.nz = nn[2];
        } else p.y = ny;
        place(p);
      }
      if (k.upright && p.obj.userData.anim.pennant) p.obj.userData.anim.pennant.rotation.y = p.lying ? 0 : Math.sin(clock * 3.2 + p.phase) * 0.3;
    }
  }

  return {
    KINDS, MAX, makeModel, add, remove, clear, list, setAll, pick, update, grab, carry, release, nudge, waveStep, takeWash,
    get count() { return items.length; },
    get items() { return items; },
  };
}

window.Props = { create, KINDS, makeModel };
})();
