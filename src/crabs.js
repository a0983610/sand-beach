/* ============================================================
   crabs.js — 小螃蟹（見 開發筆記 D030）
   classic script，掛在 window.Crabs；要在 tools.js 之後載（用 Tools.kit 的 Q 版描邊）。不改格子。
   - 在沙灘上橫著走；爬不上比自己高一截的地方，所以會繞過沙堡、城牆。
   - 挖了洞，離得最近的那隻跑去躲在洞底（身體埋進沙裡、只露眼睛），過一陣子跳出來。
   - 工具在旁邊用（按著滑鼠）會跑開；浪來了往岸上跑。
   ============================================================ */
(function () {
'use strict';

const COUNT = 3;
const WALK = 7, RUN = 16;          // 走、跑多快（格／秒）
const CLIMB = 1.6;                 // 一步最多往上爬多高（格）；往下不限
const SCALE = 1.15;
const SEE_HOLE = 45;               // 多遠的洞會跑去躲
const SCARE = 9;                   // 工具多近會嚇跑

function makeCrab() {
  const K = Tools.kit;
  const red = K.plastic(0xff6b4a, 0.45), leg = K.plastic(0xff9466, 0.5), white = K.plastic(0xffffff, 0.3);
  const black = new THREE.MeshStandardMaterial({ color: 0x2b1a10, roughness: 0.25 });
  const g = new THREE.Group(), body = new THREE.Group();
  g.add(body);
  const shell = K.part(new THREE.SphereGeometry(2.1, 24, 14), red); shell.scale.set(1.3, 0.62, 1); shell.position.y = 1.6;
  body.add(shell);
  // 眼睛：兩根柄上兩顆白眼珠，黑眼珠朝前（+Z）
  for (const s of [-1, 1]) {
    const stalk = K.part(new THREE.CylinderGeometry(0.18, 0.22, 1.3, 8), red, K.OUT_THIN); stalk.position.set(s * 0.75, 2.6, 1.15);
    const ball = K.part(new THREE.SphereGeometry(0.5, 14, 10), white, K.OUT_THIN); ball.position.set(s * 0.75, 3.35, 1.2);
    const pupil = new THREE.Mesh(new THREE.SphereGeometry(0.24, 10, 8), black); pupil.position.set(s * 0.75, 3.42, 1.62);
    body.add(stalk, ball, pupil);
  }
  // 兩隻大鉗子
  const claws = [];
  for (const s of [-1, 1]) {
    const arm = new THREE.Group(); arm.position.set(s * 2.2, 1.5, 1.0); body.add(arm);
    const upper = K.part(new THREE.CapsuleGeometry(0.32, 1.0, 4, 8), red, K.OUT_THIN); upper.rotation.z = s * 1.1; upper.position.set(s * 0.4, 0.1, 0.2);
    const pinch = K.part(new THREE.SphereGeometry(0.85, 14, 10), red, K.OUT_THIN); pinch.scale.set(0.8, 0.9, 1.15); pinch.position.set(s * 0.9, 0.5, 0.8);
    arm.add(upper, pinch); claws.push({ arm, s });
  }
  // 腳：一邊三隻，往外斜下去
  const legs = [], legGeo = new THREE.CapsuleGeometry(0.2, 1.5, 4, 8);
  for (const s of [-1, 1]) for (let k = 0; k < 3; k++) {
    const hip = new THREE.Group(); hip.position.set(s * 2.0, 1.25, 0.5 - k * 0.8); body.add(hip);
    const l = K.part(legGeo, leg, K.OUT_THIN); l.rotation.z = s * (Math.PI / 2 - 0.85); l.position.set(s * 0.75, -0.5, 0);
    hip.add(l); legs.push({ hip, s, k });
  }
  g.scale.setScalar(SCALE);
  g.userData = { body, legs, claws };
  return g;
}

const BODY_R = 2.6;                // 身體多寬（碰到小東西用，格）
const FALL_G = 90;                 // 放開時往下掉的重力（格／秒²）
/* 小東西多大、推不推得動（D034）：貝殼、海星推得動；小旗子插在沙裡、小石頭太重，繞過去 */
const PROP_HIT = { flag: { r: 0.7, push: false }, shell: { r: 2.0, push: true }, star: { r: 2.2, push: true }, pebble: { r: 1.6, push: false } };

function create(ctx) {
  const { scene, world, sim } = ctx;
  const props = ctx.props || null;
  const NX = world.NX, NZ = world.NZ, LO = 5, HIX = NX - 6, HIZ = NZ - 6;
  const rnd = (a, b) => a + Math.random() * (b - a);
  const clampX = x => Math.max(LO, Math.min(HIX, x)), clampZ = z => Math.max(LO, Math.min(HIZ, z));
  /* 沙面高度：旁邊四柱內插（surfaceY 從上往下找，所以隧道頂也算沙面） */
  function heightAt(x, z) {
    const x0 = Math.floor(x), z0 = Math.floor(z), fx = x - x0, fz = z - z0;
    const h = (a, b) => sim.surfaceY(world, Math.max(0, Math.min(NX - 1, a)), Math.max(0, Math.min(NZ - 1, b)));
    return (h(x0, z0) * (1 - fx) + h(x0 + 1, z0) * fx) * (1 - fz) + (h(x0, z0 + 1) * (1 - fx) + h(x0 + 1, z0 + 1) * fx) * fz;
  }
  const crabs = [];
  for (let k = 0; k < COUNT; k++) {
    const obj = makeCrab();
    obj.traverse(o => { if (o.isMesh) o.castShadow = true; });
    scene.add(obj);
    // 出生在一開始看得到的海邊（照原本 128×128 網格的位置，網格放大後跟著海邊、中間移，D038）
    const x = (NX - 128) / 2 + 20 + k * 40 + rnd(-8, 8), z = NZ - 128 + rnd(98, 116);
    crabs.push({ obj, x, z, y: heightAt(x, z), yaw: rnd(-1, 1), state: 'idle', t: rnd(0.5, 2), tx: x, tz: z,
                 phase: rnd(0, 6), sink: 0, hop: null, hole: null });
  }

  function goTo(c, state, tx, tz) { c.state = state; c.tx = clampX(tx); c.tz = clampZ(tz); }
  function wander(c) {
    const a = rnd(0, Math.PI * 2), r = rnd(8, 22);
    goTo(c, 'walk', c.x + Math.cos(a) * r, c.z + Math.sin(a) * r);
  }
  /* 跳出洞：往隨便一個方向跳 7～10 格，不管多高 */
  function popOut(c) {
    const a = rnd(0, Math.PI * 2), r = rnd(7, 10);
    const tx = clampX(c.x + Math.cos(a) * r), tz = clampZ(c.z + Math.sin(a) * r);
    c.hop = { t: 0, dur: 0.6, x0: c.x, z0: c.z, y0: c.y, tx, tz };
    c.state = 'hop'; c.hole = null;
  }

  /* 挖了一個洞（網格座標）：最近、沒在忙的那隻跑去躲 */
  function noteHole(x, y, z) {
    let best = null, bd = SEE_HOLE;
    for (const c of crabs) {
      if (c.state === 'hide' || c.state === 'hop' || c.state === 'flee' || c.state === 'toHole' || c.state === 'detour' || c.state === 'held' || c.state === 'drop') continue;
      const d = Math.hypot(c.x - x, c.z - z);
      if (d < bd) { bd = d; best = c; }
    }
    if (best) { goTo(best, 'toHole', x, z); best.hole = { x, z, tries: 0 }; }
    return best;
  }

  /* ---------- 小手抓起來（見 開發筆記 D034）----------
     抓著：腳亂踢、鉗子一直夾；放開：往下掉，落在洞裡就躲起來，落在平地就跑掉 */
  const ray = new THREE.Raycaster(), vO = new THREE.Vector3(), vD = new THREE.Vector3();
  /* 滑鼠指到哪一隻：先看射線有沒有打到身體；小螃蟹小、又一直在動，打不到的話看指到的沙面旁邊 3.5 格內有沒有 */
  function pick(ox, oy, oz, dx, dy, dz, hit) {
    ray.set(vO.set(ox - NX / 2, oy, oz - NZ / 2), vD.set(dx, dy, dz));
    let best = null;
    for (const c of crabs) {
      if (c.state === 'held' || c.state === 'drop') continue;
      const h = ray.intersectObject(c.obj, true).find(e => e.object.material.side !== THREE.BackSide);
      if (h && (!best || h.distance < best.t)) best = { crab: c, t: h.distance };
    }
    if (best || !hit) return best;
    let bd = 3.5;
    for (const c of crabs) {
      if (c.state === 'held' || c.state === 'drop' || Math.abs(c.y - c.sink - hit.y) > 4) continue;
      const d = Math.hypot(c.x - hit.x, c.z - hit.z);
      if (d < bd) { bd = d; best = { crab: c, t: hit.t }; }
    }
    return best;
  }
  function grab(c) { c.state = 'held'; c.hole = null; c.hop = null; c.sink = 0; c.vy = 0; }
  function carry(c, x, y, z) { c.x = clampX(x); c.z = clampZ(z); c.y = y; }
  function release(c) { c.state = 'drop'; c.vy = 0; }
  /* 落地：比旁邊低一截（挖的洞、水道）就躲進去，不然往隨便一個方向跑掉 */
  function land(c) {
    const g = heightAt(c.x, c.z);
    let around = 0;
    for (let k = 0; k < 8; k++) { const a = k / 8 * Math.PI * 2; around += heightAt(clampX(c.x + Math.cos(a) * 5), clampZ(c.z + Math.sin(a) * 5)); }
    if (around / 8 - g > 1.5) { c.state = 'hide'; c.t = rnd(4, 7); c.hole = null; return 'hide'; }
    const a = rnd(0, Math.PI * 2);
    goTo(c, 'flee', c.x + Math.cos(a) * 18, c.z + Math.sin(a) * 18);
    return 'flee';
  }

  /* 走路碰到小東西（D034）：貝殼、海星被推開；小旗子、小石頭推不動，當成擋路（回傳 true） */
  function bump(c, nx, nz, ux, uz) {
    if (!props) return false;
    for (const p of props.items) {
      if (p.held || p.falling || p.afloat || Math.abs(p.y - c.y) > 3) continue;      // 抓著、掉下來、漂在浪上的（D039）碰不到
      const hit = PROP_HIT[p.kind] || PROP_HIT.pebble;
      const dx = p.x - nx, dz = p.z - nz, d = Math.hypot(dx, dz), need = BODY_R + hit.r;
      if (d >= need || d >= Math.hypot(p.x - c.x, p.z - c.z)) continue;   // 沒碰到，或是往外走（小東西被放在身上時才走得開）
      if (!hit.push) return true;
      // 往「離開螃蟹」＋「往螃蟹走的方向」推，推到剛好不碰到
      let px = dx / (d || 1) + ux * 0.6, pz = dz / (d || 1) + uz * 0.6;
      const pl = Math.hypot(px, pz) || 1;
      if (!props.nudge(p, px / pl * (need - d + 0.1), pz / pl * (need - d + 0.1))) return true;
      c.pushed = (c.pushed || 0) + 1;                 // 推了幾次（測試看）
    }
    return false;
  }

  function update(dt, info) {
    info = info || {};
    const waveUp = info.level != null && info.level > world.seaY + 0.8;
    for (const c of crabs) {
      c.t -= dt;
      if (c.state === 'held' || c.state === 'drop') {
        if (c.state === 'drop') {
          c.vy -= FALL_G * dt; c.y += c.vy * dt;
          const g = heightAt(c.x, c.z);
          if (c.y <= g) { c.y = g; c.vy = 0; land(c); }
        }
        // 抓著、掉下來：腳亂踢、鉗子一直夾、身體轉來轉去
        c.phase += dt * 30;
        const ud = c.obj.userData;
        for (const l of ud.legs) l.hip.rotation.x = Math.sin(c.phase + l.k * 1.7 + (l.s > 0 ? 1 : 0)) * 0.8;
        for (const cl of ud.claws) cl.arm.rotation.x = Math.sin(c.phase * 0.7 + (cl.s > 0 ? 1.5 : 0)) * 0.45 - 0.2;
        ud.body.position.y = 0;
        c.obj.position.set(c.x - NX / 2, c.y, c.z - NZ / 2);
        c.obj.rotation.y = c.yaw + Math.sin(c.phase * 0.15) * 0.4;
        continue;
      }
      // 浪來了：離海邊 68 格以內的往岸上跑（躲在洞裡的也跳出來跑）；照海邊算，網格放大也一樣（D038）
      if (waveUp && c.state !== 'flee' && c.state !== 'hop' && c.z > NZ - 68) {
        if (c.state === 'hide') { popOut(c); }
        else { goTo(c, 'flee', c.x + rnd(-10, 10), c.z - rnd(30, 45)); c.hole = null; }
      }
      // 工具在旁邊用：往反方向跑
      const th = info.threat;
      if (th && c.state !== 'flee' && c.state !== 'hide' && c.state !== 'hop') {
        const dx = c.x - th.x, dz = c.z - th.z, d = Math.hypot(dx, dz);
        if (d < SCARE) { goTo(c, 'flee', c.x + dx / (d || 1) * 18, c.z + dz / (d || 1) * 18); c.hole = null; }
      }
      let moving = false;
      if (c.state === 'idle') {
        if (c.t <= 0) wander(c);
      } else if (c.state === 'hide') {
        c.sink = Math.min(1.4, c.sink + dt * 2);        // 慢慢埋進沙裡，只露眼睛
        if (c.t <= 0) popOut(c);
      } else if (c.state === 'hop') {
        const h = c.hop;
        h.t += dt;
        const k = Math.min(1, h.t / h.dur);
        c.x = h.x0 + (h.tx - h.x0) * k; c.z = h.z0 + (h.tz - h.z0) * k;
        const ground = heightAt(c.x, c.z);
        c.y = Math.max(ground, h.y0 + (heightAt(h.tx, h.tz) - h.y0) * k + Math.sin(k * Math.PI) * 5);
        c.sink = Math.max(0, c.sink - dt * 4);
        moving = true;
        if (k >= 1) { c.hop = null; c.state = 'idle'; c.t = rnd(0.5, 1.5); }
      } else {
        // walk、toHole、detour（去洞的路上繞過擋路的東西）、flee：橫著走到目標
        const dx = c.tx - c.x, dz = c.tz - c.z, d = Math.hypot(dx, dz);
        if (d < 0.8) {
          if (c.state === 'toHole') { c.state = 'hide'; c.t = rnd(4, 7); }
          else if (c.state === 'detour' && c.hole) goTo(c, 'toHole', c.hole.x, c.hole.z);
          else { c.state = 'idle'; c.t = rnd(1, 3); }
        } else {
          const ux = dx / d, uz = dz / d;
          // 身體轉到側面對著要走的方向（往左走或往右走，挑轉比較少的）
          const yawR = Math.atan2(-uz, ux), yawL = Math.atan2(uz, -ux);
          const dR = Math.atan2(Math.sin(yawR - c.yaw), Math.cos(yawR - c.yaw)), dL = Math.atan2(Math.sin(yawL - c.yaw), Math.cos(yawL - c.yaw));
          const turn = Math.abs(dR) < Math.abs(dL) ? dR : dL;
          c.yaw += Math.max(-dt * 5, Math.min(dt * 5, turn));
          const sp = (c.state === 'flee' ? RUN : WALK) * dt, s = Math.min(sp, d);
          const nx = clampX(c.x + ux * s), nz = clampZ(c.z + uz * s);
          const nh = heightAt(nx, nz);
          const blocked = nh - c.y > CLIMB, bumped = !blocked && bump(c, nx, nz, ux, uz);
          if (bumped && c.state === 'toHole' && d < BODY_R + 2.5) { c.state = 'hide'; c.t = rnd(4, 7); }   // 洞裡有小東西（掉進去的旗子）擋著：到洞邊就躲（D034）
          else if (blocked || bumped) {
            // 太高爬不上去、被推不動的小東西擋住：要去躲洞的先往旁邊繞 6～10 格再試（最多繞 4 次），其他的換個方向走
            if (c.hole && c.hole.tries < 4) {
              c.hole.tries++;
              const side = Math.random() < 0.5 ? 1 : -1, r = rnd(6, 10);
              goTo(c, 'detour', c.x - uz * side * r - ux * 2, c.z + ux * side * r - uz * 2);
            } else { c.hole = null; wander(c); }
          } else { c.x = nx; c.z = nz; moving = true; }
        }
      }
      if (c.state !== 'hop') {
        const ground = heightAt(c.x, c.z);
        c.y += (ground - c.y) * Math.min(1, dt * 14);
        if (c.state !== 'hide') c.sink = Math.max(0, c.sink - dt * 3);
      }
      // 樣子：腳一前一後擺、身體一上一下、鉗子開合
      c.phase += dt * (moving ? (c.state === 'flee' ? 26 : 16) : 3);
      const ud = c.obj.userData;
      for (const l of ud.legs) l.hip.rotation.x = moving ? Math.sin(c.phase + l.k * 2.1 + (l.s > 0 ? Math.PI : 0)) * 0.55 : 0;
      for (const cl of ud.claws) cl.arm.rotation.x = Math.sin(c.phase * (moving ? 0.5 : 1.6) + (cl.s > 0 ? 1 : 0)) * (moving ? 0.15 : 0.3) - 0.1;
      ud.body.position.y = moving ? Math.abs(Math.sin(c.phase)) * 0.25 : 0;
      c.obj.position.set(c.x - NX / 2, c.y - c.sink, c.z - NZ / 2);
      c.obj.rotation.y = c.yaw;
    }
  }

  return { update, noteHole, heightAt, pick, grab, carry, release, get items() { return crabs; } };
}

window.Crabs = { create };
})();
