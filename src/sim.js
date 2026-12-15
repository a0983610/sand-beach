/* ============================================================
   sim.js — 沙與水的模擬核心：不碰 three、不碰畫面（見 開發筆記 D007、D016、D017）
   瀏覽器：classic script，掛在 window.SandSim；node：module.exports（tests/sim.test.cjs 用）

   世界是一張 3D 網格（預設 128×48×128，y 朝上），每一格存：
     D  沙量 0～255（表面是 128 那條等值面，見 mesher.js）
     W  濕度 0～255
     F  壓實 0～255
     S  支撐 0～255（255＝一路疊到地面；懸空的格子靠旁邊的濕沙撐，越遠越小，0 就掉下來）
     A  水量 0～255（只能佔沒被沙佔掉的空間：A ≤ 255 - D）
   排法 i = (y*NZ + z)*NX + x，所以往下一格是 i - NX*NZ。
   只算「醒著」的 16³ 區塊：有東西在動才醒，靜下來幾步就睡（見 D016）。
   ============================================================ */
(function (root) {
'use strict';

const CH = 16;              // 區塊邊長：醒睡、重建網格都以它為單位
const AWAKE_STEPS = 12;     // 一個區塊靜下來幾步之後才睡

function mulberry32(a) {
  return function () {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

function createWorld(opt) {
  opt = opt || {};
  const NX = opt.nx || 128, NY = opt.ny || 48, NZ = opt.nz || 128;
  if (NX % CH || NY % CH || NZ % CH) throw new Error('網格邊長要是 ' + CH + ' 的倍數');
  const N = NX * NY * NZ;
  const CX = NX / CH, CY = NY / CH, CZ = NZ / CH;
  return {
    NX, NY, NZ, N, L: NX * NZ, CH, CX, CY, CZ,
    D: new Uint8Array(N), W: new Uint8Array(N), F: new Uint8Array(N),
    S: new Uint8Array(N), A: new Uint8Array(N),
    awake: new Uint8Array(CX * CY * CZ),
    dirty: new Uint8Array(CX * CY * CZ),      // 沙的網格要重建
    wdirty: new Uint8Array(CX * CY * CZ),     // 水的網格要重建
    base: opt.base != null ? opt.base : 20,   // 內陸沙面的高度
    seaY: opt.seaY != null ? opt.seaY : 12,   // 海平面＝地下水位
    flat: !!opt.flat,                         // 測試用：平地、沒有起伏和往海的斜坡
    springs: opt.springs !== false,           // 挖到海平面以下會不會滲水
    absorb: opt.absorb !== false,             // 水會不會被沙吸走（測水量守恆時關掉）
    rand: mulberry32(opt.seed != null ? opt.seed : 1),
    tick: 0,
    wave: null,                               // 正在打上來的浪（見 D029）
    surged: 0, washed: 0,
    seeped: 0,                                // 滲進地下水的水（D033）
    _slow: 0,                                 // 這個區塊有水等著往下滲（step 用，D033）
    spilled: 0,                               // 從網格邊上滑出去的沙（D033）
    _pressure: null,                          // 水壓找路用的暫存（第一次用才配置，D036）
  };
}

/* ---------- 地形：網格裡的初始沙面、網格外的沙灘都用這一支（接縫才對得上） ----------
   座標先換成「原本 128×128 那張網格」的座標（左右置中、靠海那邊對齊，見 開發筆記 D038）：
   網格放大時，中間靠海那一塊的地形跟原本一模一樣，舊存檔貼得回去；look.js 的 GLSL 版（baseHGlsl）跟著一樣換 */
const REF = 128;
function baseH(w, x, z) {
  if (w.flat) return w.base;
  x -= (w.NX - REF) / 2; z -= w.NZ - REF;
  let h = w.base;
  const zz = z - (REF - 34);
  if (zz > 0) h -= zz * 0.2;                  // 靠海那一側慢慢低下去
  h += 0.9 * Math.sin(x * 0.061 + 1.3) * Math.sin(z * 0.047 + 0.4) + 0.5 * Math.sin(x * 0.13 + z * 0.09);
  return Math.max(h, w.seaY - 14);
}
/* 一柱沙從底下堆滿：高度 h 的那一柱，第 y 格有多少沙。沙一律往下壓實，所以初始和網格外都照這樣算 */
function colD(h, y) {
  const m = Math.round((h + 0.5) * 255) - y * 255;
  return m <= 0 ? 0 : m >= 255 ? 255 : m;
}
/* 初始濕度：靠海的沙面是濕的；往下挖兩三格就開始濕，海平面以下全濕 */
function wetAt(w, y, h) {
  if (y < w.seaY) return 255;
  const ws = (w.seaY + 4.5 - h) / 4;
  const wd = (h - y - 2.5) / 4;
  const v = Math.max(ws, wd);
  return v <= 0 ? 0 : v >= 1 ? 255 : Math.round(v * 255);
}

function initBeach(w) {
  const { NX, NY, NZ, D, W, F, S, A } = w;
  D.fill(0); W.fill(0); F.fill(0); S.fill(0); A.fill(0);
  for (let z = 0; z < NZ; z++) for (let x = 0; x < NX; x++) {
    const h = baseH(w, x, z);
    for (let y = 0; y < NY; y++) {
      const d = colD(h, y);
      if (!d) break;
      const i = (y * NZ + z) * NX + x;
      D[i] = d; W[i] = wetAt(w, y, h);
      F[i] = Math.min(200, 90 + Math.max(0, h - y) * 18);   // 越深越實
      S[i] = 255;
    }
  }
  w.awake.fill(0); w.dirty.fill(1); w.wdirty.fill(1);
  w.tick = 0;
  w.wave = null;
}

/* ---------- 取樣：網格外照地形公式算（給 mesher、raycast 用） ---------- */
function sampleD(w, x, y, z) {
  if (y < 0) return 255;
  if (y >= w.NY) return 0;
  if (x >= 0 && x < w.NX && z >= 0 && z < w.NZ) return w.D[(y * w.NZ + z) * w.NX + x];
  return colD(baseH(w, x, z), y);
}
function sampleW(w, x, y, z) {
  if (y >= 0 && y < w.NY && x >= 0 && x < w.NX && z >= 0 && z < w.NZ) return w.W[(y * w.NZ + z) * w.NX + x];
  return wetAt(w, y, baseH(w, x, z));
}
function sampleA(w, x, y, z) {
  if (y >= 0 && y < w.NY && x >= 0 && x < w.NX && z >= 0 && z < w.NZ) return w.A[(y * w.NZ + z) * w.NX + x];
  return 0;
}

/* ---------- 醒睡與重建記號 ---------- */
/* 一格變了：網格取樣會跨到隔壁區塊兩格（見 mesher.js），所以靠邊的格子連隔壁一起標 */
function markCell(w, x, y, z, water) {
  const arr = water ? w.wdirty : w.dirty;
  const lx = x & 15, ly = y & 15, lz = z & 15;
  const cx = x >> 4, cy = y >> 4, cz = z >> 4;
  const x1 = lx >= 14 ? 1 : lx === 0 ? -1 : 0;
  const y1 = ly >= 14 ? 1 : ly === 0 ? -1 : 0;
  const z1 = lz >= 14 ? 1 : lz === 0 ? -1 : 0;
  for (let a = 0; a <= (y1 ? 1 : 0); a++) {
    const yy = cy + (a ? y1 : 0); if (yy < 0 || yy >= w.CY) continue;
    for (let b = 0; b <= (z1 ? 1 : 0); b++) {
      const zz = cz + (b ? z1 : 0); if (zz < 0 || zz >= w.CZ) continue;
      for (let c = 0; c <= (x1 ? 1 : 0); c++) {
        const xx = cx + (c ? x1 : 0); if (xx < 0 || xx >= w.CX) continue;
        arr[(yy * w.CZ + zz) * w.CX + xx] = 1;
      }
    }
  }
}
function wakeAround(w, cx, cy, cz) {
  for (let y = cy - 1; y <= cy + 1; y++) { if (y < 0 || y >= w.CY) continue;
    for (let z = cz - 1; z <= cz + 1; z++) { if (z < 0 || z >= w.CZ) continue;
      for (let x = cx - 1; x <= cx + 1; x++) { if (x < 0 || x >= w.CX) continue;
        w.awake[(y * w.CZ + z) * w.CX + x] = AWAKE_STEPS; } } }
}
/* 工具改過的範圍：叫醒、標重建 */
function touchBox(w, x0, y0, z0, x1, y1, z1) {
  x0 = Math.max(0, Math.floor(x0) - 2); y0 = Math.max(0, Math.floor(y0) - 2); z0 = Math.max(0, Math.floor(z0) - 2);
  x1 = Math.min(w.NX - 1, Math.ceil(x1) + 2); y1 = Math.min(w.NY - 1, Math.ceil(y1) + 2); z1 = Math.min(w.NZ - 1, Math.ceil(z1) + 2);
  for (let cy = y0 >> 4; cy <= y1 >> 4; cy++) for (let cz = z0 >> 4; cz <= z1 >> 4; cz++) for (let cx = x0 >> 4; cx <= x1 >> 4; cx++) {
    wakeAround(w, cx, cy, cz);
    const ci = (cy * w.CZ + cz) * w.CX + cx;
    w.dirty[ci] = 1; w.wdirty[ci] = 1;
    // 區塊邊上的格子會影響隔壁的網格
    for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      const X = cx + dx, Y = cy + dy, Z = cz + dz;
      if (X < 0 || Y < 0 || Z < 0 || X >= w.CX || Y >= w.CY || Z >= w.CZ) continue;
      const cj = (Y * w.CZ + Z) * w.CX + X; w.dirty[cj] = 1; w.wdirty[cj] = 1;
    }
  }
}

/* ---------- 沙的黏性：濕＋壓實才黏；泡在水裡會變弱（見 D016） ---------- */
function cohesion(w, i) {
  const wet = w.W[i] / 255, firm = w.F[i] / 255;
  let c = wet * (0.4 + 0.6 * firm);
  if (w.A[i] > 0 || (i + w.L < w.N && w.A[i + w.L] > 100)) c *= 0.55;
  return c;
}

/* 搬沙：連濕度、壓實一起按量平均；搬進有水的格子，擠出來的水換到原本那格（水量不變） */
function moveSand(w, from, to, t, loosen) {
  const D = w.D, W = w.W, F = w.F, A = w.A;
  const dt = D[to];
  const nt = dt + t;
  W[to] = Math.round((W[to] * dt + W[from] * t) / nt);
  F[to] = Math.min(255, Math.round((F[to] * dt + F[from] * loosen * t) / nt));   // Uint8Array 超過 255 會繞回去
  D[to] = nt; D[from] -= t;
  const ex = A[to] - (255 - D[to]);
  if (ex > 0) { A[to] -= ex; A[from] += ex; }
  if (!D[from]) { W[from] = 0; F[from] = 0; w.S[from] = 0; }
}
/* 從外面加沙（工具用）：擠出來的水往上推 */
function addSand(w, i, t, wet, firm) {
  const D = w.D, W = w.W, F = w.F, A = w.A;
  const d = D[i], n = d + t;
  W[i] = Math.round((W[i] * d + wet * t) / n);
  F[i] = Math.round((F[i] * d + firm * t) / n);
  D[i] = n;
  const ex = A[i] - (255 - n);
  if (ex > 0) {
    A[i] -= ex;
    const u = i + w.L;
    if (u < w.N) A[u] = Math.min(255 - w.D[u], A[u] + ex);
  }
}

const DIR8 = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]];
const DIR4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];

function sandCell(w, i, x, y, z) {
  const D = w.D, S = w.S, NX = w.NX, NZ = w.NZ, L = w.L;
  let changed = false;
  const c = cohesion(w, i);

  /* 1) 支撐：疊在實心的格子上就跟它一樣；懸空的靠旁邊、上面的沙撐，每隔一格少一截（見 D016） */
  let s = 0;
  if (y === 0) s = 255;
  else {
    const b = i - L;
    if (D[b] >= 200) s = S[b];
    if (s < 255 && c > 0.05) {
      const span = c * 14;                         // 最黏的沙大約能懸空 14 格
      const dl = span >= 1 ? Math.ceil(255 / span) : 255;
      if (x > 0 && D[i - 1] >= 128 && S[i - 1] - dl > s) s = S[i - 1] - dl;
      if (x < NX - 1 && D[i + 1] >= 128 && S[i + 1] - dl > s) s = S[i + 1] - dl;
      if (z > 0 && D[i - NX] >= 128 && S[i - NX] - dl > s) s = S[i - NX] - dl;
      if (z < NZ - 1 && D[i + NX] >= 128 && S[i + NX] - dl > s) s = S[i + NX] - dl;
      if (y < w.NY - 1 && D[i + L] >= 128 && S[i + L] - 2 * dl > s) s = S[i + L] - 2 * dl;
    }
    if (s < 0) s = 0;
  }
  if (S[i] !== s) { S[i] = s; changed = true; }

  /* 2) 往下掉：沒撐住就掉；不黏的沙底下有空就往下壓實 */
  if (y > 0) {
    const b = i - L;
    const room = 255 - D[b];
    if (room > 0 && (s === 0 || c < 0.2)) {
      const t = Math.min(D[i], room);
      moveSand(w, i, b, t, 0.7);
      markCell(w, x, y, z); markCell(w, x, y - 1, z);
      if (w.A[i] || w.A[b]) { markCell(w, x, y, z, true); markCell(w, x, y - 1, z, true); }
      changed = true;
      if (!D[i]) return true;
      if (D[b] < 255) return true;                // 還沒壓實，下一步再說
    }
  }

  /* 3) 往旁邊滑：跟隔壁那一柱的高度差超過安息角就滑下去一半（乾沙約 34 度；越黏越陡） */
  const R = 0.67 + c * 4.5;
  if (R < 3 && y > 0) {
    const r0 = (w.rand() * 8) | 0;
    for (let k = 0; k < 8; k++) {
      const d = DIR8[(r0 + k) & 7];
      const nx = x + d[0], nz = z + d[1];
      if (nx < 0 || nz < 0 || nx >= NX || nz >= NZ) {
        if (spillOut(w, i, x, y, z, nx, nz, R * ((d[0] && d[1]) ? 1.414 : 1))) { changed = true; break; }
        continue;
      }
      const side = i + d[0] + d[1] * NX;
      if (D[side] >= 128) continue;
      const diag = side - L;
      const dist = (d[0] && d[1]) ? 1.414 : 1;
      const diff = (D[i] + 255 - D[diag] - D[side]) / 255;   // 以下面一層為基準的高度差
      if (diff <= R * dist) continue;
      const t = Math.floor(Math.min(D[i], (diff - R * dist) * 127));
      if (t < 2) continue;
      const t1 = Math.min(t, 255 - D[diag]);
      if (t1 > 0) { moveSand(w, i, diag, t1, 0.7); markCell(w, nx, y - 1, nz); }
      const t2 = Math.min(t - t1, 255 - D[side]);
      if (t2 > 0) { moveSand(w, i, side, t2, 0.7); markCell(w, nx, y, nz); }
      markCell(w, x, y, z);
      changed = true;
      break;
    }
  }
  return changed;
}

/* 網格邊上的沙往外滑（見 開發筆記 D033）：網格外的沙灘照地形公式算（不模擬），比外面高出安息角就滑出去、不見了（掉到玩的範圍外）。
   原本外面當成一面牆：靠邊倒一堆乾沙，邊上那柱比外面的沙灘高 5.6 格，畫出來是一面直直的沙牆 */
function spillOut(w, i, x, y, z, nx, nz, lim) {
  const h = baseH(w, nx, nz), side = colD(h, y);
  if (side >= 128) return false;
  const diff = (w.D[i] + 255 - colD(h, y - 1) - side) / 255;
  if (diff <= lim) return false;
  const t = Math.floor(Math.min(w.D[i], (diff - lim) * 127));
  if (t < 2) return false;
  w.D[i] -= t; w.spilled += t;
  if (!w.D[i]) { w.W[i] = 0; w.F[i] = 0; w.S[i] = 0; }
  markCell(w, x, y, z);
  if (w.A[i]) markCell(w, x, y, z, true);
  return true;
}

function waterCell(w, i, x, y, z) {
  const D = w.D, A = w.A, W = w.W, NX = w.NX, NZ = w.NZ, L = w.L;
  let changed = false;
  const cap = 255 - D[i];
  /* 被沙擠到：多的往上推 */
  if (A[i] > cap && y < w.NY - 1) {
    const u = i + L, room = 255 - D[u] - A[u];
    const t = Math.min(A[i] - cap, room);
    if (t > 0) { A[u] += t; A[i] -= t; markCell(w, x, y + 1, z, true); changed = true; }
  }
  /* 往下流 */
  if (y > 0) {
    const b = i - L, room = 255 - D[b] - A[b];
    if (room > 0) {
      const t = Math.min(A[i], room);
      A[b] += t; A[i] -= t;
      markCell(w, x, y, z, true); markCell(w, x, y - 1, z, true);
      changed = true;
      if (!A[i]) return true;
    }
  }
  /* 被沙吸走：一份水濕兩份沙（沙子有縫，見 D017）。
     吸得慢一點：一步只吸一兩份，倒一桶水下去先積成水窪，幾秒後才滲光（小朋友才看得到水） */
  if (w.absorb) {
    if (y > 0) {
      const b = i - L;
      if (D[b] >= 128 && W[b] < 255) {
        const t = Math.min(A[i], 2, Math.ceil((255 - W[b]) / 2));
        A[i] -= t; W[b] = Math.min(255, W[b] + t * 2);
        markCell(w, x, y - 1, z); markCell(w, x, y, z, true); changed = true;
      } else if (D[b] >= 128 && !(w.springs && y < w.seaY)) {
        // 等著滲、滲了一點：這個區塊別睡（滲得比睡著的 12 步慢，睡了水窪就凍住），但不叫醒旁邊（滲水不會讓旁邊的東西動）
        if (w.tick % SEEP.every === 0) { if (seep(w, i, x, y, z)) w._slow = 1; }
        else if (w.springs) w._slow = 1;
      }
    }
    if (D[i] > 0 && W[i] < 255 && A[i]) {
      const t = Math.min(A[i], 1, Math.ceil((255 - W[i]) / 2));
      A[i] -= t; W[i] = Math.min(255, W[i] + t * 2);
      markCell(w, x, y, z); changed = true;
    }
    for (let k = 0; k < 4 && A[i] && (w.tick & 3) === 0; k++) {
      const d = DIR4[k], nx = x + d[0], nz = z + d[1];
      if (nx < 0 || nz < 0 || nx >= NX || nz >= NZ) continue;
      const n = i + d[0] + d[1] * NX;
      if (D[n] >= 128 && W[n] < 255) { A[i]--; W[n] = Math.min(255, W[n] + 2); markCell(w, nx, y, nz); changed = true; }
    }
    if (A[i] && A[i] <= 2 && y > 0 && D[i - L] >= 128 && A[i + (y < w.NY - 1 ? L : 0)] === 0) { A[i] = 0; markCell(w, x, y, z, true); changed = true; }   // 薄到看不見就算蒸發
    if (!A[i]) return changed;
  }
  if (w.wave && A[i] >= SURGE.minWater && surge(w, i, x, y, z)) changed = true;
  /* 往旁邊攤：跟隔壁同一層比水面（沙墊在格子底下，水面＝沙＋水），差超過 3 才流，一次流差的一半（兩格剛好拉平）。
     原本只比水量、一次流四分之一：緩坡上水不往低的那邊流、水道裡的水面拉不平，噴水的那頭漫出堤外（見 開發筆記 D033）。
     浪來的時候照舊只比水量：浪打牆（surge）的強度是照那樣調的，改比水面城堡塔幾乎打不動、加大 k 又會把沙灘本身沖低（D033） */
  const r0 = (w.rand() * 4) | 0;
  for (let k = 0; k < 4 && A[i]; k++) {
    const d = DIR4[(r0 + k) & 3], nx = x + d[0], nz = z + d[1];
    if (nx < 0 || nz < 0 || nx >= NX || nz >= NZ) continue;
    const n = i + d[0] + d[1] * NX;
    const room = 255 - D[n] - A[n];
    if (room <= 0) continue;
    const diff = w.wave ? A[i] - A[n] : D[i] + A[i] - D[n] - A[n];
    if (diff <= 3) continue;
    const t = Math.min(room, A[i], Math.max(1, diff >> (w.wave ? 2 : 1)));
    A[n] += t; A[i] -= t;
    markCell(w, x, y, z, true); markCell(w, nx, y, nz, true);
    changed = true;
  }
  /* 水壓（連通管，見 開發筆記 D036）：站在深水上面的表面那格，隔幾步找一次「連著的水裡有沒有水面比這裡低的地方」。浪來的時候不算（浪的數字是照沒有水壓調的，D029） */
  if (!w.wave && A[i] && y > 0 && ((x * 3 + z * 5 + w.tick) & (PRESSURE.every - 1)) === 0) {
    const b = i - L;
    if (D[b] < PRESSURE.open && 255 - D[b] - A[b] < PRESSURE.minRoom && (y === w.NY - 1 || !A[i + L]) && pressure(w, i, x, y, z)) changed = true;
  }
  return changed;
}

/* 水壓（見 開發筆記 D036）：連在一起的水，水面要一樣高（連通管）。
   兩個坑用隧道連著：A 的水從隧道擠到 B，B 的水面漲到跟 A 一樣高。原本格子水沒有水壓，B 只漲到隧道頂（D033 的探針：A 17.4、B 10.5）。
   做法：從水面那格底下開始，沿著滿滿的水（沙不到 open、空位不到 minRoom 份）往下、往旁邊走（只走比這裡的水面低的格子，往上擠只到跟這裡一樣高；最多走 budget 格），
   沿路記下碰到的水面（有水、上面沒水）和空位，從最高的水面搬到最低的空位，一對一對搬（每對最多 max 份、差的一半；一次最多 pairs 對）。
   - 搬到最低的、不是最近的：A 的水面在降的時候高低不平，最近的空位常常在 A 自己的水面或隧道口（探針：搬最近的那格要 13 秒才拉平）。
   - 一池水搬一批就記下來：走過的格子 busy 步內不再從同一池走（一池水每一柱輪到就整池走一遍太貴：浪過後連著海的水道一步多 3.7 ms）；
     沒得搬（已經平了）就 quiet 步內不再走。
   - 太小的空位（濕沙縫裡，< minRoom 份）不算：一般的流法就會補滿，算了只會佔掉配對。
   - 有沙的格子（沙 ≥ open）不算水：沙灘上噴了一層薄水，沙面那格（沙 100 左右）泡滿水也是「滿」的，
     原本被當成深水，水壓在薄水膜上搬來搬去、搬進沙縫，噴完水多醒 4 秒（e2e E17 等睡著等到逾時）。 */
const PRESSURE = { every: 8, budget: 3000, list: 2048, pairs: 64, max: 64, minRoom: 8, open: 32, minDiff: 0.1, busy: 5, quiet: 60 };
function pressure(w, i, x, y, z) {
  const D = w.D, A = w.A, L = w.L, NX = w.NX, NZ = w.NZ, NY = w.NY;
  if (!w._pressure) w._pressure = { seen: new Uint32Array(w.N), q: new Int32Array(PRESSURE.budget + 8), stamp: 0,
    cell: new Int32Array(PRESSURE.list), lv: new Float32Array(PRESSURE.list), ord: [],
    memoId: new Uint32Array(256), memoFrom: new Int32Array(256), memoTo: new Int32Array(256), memoLv: new Float32Array(256) };
  const pr = w._pressure, seen = pr.seen, q = pr.q, cell = pr.cell, lvs = pr.lv;
  const lv0 = y - 0.5 + (D[i] + A[i]) / 255;
  const b = i - L, st = seen[b], f = st & 255;
  // 這池水剛搬過、或剛找過沒得搬：先不走。記號的步數比現在大（整平時 initBeach 把 tick 歸零）就不算，不然那一塊的水壓會停很久
  if (st && pr.memoId[f] === st && w.tick >= pr.memoFrom[f] && w.tick < pr.memoTo[f] && lv0 <= pr.memoLv[f] + 0.05) return false;
  const stamp = ++pr.stamp;
  seen[b] = stamp; seen[i] = stamp;
  let m = 0, head = 0, tail = 0;
  cell[m] = i; lvs[m++] = lv0;
  q[tail++] = b;
  while (head < tail) {
    const c = q[head++];
    const cy = (c / L) | 0, r = c - cy * L, cz = (r / NX) | 0, cx = r - cz * NX;
    for (let k = 0; k < 6; k++) {
      let n, ny = cy;
      if (k === 0) { if (cx === 0) continue; n = c - 1; }
      else if (k === 1) { if (cx === NX - 1) continue; n = c + 1; }
      else if (k === 2) { if (cz === 0) continue; n = c - NX; }
      else if (k === 3) { if (cz === NZ - 1) continue; n = c + NX; }
      else if (k === 4) { if (cy === 0) continue; n = c - L; ny = cy - 1; }
      else { if (cy === NY - 1) continue; n = c + L; ny = cy + 1; }
      if (seen[n] === stamp) continue;
      seen[n] = stamp;
      const room = 255 - D[n] - A[n];
      if (room < PRESSURE.minRoom && D[n] < PRESSURE.open && ny < y) {   // 滿滿的水（濕沙會一份一份吸，差幾份也算滿）：接著走
        if (tail >= PRESSURE.budget) { head = tail; break; }
        q[tail++] = n;
      } else if (m < PRESSURE.list && (room >= PRESSURE.minRoom || (A[n] && D[n] < 128 && (ny === NY - 1 || !A[n + L])))) {
        cell[m] = n; lvs[m++] = ny - 0.5 + (D[n] + A[n]) / 255;   // 空位、水面：記下多高
      }
    }
  }
  const ord = pr.ord;
  ord.length = m;
  for (let k = 0; k < m; k++) ord[k] = k;
  ord.sort((a, c) => lvs[a] - lvs[c]);
  let lo = 0, hi = m - 1, moved = 0, pairs = 0;
  while (lo < hi && pairs < PRESSURE.pairs) {
    const ra = ord[lo], da = ord[hi], r = cell[ra], d = cell[da], diff = lvs[da] - lvs[ra];
    if (diff <= PRESSURE.minDiff) break;
    const room = 255 - D[r] - A[r];
    if (room < PRESSURE.minRoom) { lo++; continue; }
    if (!A[d] || D[d] >= 128 || (d < w.N - L && A[d + L])) { hi--; continue; }   // 水面才搬得出來
    const t = Math.min(PRESSURE.max, room, A[d], Math.round(diff * 255 / 2));
    if (t < 1) break;
    A[d] -= t; A[r] += t; moved += t; pairs++;
    touchWater(w, d); touchWater(w, r);
    lo++; hi--;
  }
  const s = stamp & 255;
  pr.memoId[s] = stamp; pr.memoFrom[s] = w.tick;
  if (moved) { pr.memoTo[s] = w.tick + PRESSURE.busy; pr.memoLv[s] = Infinity; }
  else { pr.memoTo[s] = w.tick + PRESSURE.quiet; pr.memoLv[s] = lv0; }
  return moved > 0;
}
/* 一格水變了（不在算的這個區塊也一樣）：標水的網格重建、叫醒它的區塊 */
function touchWater(w, n) {
  const y = (n / w.L) | 0, r = n - y * w.L, z = (r / w.NX) | 0, x = r - z * w.NX;
  markCell(w, x, y, z, true);
  w.awake[((y >> 4) * w.CZ + (z >> 4)) * w.CX + (x >> 4)] = AWAKE_STEPS;
}

/* 往下滲（見 開發筆記 D033）：水窪底下的沙濕透了，水就穿過濕透的沙，往下找第一格還沒濕透的沙把它弄濕；
   底下是空的（隧道）就滴下去；穿到海平面（地下水位）以下就流進地下水。
   原本只吸緊貼著的那一層：那層一濕透水窪就永遠不動（探針：10 秒後剩 28.7%，之後 2 分鐘一格都沒變），底下的乾沙也一直是乾的。
   滲得慢（every 步一份，一柱一秒約 3.8 份）：一格深的水道吸飽之後一分多鐘才滲乾，小朋友才玩得到水（真的沙子也要幾十秒到幾分鐘）。
   有地下水的世界（遊戲裡）一路往下一定找得到地方去，所以等著滲的區塊不睡（waterCell 設 w._slow） */
const SEEP = { every: 24, depth: 48 };
function seep(w, i, x, y, z) {
  const D = w.D, W = w.W, A = w.A, L = w.L;
  for (let yy = y - 1, j = i - L; yy >= 0 && yy >= y - SEEP.depth; yy--, j -= L) {
    if (w.springs && yy < w.seaY) {                       // 到地下水了
      A[i]--; w.seeped++;
      markCell(w, x, y, z, true);
      return true;
    }
    if (D[j] >= 128) {
      if (W[j] === 255) continue;                         // 濕透的沙：水穿過去
      A[i]--; W[j] = Math.min(255, W[j] + 2);
      markCell(w, x, y, z, true); markCell(w, x, yy, z);
      return true;
    }
    if (255 - D[j] - A[j] <= 0) return false;            // 底下是滿滿的水：滲不下去
    A[i]--; A[j]++;                                       // 底下是空的：滴下去
    markCell(w, x, y, z, true); markCell(w, x, yy, z, true);
    w.awake[((yy >> 4) * w.CZ + (z >> 4)) * w.CX + (x >> 4)] = AWAKE_STEPS;
    return true;
  }
  return false;
}

/* ---------- 海浪（見 開發筆記 D029）----------
   startWave 之後海面照時間升上去（rise）、停一下（hold）、退回海平面（fall），再留一段時間讓水流回去（tail）。
   - 漲的時候：從最靠海那一排往岸上找「水面以下、沒被沙擋住、連得到海」的格子（BFS），灌到水面那麼高。
     一步最多往岸上多走 speed 格，看起來是一片水衝上來；被城牆、沙堆擋住的後面灌不到，護城河連得到海就會灌滿。
     原本水的規則（D017）攤得太慢：水面升到 18 格，水只往岸上爬了約 10 格（2026-12-14 探針），所以漲的時候不靠它。
   - 退的時候：最靠海那兩排的水降回水面高度，岸上的水照原本的規則流回去、被沙吸走；坑裡的水留著。
   - 浪還在的時候多一條規則 surge：水旁邊比水高出一截的沙（城堡、沙堆的側面）會被打下來掉進水裡，越黏越打不動。
     平常倒水、噴水不會沖沙。時間用步數算（一秒 90 步），測試才押得住。 */
const WAVE = { rise: 100, hold: 45, fall: 150, tail: 200, speed: 0.4, reach: 46 };
const SURGE = { k: 18, minWater: 60, wall: 160 };   // k、wall 的取法見 D029（探針比過 k 7／12／18／30、wall 64／160）
const smooth01 = t => t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);
function waveLevel(w) {
  const v = w.wave;
  if (!v) return w.seaY;
  const t = v.t, a = WAVE.rise, b = a + WAVE.hold, c = b + WAVE.fall;
  const e = t < a ? smooth01(t / a) : t < b ? 1 : t < c ? 1 - smooth01((t - b) / WAVE.fall) : 0;
  return w.seaY + v.amp * e;
}
function startWave(w, amp) {
  w.wave = { t: 0, amp: amp, total: WAVE.rise + WAVE.hold + WAVE.fall + WAVE.tail };
  w.surged = 0;                               // 這一波打下來多少沙（測試、探針看）
  w.washed = 0;                               // 其中撒出網格、被海帶走的（沙量少掉的就是這些）
  w._spillT = -99;
}
/* 一格灌到水面 lv 要多少水（格子 y 佔 y-0.5～y+0.5；沙壓在格子底下，水從沙面往上算）。
   原本從格子底部算，水退到沙面時表面那格的沙上還會留一層水（最多半格），畫出來一窪一窪的（D032） */
function waterWant(w, i, y, lv) {
  const f = lv - (y - 0.5), room = 255 - w.D[i];
  if (f >= 1) return room;
  const t = Math.round(f * 255) - w.D[i];
  return t <= 0 ? 0 : Math.min(room, t);
}
function waveTick(w) {
  const v = w.wave;
  v.t++;
  if (v.t > v.total) { w.wave = null; return; }
  const lv = waveLevel(w);
  if (v.t <= WAVE.rise + WAVE.hold) { if (v.t & 1) flood(w, lv, Math.min(WAVE.reach, v.t * WAVE.speed)); return; }
  if (v.t - w._spillT >= 20) { spillHeights(w); w._spillT = v.t; }   // 沙會被浪打掉，隔一陣子重算
  if (v.t & 1) ebb(w, lv);
}
/* 每一柱的「溢出高度」：水要漲到多高才流得到海（從最靠海那一排往岸上 priority-flood，沿路最高的沙面）。
   沙灘的斜坡上＝那柱自己的沙面（水都流得下去）；坑、護城河＝坑邊最低的地方（低於它的水流不出去） */
function spillHeights(w) {
  const { NX, NZ } = w, n = NX * NZ;
  if (!w._spill) {
    w._spill = { h: new Float32Array(n), s: new Float32Array(n), b: new Float32Array(n), keep: new Uint8Array(n), done: new Uint8Array(n),
                 heap: new Int32Array(n * 4), key: new Float32Array(n * 4), q: new Int32Array(n) };
    for (let z = 0; z < NZ; z++) for (let x = 0; x < NX; x++) w._spill.b[z * NX + x] = baseH(w, x, z);
  }
  const sp = w._spill, h = sp.h, done = sp.done, heap = sp.heap, key = sp.key;
  for (let z = 0; z < NZ; z++) for (let x = 0; x < NX; x++) sp.s[z * NX + x] = surfaceY(w, x, z);
  done.fill(0);
  let size = 0;
  const push = (c, k) => {
    let j = size++;
    while (j > 0) { const p = (j - 1) >> 1; if (key[p] <= k) break; heap[j] = heap[p]; key[j] = key[p]; j = p; }
    heap[j] = c; key[j] = k;
  };
  const pop = () => {
    const top = heap[0], last = heap[--size], lk = key[size];
    let j = 0;
    for (;;) { let c = 2 * j + 1; if (c >= size) break; if (c + 1 < size && key[c + 1] < key[c]) c++; if (key[c] >= lk) break; heap[j] = heap[c]; key[j] = key[c]; j = c; }
    heap[j] = last; key[j] = lk;
    return top;
  };
  for (let x = 0; x < NX; x++) { const c = (NZ - 1) * NX + x; h[c] = sp.s[c]; done[c] = 1; push(c, h[c]); }
  while (size) {
    const c = pop(), z = (c / NX) | 0, x = c - z * NX, hc = h[c];
    for (let k = 0; k < 4; k++) {
      const nx = x + DIR4[k][0], nz = z + DIR4[k][1];
      if (nx < 0 || nz < 0 || nx >= NX || nz >= NZ) continue;
      const m = nz * NX + nx;
      if (done[m]) continue;
      done[m] = 1;
      h[m] = Math.max(hc, sp.s[m]);
      push(m, h[m]);
    }
  }
  /* 哪些坑留水：溢出高度一樣、連在一起、沙面在溢出高度以下的柱子算同一個坑，整個坑一起決定
     （一柱一柱決定的話，坑邊淺的那幾柱一直被抽水，坑中間的水流過去補，整個坑會漏光，D032）。
     坑裡有一柱「深 PUDDLE 以上、而且比原本的地形低 DUG 以上」（小朋友挖的）就整個留；沙灘本身起伏的凹槽不留 */
  const keep = sp.keep, q = sp.q, s = sp.s, b = sp.b;
  keep.fill(0); done.fill(0);
  for (let c0 = 0; c0 < n; c0++) {
    if (done[c0] || h[c0] - s[c0] <= 0.02) continue;
    let head = 0, tail = 0, any = false;
    done[c0] = 1; q[tail++] = c0;
    while (head < tail) {
      const c = q[head++], z = (c / NX) | 0, x = c - z * NX;
      if (h[c] - s[c] >= PUDDLE && s[c] < b[c] - DUG) any = true;
      for (let k = 0; k < 4; k++) {
        const nx = x + DIR4[k][0], nz = z + DIR4[k][1];
        if (nx < 0 || nz < 0 || nx >= NX || nz >= NZ) continue;
        const m = nz * NX + nx;
        if (done[m] || h[m] - s[m] <= 0.02 || h[m] !== h[c0]) continue;
        done[m] = 1; q[tail++] = m;
      }
    }
    if (any) for (let k = 0; k < tail; k++) keep[q[k]] = 1;
  }
}
/* 退：每一柱高過「溢出高度」和現在的水面的水，每次退三成，流回海裡。
   挖出來的坑、護城河（spillHeights 算的 keep）低於坑邊的水留著，之後照 D017 慢慢滲掉；
   其他的都退掉——沙灘本身高高低低的凹槽積的水留著的話，退完會留一條一條的水，而且停在網格邊上切齊（截圖，見 D029、D032） */
const PUDDLE = 0.6, DUG = 0.3;
function ebb(w, lv) {
  const { NX, NZ, NY, A, L } = w, sh = w._spill.h, ss = w._spill.s, keep = w._spill.keep;
  for (let z = 0; z < NZ; z++) for (let x = 0; x < NX; x++) {
    const c = z * NX + x;
    const out = Math.max(keep[c] ? sh[c] : ss[c], lv);
    for (let y = Math.max(0, Math.floor(out - 0.5)); y < NY; y++) {
      const i = (y * NZ + z) * NX + x;
      if (!A[i]) continue;
      const want = waterWant(w, i, y, out);
      if (A[i] <= want) continue;
      A[i] = Math.max(want, A[i] - Math.max(3, Math.ceil(A[i] * 0.3)));
      markCell(w, x, y, z, true);
      w.awake[((y >> 4) * w.CZ + (z >> 4)) * w.CX + (x >> 4)] = AWAKE_STEPS;
    }
  }
}
/* 漲：從 z = NZ-1 那一排開始 BFS，走得到的格子（沙量 < 160、在水面以下）灌到水面高；最多走 maxD 步 */
function flood(w, lv, maxD) {
  const { NX, NZ, NY, D, A, L, N } = w;
  if (!w._flood) w._flood = { seen: new Uint32Array(N), q: new Int32Array(N), stamp: 0 };
  const fl = w._flood, seen = fl.seen, q = fl.q;
  const stamp = ++fl.stamp;
  const top = Math.min(NY - 1, Math.ceil(lv));
  const open = (i, y) => D[i] < 160 && y - 0.5 < lv && seen[i] !== stamp;
  let head = 0, tail = 0;
  const z = NZ - 1;
  for (let x = 0; x < NX; x++) for (let y = 0; y <= top; y++) {
    const i = (y * NZ + z) * NX + x;
    if (open(i, y)) { seen[i] = stamp; q[tail++] = i; }
  }
  for (let d = 0; d <= maxD && head < tail; d++) {
    const end = tail;
    for (; head < end; head++) {
      const i = q[head];
      const y = (i / L) | 0, r = i - y * L, zz = (r / NX) | 0, x = r - zz * NX;
      const want = waterWant(w, i, y, lv);
      if (A[i] < want) {
        A[i] = want;
        markCell(w, x, y, zz, true);
        w.awake[((y >> 4) * w.CZ + (zz >> 4)) * w.CX + (x >> 4)] = AWAKE_STEPS;
      }
      if (x > 0 && open(i - 1, y)) { seen[i - 1] = stamp; q[tail++] = i - 1; }
      if (x < NX - 1 && open(i + 1, y)) { seen[i + 1] = stamp; q[tail++] = i + 1; }
      if (zz > 0 && open(i - NX, y)) { seen[i - NX] = stamp; q[tail++] = i - NX; }
      if (zz < NZ - 1 && open(i + NX, y)) { seen[i + NX] = stamp; q[tail++] = i + NX; }
      if (y > 0 && open(i - L, y - 1)) { seen[i - L] = stamp; q[tail++] = i - L; }
      if (y < top && open(i + L, y + 1)) { seen[i + L] = stamp; q[tail++] = i + L; }
    }
  }
}
/* 浪打牆：打下來的沙被浪帶走，往海那邊撒開，落在離牆 4～14 格的地方
   （落在牆腳、或都落在同一圈的話會堆成一道堤把牆護住，浪就打不動了）。落在網格裡的沙量不變，撒出網格的被海帶走（w.washed） */
function surge(w, i, x, y, z) {
  const D = w.D, W = w.W, NX = w.NX, NZ = w.NZ, L = w.L;
  if (y + 1 >= w.NY) return false;
  let box = null;
  for (let k = 0; k < 4; k++) {
    const d = DIR4[k], nx = x + d[0], nz = z + d[1];
    if (nx < 0 || nz < 0 || nx >= NX || nz >= NZ) continue;
    const n = i + d[0] + d[1] * NX;
    if (D[n] < 128 || D[n + L] < SURGE.wall) continue;        // 旁邊那柱要比這格水高出一截（沙灘本身的緩坡不算）
    const t = Math.min(D[n], Math.round(SURGE.k * w.A[i] / 255 * (1.15 - cohesion(w, n)) * (0.6 + w.rand() * 0.8)));
    if (t <= 0) continue;
    if (!box) box = newBox();
    D[n] -= t;
    if (!D[n]) { W[n] = 0; w.F[n] = 0; w.S[n] = 0; }
    grow(box, nx, y, nz);
    w.surged += t;
    // 往「離開牆」加上「往海」的方向，隨機偏一點
    let ux = -d[0] + (w.rand() - 0.5) * 1.6, uz = -d[1] + 1.2 + (w.rand() - 0.5) * 1.6;
    const ul = Math.hypot(ux, uz) || 1, r = 4 + w.rand() * 10;
    const tx = Math.round(x + ux / ul * r), tz = Math.round(z + uz / ul * r);
    // 撒到網格外的被海帶走（夾回網格邊上的話，會在最靠海那一排堆出一道沙丘擋住下一道浪，D032）
    if (tx < 0 || tz < 0 || tx >= NX || tz >= NZ) { w.washed += t; continue; }
    const put = dropOn(w, tx, tz, t, 255, 40, box);
    if (put < t) addSand(w, n, t - put, 255, 40);              // 放不下（堆到頂了）就放回去
  }
  if (box) touchGrown(w, box);
  return !!box;
}

/* ---------- 浪沖小東西（見 開發筆記 D039）----------
   小東西不在格子裡（D027），這裡只有「浪會把它帶到哪」的規則，吃一個 { kind, x, y, z, … } 的物件（網格座標），不碰畫面。
   lift：水多深才浮起來；draft：浮著的時候吃水多深；pull：退浪時被往海裡拖的力道；沒列的（小石頭）太重，浪沖不動 */
const WASH = { shell: { lift: 0.45, draft: 0.2, pull: 1 }, star: { lift: 0.45, draft: 0.15, pull: 1 }, flag: { lift: 1.3, draft: 0.1, pull: 0.7 } };
const WASH_IN = 0.16, WASH_OUT = 0.2, WASH_DRY = 0.25;   // 一步往岸上推、往海裡拖多遠（格）；水比這個淺就擱淺
/* (x, z) 那一柱、高度 y 附近的水：out.top 水面、out.floor 水底的沙面；沒有水時 top = floor。
   只算大半是空的格子（沙 < 128）：泡水的沙牆裡也有水，算進去的話貝殼會穿過沙牆漂走（M23 抓到的） */
function waterAt(w, x, y, z, out) {
  const { NX, NY, NZ, D, A } = w, xi = Math.round(x), zi = Math.round(z);
  out.top = out.floor = y;
  if (xi < 0 || zi < 0 || xi >= NX || zi >= NZ) {             // 網格外：海面、地形公式
    out.floor = baseH(w, x, z); out.top = Math.max(out.floor, waveLevel(w));
    return out;
  }
  const at = c => (c * NZ + zi) * NX + xi, wet = c => c >= 0 && c < NY && A[at(c)] > 0 && D[at(c)] < 128;
  const c0 = Math.floor(y + 0.5);
  let c = wet(c0) ? c0 : wet(c0 + 1) ? c0 + 1 : wet(c0 - 1) ? c0 - 1 : -1;
  if (c < 0) return out;
  let b = c;
  while (wet(c + 1)) c++;
  while (wet(b - 1)) b--;
  if (b > 0 && A[at(b - 1)] > 0) b--;                         // 水底那一格：下半是沙、上半是水
  out.top = c - 0.5 + (D[at(c)] + A[at(c)]) / 255;
  out.floor = b - 0.5 + D[at(b)] / 255;
  return out;
}
const WT = { top: 0, floor: 0 }, WN = { top: 0, floor: 0 };
/* 一步：浪來的時候跟模擬一起走（sim.step 之後叫）。回傳這一步發生的事：
   'lift' 浮起來、'strand' 擱淺（底下的沙面由 props.js 放下去）、'out' 被帶到海裡不見了，其他 null。
   p.gift：浪帶來的（props.js 放在網格外的海上），漲的時候往 (p.tx, p.tz) 走，退的時候不太會被拖回去 */
function washStep(w, p) {
  const s = WASH[p.kind], v = w.wave, NX = w.NX, NZ = w.NZ;
  if (!s || p.held) return null;
  if (!v) {                                                   // 浪過了還浮著（坑、護城河裡）：沉下去
    if (!p.afloat) return null;
    p.afloat = false;
    return p.z > NZ - 1 ? 'out' : 'strand';
  }
  waterAt(w, p.x, p.y, p.z, WT);
  const deep = WT.top - WT.floor, up = v.t <= WAVE.rise + WAVE.hold;
  let ev = null;
  if (!p.afloat) {
    if (deep < s.lift || v.t - p.rest >= 0 && v.t - p.rest < 40) return null;   // 剛擱淺的先躺一下，不然水一晃就一直浮起來、掉下去
    p.afloat = true; p.vx = 0; p.vz = 0; ev = 'lift';
  } else if (deep < WASH_DRY && p.z <= NZ - 1) { p.afloat = false; p.rest = v.t; return 'strand'; }
  // 想往哪邊漂：漲的時候往岸上（越來越慢），退的時候往海裡；左右各自晃一點，才不會一整排一起走
  const ph = p.phase || 0;
  let tx = Math.sin(ph + v.t * 0.06) * 0.04, tz;
  if (up) {
    const left = Math.max(10, WAVE.rise + WAVE.hold - v.t);
    if (p.gift) { tx = (p.tx - p.x) / left; tz = Math.max(-0.5, Math.min(0.1, (p.tz - p.z) / left)); }
    else tz = -WASH_IN * left / (WAVE.rise + WAVE.hold);
  } else tz = WASH_OUT * (p.gift ? 0.25 : s.pull) * (0.9 + 0.2 * Math.abs(Math.sin(ph))) * Math.min(1, (v.t - WAVE.rise - WAVE.hold) / 30);
  p.vx += (tx - p.vx) * 0.1; p.vz += (tz - p.vz) * 0.1;
  // 前面沒有水（沙牆、還沒濕的沙灘）就過不去：先試斜著走，再試只走一個方向。
  // 頭上還要有兩格空的：泡水的沙牆裡會滲出一格高的縫（D029），不擋的話貝殼會從縫裡鑽過沙牆（M23 抓到的）
  const can = (x, z) => {
    if (x < 1 || x > NX - 2 || z < 1) return false;
    if (z > NZ - 1) return true;                              // 出了網格就一路往外漂（海退了那裡很淺，擋著會卡在岸邊）
    waterAt(w, x, p.y, z, WN);
    if (WN.top - WN.floor < WASH_DRY) return false;
    const xi = Math.round(x), zi = Math.round(z), c = Math.floor(p.y + 0.5);
    return sampleD(w, xi, c + 1, zi) < 128 && sampleD(w, xi, c + 2, zi) < 128;
  };
  if (can(p.x + p.vx, p.z + p.vz)) { p.x += p.vx; p.z += p.vz; }
  else if (can(p.x, p.z + p.vz)) { p.z += p.vz; p.vx = 0; }
  else if (can(p.x + p.vx, p.z)) { p.x += p.vx; p.vz = 0; }
  else { p.vx = 0; p.vz = 0; }
  // 浮在水面上一上一下；出了網格越漂越沉
  waterAt(w, p.x, p.y, p.z, WT);
  const y = WT.top - s.draft + Math.sin(ph + v.t * 0.12) * 0.12 - Math.max(0, up ? 0 : p.z - NZ - 4) * 0.25;
  p.y += (y - p.y) * 0.35;
  if (!up && p.z > NZ + 12) { p.afloat = false; return 'out'; }
  return ev;
}

/* 地下水：挖到海平面以下的洞，洞底慢慢滲水上來（見 D017） */
function spring(w, i, x, y, z) {
  if (w.D[i] >= 200) return false;
  const room = 255 - w.D[i] - w.A[i];
  if (room <= 0) return false;
  w.A[i] += Math.min(room, 10);
  markCell(w, x, y, z, true);
  return true;
}

function stepChunk(w, cx, cy, cz) {
  const { NX, NZ, D, A } = w;
  const x0 = cx * CH, y0 = cy * CH, z0 = cz * CH;
  const flip = w.tick & 1;
  const springY = w.springs ? w.seaY : 0;
  let changed = false;
  for (let y = y0; y < y0 + CH; y++) {
    for (let zk = 0; zk < CH; zk++) {
      const z = flip ? z0 + CH - 1 - zk : z0 + zk;
      for (let k = 0; k < CH; k++) {
        const x = flip ? x0 + CH - 1 - k : x0 + k;
        const i = (y * NZ + z) * NX + x;
        if (D[i] && sandCell(w, i, x, y, z)) changed = true;
        if (A[i] && waterCell(w, i, x, y, z)) changed = true;
        if (y < springY && spring(w, i, x, y, z)) changed = true;
      }
    }
  }
  return changed;
}

/* 一步：從下往上算醒著的區塊（沙一步最多掉一格） */
function step(w) {
  w.tick++;
  if (w.wave) waveTick(w);
  const { CX, CY, CZ, awake } = w;
  let active = 0;
  for (let cy = 0; cy < CY; cy++) for (let cz = 0; cz < CZ; cz++) for (let cx = 0; cx < CX; cx++) {
    const ci = (cy * CZ + cz) * CX + cx;
    if (!awake[ci]) continue;
    active++;
    w._slow = 0;
    if (stepChunk(w, cx, cy, cz)) wakeAround(w, cx, cy, cz);
    else if (!w._slow) awake[ci]--;             // 有水等著往下滲（D033）：醒著等，不叫醒旁邊
  }
  return active;
}

/* ============================================================
   工具：都只改格子，畫面、動畫在 tools.js（見 D018）
   座標一律是網格座標（格），dir 是單位向量
   ============================================================ */
function forBall(w, cx, cy, cz, r, fn) {
  const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(w.NX - 1, Math.ceil(cx + r));
  const y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(w.NY - 1, Math.ceil(cy + r));
  const z0 = Math.max(0, Math.floor(cz - r)), z1 = Math.min(w.NZ - 1, Math.ceil(cz + r));
  for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
    const dx = x - cx, dy = y - cy, dz = z - cz;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (d <= r) fn((y * w.NZ + z) * w.NX + x, d, x, y, z);
  }
  touchBox(w, cx - r, cy - r, cz - r, cx + r, cy + r, cz + r);
}

/* 小鏟子挖一鏟：以表面往裡一點為中心挖一顆球，回傳挖起來的沙量、平均濕度、球心 */
function dig(w, px, py, pz, dx, dy, dz, r) {
  const cx = px + dx * r * 0.45, cy = py + dy * r * 0.45, cz = pz + dz * r * 0.45;
  let mass = 0, wet = 0;
  forBall(w, cx, cy, cz, r, (i, d) => {
    const D = w.D[i]; if (!D) return;
    const f = d < r - 1.2 ? 1 : (r - d) / 1.2;
    const t = Math.min(D, Math.round(D * f));
    if (!t) return;
    mass += t; wet += w.W[i] * t;
    w.D[i] -= t;
    if (!w.D[i]) { w.W[i] = 0; w.F[i] = 0; w.S[i] = 0; }
  });
  return { mass, wet: mass ? wet / mass : 0, cx, cy, cz };
}
/* 一顆球裡有多少沙（挖完之後看洞有沒有被塌下來的沙填回去） */
function massNear(w, px, py, pz, r) {
  let sum = 0;
  const x0 = Math.max(0, Math.floor(px - r)), x1 = Math.min(w.NX - 1, Math.ceil(px + r));
  const y0 = Math.max(0, Math.floor(py - r)), y1 = Math.min(w.NY - 1, Math.ceil(py + r));
  const z0 = Math.max(0, Math.floor(pz - r)), z1 = Math.min(w.NZ - 1, Math.ceil(pz + r));
  for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
    const dx = x - px, dy = y - py, dz = z - pz;
    if (dx * dx + dy * dy + dz * dz <= r * r) sum += w.D[(y * w.NZ + z) * w.NX + x];
  }
  return sum;
}

/* 倒沙：在點上方堆一團，沙量剛好等於 mass（放不下就往外擴），之後交給模擬塌成沙堆 */
function dump(w, px, py, pz, mass, wet) {
  let left = Math.round(mass);
  let r = Math.cbrt(left / 255 * 3 / (4 * Math.PI)) * 1.15 + 0.5;
  for (let tries = 0; left > 0 && tries < 8; tries++, r += 1) {
    const cy = py + r * 0.55;
    const cells = [];
    forBall(w, px, cy, pz, r, (i, d, x, y, z) => { cells.push(i); });
    cells.sort((a, b) => a - b);               // 從下往上填
    for (const i of cells) {
      if (left <= 0) break;
      const room = 255 - w.D[i];
      if (room <= 0) continue;
      const t = Math.min(room, left);
      addSand(w, i, t, wet, 40);               // 倒出來的沙是鬆的
      left -= t;
    }
  }
  return Math.round(mass) - left;
}

/* 小手拍一下（見 D018）：手往裡壓 1.2 格，凸出那個平面的沙推去填旁邊的凹處（量不變），表面那層壓實。
   凹處要「背後貼著實心的沙」才收（往上拍＝底下有沙、拍牆＝牆裡有沙），不然會把沙推到半空中。 */
function press(w, px, py, pz, nx, ny, nz, r, strength) {
  const depth = 1.2 * strength;
  const qx = px - nx * depth, qy = py - ny * depth, qz = pz - nz * depth;   // 壓下去之後的平面
  const give = [], take = [];
  forBall(w, px, py, pz, r, (i, d, x, y, z) => {
    const s = (x - qx) * nx + (y - qy) * ny + (z - qz) * nz;               // >0：凸出平面
    const fall = 1 - d / r;
    if (w.D[i] && s > 0.25) give.push([i, s, fall]);
    else if (s <= 0 && s > -1.5 && w.D[i] < 255) {
      const bx = Math.round(x - nx), by = Math.round(y - ny), bz = Math.round(z - nz);
      if (by < 0 || (bx >= 0 && by < w.NY && bz >= 0 && bx < w.NX && bz < w.NZ && w.D[(by * w.NZ + bz) * w.NX + bx] >= 200)) take.push([i, s]);
    }
    if (w.D[i] && s > -2 && s <= 1.5) w.F[i] = Math.min(255, w.F[i] + Math.round(70 * fall * strength));
  });
  give.sort((a, b) => b[1] - a[1]);            // 最凸的先推
  take.sort((a, b) => a[1] - b[1]);            // 最凹的先填
  let k = 0;
  for (const [i, s, fall] of give) {
    let t = Math.round(w.D[i] * Math.min(1, fall * strength * 1.5));
    while (t > 0 && k < take.length) {
      const j = take[k][0];
      const room = 255 - w.D[j];
      if (room <= 0) { k++; continue; }
      const m = Math.min(room, t, w.D[i]);
      if (m <= 0) break;
      moveSand(w, i, j, m, 1.3);
      t -= m;
    }
    if (k >= take.length) break;
  }
}

/* 小水桶倒水：加在點上方，回傳實際倒進去的量 */
function pour(w, px, py, pz, amount) {
  let left = Math.round(amount);
  forBall(w, px, py + 2.5, pz, 1.8, i => {
    if (left <= 0) return;
    const room = 255 - w.D[i] - w.A[i];
    if (room <= 0) return;
    const t = Math.min(room, left);
    w.A[i] += t; left -= t;
  });
  return Math.round(amount) - left;
}
/* 小水桶舀水：從水窪裡拿 */
function takeWater(w, px, py, pz, r, want) {
  let got = 0;
  forBall(w, px, py, pz, r, i => {
    if (got >= want || !w.A[i]) return;
    const t = Math.min(w.A[i], want - got);
    w.A[i] -= t; got += t;
  });
  return got;
}

/* ---------- 一柱沙的頂端：耙子、篩子用（從上往下找，所以隧道頂也算頂端） ---------- */
function topY(w, x, z) {
  for (let y = w.NY - 1; y >= 0; y--) if (w.D[(y * w.NZ + z) * w.NX + x]) return y;
  return -1;
}
/* 沙面高度：壓實的一柱，最上面那格的沙量就是表面在格子裡的位置（跟 colD 反過來算） */
function surfaceY(w, x, z) {
  const y = topY(w, x, z);
  return y < 0 ? -0.5 : y + w.D[(y * w.NZ + z) * w.NX + x] / 255 - 0.5;
}
/* 把沙放在一柱的頂上（從最上面那格沒滿的地方往上補），回傳放進去的量 */
function dropOn(w, x, z, t, wet, firm, box) {
  x = Math.max(0, Math.min(w.NX - 1, x)); z = Math.max(0, Math.min(w.NZ - 1, z));
  let y = Math.max(0, topY(w, x, z)), left = t;
  for (; left > 0 && y < w.NY; y++) {
    const i = (y * w.NZ + z) * w.NX + x;
    const room = 255 - w.D[i];
    if (room <= 0) continue;
    const m = Math.min(room, left);
    addSand(w, i, m, wet, firm);
    left -= m;
    if (box) grow(box, x, y, z);
  }
  return t - left;
}
/* 從一柱的頂上拿走沙（從最上面往下拿），回傳 [拿到的量, 濕度×量] */
function takeTop(w, x, z, t, box) {
  let got = 0, wet = 0;
  for (let y = topY(w, x, z); y >= 0 && got < t; y--) {
    const i = (y * w.NZ + z) * w.NX + x;
    const m = Math.min(w.D[i], t - got);
    got += m; wet += w.W[i] * m;
    w.D[i] -= m;
    if (!w.D[i]) { w.W[i] = 0; w.F[i] = 0; w.S[i] = 0; }
    if (box) grow(box, x, y, z);
  }
  return [got, wet];
}
const newBox = () => [1e9, 1e9, 1e9, -1e9, -1e9, -1e9];
function grow(b, x, y, z) {
  if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y; if (z < b[2]) b[2] = z;
  if (x > b[3]) b[3] = x; if (y > b[4]) b[4] = y; if (z > b[5]) b[5] = z;
}
const touchGrown = (w, b) => { if (b[3] >= b[0]) touchBox(w, b[0], b[1], b[2], b[3], b[4], b[5]); };

/* 耙子（見 開發筆記 D020）：一排耙齒從 a 拖到 b。每走一小步，把橫跨耙子的一條窄帶整理成「齒下是溝、齒跟齒中間是埂」的波浪：
   比波浪高的柱子把沙分給比波浪低的柱子（沙量不變）。波浪以那條窄帶的平均沙面為準，同一個地方來回耙不會越挖越深；
   跟點的地方高低差太多的柱子（沙堡、洞）不碰。 */
const RAKE = { tines: 5, gap: 4.4, amp: 1.0 };   // 齒距拉寬一點：乾沙最陡 34 度，波浪太密會塌平（見 D020）
function rake(w, ax, az, bx, bz, hy) {
  const dx = bx - ax, dz = bz - az, len = Math.hypot(dx, dz);
  if (len < 1e-3) return 0;
  const ux = dx / len, uz = dz / len;           // 拖的方向
  const n = Math.max(1, Math.ceil(len / 0.7));
  const box = newBox();
  let moved = 0;
  for (let s = 1; s <= n; s++) moved += rakeStrip(w, ax + dx * s / n, az + dz * s / n, ux, uz, hy, box);
  touchGrown(w, box);
  return moved;
}
function rakeStrip(w, cx, cz, ux, uz, hy, box) {
  const half = RAKE.tines / 2 * RAKE.gap, reach = half + 1;
  const cols = [];
  let sum = 0;
  for (let z = Math.floor(cz - reach); z <= Math.ceil(cz + reach); z++) for (let x = Math.floor(cx - reach); x <= Math.ceil(cx + reach); x++) {
    if (x < 0 || z < 0 || x >= w.NX || z >= w.NZ) continue;
    const ox = x - cx, oz = z - cz;
    const along = ox * ux + oz * uz, side = oz * ux - ox * uz;   // side：沿著耙齒排的位置
    if (Math.abs(along) > 0.55 || Math.abs(side) > half) continue;
    const h = surfaceY(w, x, z);
    if (Math.abs(h - hy) > 3) continue;
    cols.push([x, z, side, h]); sum += h;
  }
  if (!cols.length) return 0;
  const mean = sum / cols.length;
  const give = [], take = [];
  let G = 0, T = 0;
  for (const c of cols) {
    // 齒在 side = (k - 2) × gap：那裡是溝（cos = 1），齒跟齒中間是埂
    const goal = mean - RAKE.amp * Math.cos(2 * Math.PI * (c[2] / RAKE.gap + (RAKE.tines - 1) / 2));
    const d = (c[3] - goal) * 255;
    if (d > 13) { give.push([c[0], c[1], d]); G += d; }
    else if (d < -13) { take.push([c[0], c[1], -d]); T += -d; }
  }
  const m = Math.min(G, T);
  if (m < 1 || !take.length) return 0;
  let got = 0, wet = 0;
  for (const g of give) { const r = takeTop(w, g[0], g[1], Math.round(g[2] * m / G), box); got += r[0]; wet += r[1]; }
  if (!got) return 0;
  const wt = Math.round(wet / got);
  let left = got;
  for (let k = 0; k < take.length && left > 0; k++) {
    const t = k === take.length - 1 ? left : Math.min(left, Math.round(take[k][2] * got / T));
    left -= dropOn(w, take[k][0], take[k][1], t, wt, 50, box);
  }
  if (left > 0) dropOn(w, give[0][0], give[0][1], left, wt, 50, box);   // 放不下的放回去（沙量不變）
  return got;
}

/* 水道鏟（見 開發筆記 D035）：按住從 a 拖到 b，挖出一條 U 形的溝，挖起來的沙堆在兩邊當堤（沙量不變），水倒進去會沿著溝流。
   溝底＝拖的時候滑鼠指到的沙面（ha→hb，指的是前面還沒挖的地方）往下 depth 格，所以溝底跟著地形走。
   同一條再拖一次，堤滿了放不下的沙會放回溝裡，所以加深不多（要更深用鏟子）。
   比指到的地方高出 TALL 格的柱子（沙堡、城牆）不挖，拖過去不會把城堡削掉 */
/* 堤最多比溝邊的沙面（hy）高 bankH 格，放不下就往外一柱一柱放（最遠到溝邊外 bank 格）：
   原本一份一份疊在溝邊幾柱的頂上，靠海的濕沙黏、疊多高都站得住，拖兩次就冒出一根根細高的沙柱（截圖，D035） */
const TRENCH = { half: 2.6, depth: 3.0, bank: 8, bankH: 1.6, tall: 4 };
function trench(w, ax, az, bx, bz, ha, hb) {
  const dx = bx - ax, dz = bz - az, len = Math.hypot(dx, dz);
  if (len < 1e-3) return 0;
  const ux = dx / len, uz = dz / len;
  const n = Math.max(1, Math.ceil(len / 0.7));
  const box = newBox();
  let moved = 0;
  for (let s = 1; s <= n; s++) moved += trenchStrip(w, ax + dx * s / n, az + dz * s / n, ux, uz, ha + (hb - ha) * s / n, box);
  touchGrown(w, box);
  return moved;
}
function trenchStrip(w, cx, cz, ux, uz, hy, box) {
  const half = TRENCH.half, outer = half + TRENCH.bank, reach = Math.ceil(outer + 1);
  const dig = [], banks = [[], []];
  let low = Infinity;
  for (let z = Math.floor(cz - reach); z <= Math.ceil(cz + reach); z++) for (let x = Math.floor(cx - reach); x <= Math.ceil(cx + reach); x++) {
    if (x < 0 || z < 0 || x >= w.NX || z >= w.NZ) continue;
    const ox = x - cx, oz = z - cz, along = Math.abs(ox * ux + oz * uz);
    if (along > 3) continue;
    const side = oz * ux - ox * uz, a = Math.abs(side);
    // 堤的上限照「兩邊沙面最低的地方」算（前後 3 排，前面還沒堆到），不照溝底：同一條再拖一次（指到的是溝底）挖起來的沙才放得下，堤變寬不變高。
    // 只看這一段那一兩排的話，前一段剛把這排的堤墊高，基準跟著爬，拖兩次堤會比旁邊高 3 格（探針）
    if (a > half && a <= outer) { const s = surfaceY(w, x, z); if (s >= hy - 1 && s < low) low = s; }
    if (along > 0.55) continue;
    if (a <= half) dig.push([x, z, side]);
    else if (a <= outer) banks[side > 0 ? 1 : 0].push([x, z, a]);
  }
  banks[0].sort((p, q) => p[2] - q[2]); banks[1].sort((p, q) => p[2] - q[2]);   // 離溝近的先放
  const cap = Math.max(hy, low === Infinity ? hy : low) + TRENCH.bankH;
  let moved = 0;
  for (const [x, z, side] of dig) {
    const h = surfaceY(w, x, z);
    if (h > hy + TRENCH.tall) continue;
    const goal = hy - TRENCH.depth * (1 - 0.45 * (side / half) * (side / half));
    const t = Math.round((h - goal) * 255);
    if (t < 8) continue;
    const [got, wsum] = takeTop(w, x, z, t, box);
    if (!got) continue;
    const wet = Math.round(wsum / got);
    let left = got;
    for (const bk of side > 0 ? [banks[1], banks[0]] : [banks[0], banks[1]]) {   // 這邊放滿了（或是網格邊上）放另一邊
      for (let k = 0; k < bk.length && left > 0; k++) {
        const s = surfaceY(w, bk[k][0], bk[k][1]);
        if (s < hy - 1) continue;                              // 旁邊已經挖好的水道、洞不去填它（兩條水道交叉才不會互相填掉）
        const room = Math.round((cap - s) * 255);
        if (room > 0) left -= dropOn(w, bk[k][0], bk[k][1], Math.min(left, room), wet, 50, box);
      }
    }
    if (left > 0) dropOn(w, x, z, left, wet, 50, box);       // 都放不下就放回去（沙量不變）
    moved += got - left;
  }
  return moved;
}

/* 篩子灑沙（見 D020）：在半徑 r 的圓裡隨機挑柱子，一小份一小份落在頂上，灑出來是鬆的沙 */
function sprinkle(w, px, pz, mass, wet, r) {
  let left = Math.round(mass);
  const box = newBox();
  while (left > 0) {
    const a = w.rand() * Math.PI * 2, rr = r * Math.sqrt(w.rand());
    const got = dropOn(w, Math.round(px + Math.cos(a) * rr), Math.round(pz + Math.sin(a) * rr), Math.min(32, left), wet, 30, box);
    if (!got) break;                              // 堆到網格頂了
    left -= got;
  }
  touchGrown(w, box);
  return Math.round(mass) - left;
}

/* ---------- 塑膠模具：造型用帶號距離（負的在裡面），單位是格，ly 從沙面往上量 ---------- */
function sdStar(x, z, ro, ri) {
  // 五角星（iq 的寫法）：ro 外徑、ri 內徑
  const n = 5, an = Math.PI / n;
  let a = Math.atan2(x, z) + Math.PI;
  const r = Math.hypot(x, z);
  a = ((a % (2 * an)) + 2 * an) % (2 * an) - an;
  const px = Math.cos(a) * r, pz = Math.abs(Math.sin(a) * r);
  // 線段 (ro,0)-(ri cos an, ri sin an) 的距離
  const ax = ro, az = 0, bx = ri * Math.cos(an), bz = ri * Math.sin(an);
  const ex = bx - ax, ez = bz - az, wx = px - ax, wz = pz - az;
  const h = Math.max(0, Math.min(1, (wx * ex + wz * ez) / (ex * ex + ez * ez)));
  const dx = wx - ex * h, dz = wz - ez * h;
  const d = Math.hypot(dx, dz);
  return (wx * ez - wz * ex) < 0 ? -d : d;      // 跟原點在線段同一側＝在星星裡面（負的）
}
const MOLDS = {
  tower: {
    name: '城堡塔', r: 9, h: 15,
    sd(x, y, z) {
      const rad = Math.hypot(x, z);
      const rr = 7.2 - Math.max(0, y) * 0.12;
      let body = Math.max(rad - rr, y - 12);
      const groove = Math.hypot(rad - rr, y - 6) - 0.7;               // 腰上一圈凹槽
      body = Math.max(body, -groove);
      const rt = 7.2 - 12 * 0.12;
      const ang = Math.cos(6 * Math.atan2(z, x));
      let mer = Math.max(rad - rt, (rt - 2.4) - rad, y - 14.6, 11.5 - y, -ang * 2.2);   // 頂上 6 個城垛
      return Math.min(body, mer);
    },
  },
  wall: {
    name: '城牆', r: 9, h: 10,
    sd(x, y, z) {
      const bx = Math.abs(x) - 7.5, bz = Math.abs(z) - 2.2;
      let body = Math.max(bx, bz, y - 7);
      const m = Math.abs((((x + 7.5) % 5) + 5) % 5 - 2.5) - 1.3;          // 一段一個城垛
      const mer = Math.max(bx, bz, y - 9.2, 6.5 - y, -m);
      return Math.min(body, mer);
    },
  },
  star: {
    name: '星星', r: 9, h: 6,
    sd(x, y, z) {
      const s = sdStar(x, z, 8.2, 3.6);
      const top = 3.2 + Math.min(1.8, Math.max(0, -s) * 0.45);           // 中間高、尖角低
      return Math.max(s, y - top);
    },
  },
  shell: {
    name: '貝殼', r: 9, h: 6,
    sd(x, y, z) {
      const zz = z + 3.5;                                                 // 殼的根部在後面
      const rad = Math.hypot(x, zz);
      const th = Math.atan2(x, zz);                                       // 0 朝前
      const R = 7.6 + 0.45 * Math.cos(th * 9);
      let foot = Math.max(rad - R, (Math.abs(th) - 1.15) * Math.max(rad, 2));
      const ear = Math.max(Math.abs(x) - 3, Math.abs(zz - 0.6) - 1.4);   // 根部兩邊的小耳朵
      foot = Math.min(foot, ear);
      const top = 3.6 * (1 - (rad / 8.5) * (rad / 8.5)) + 0.55 * Math.cos(th * 9) * Math.min(1, rad / 4) + 0.6;
      return Math.max(foot, y - top);
    },
  },
};

/* 壓模具：造型範圍內補滿濕、壓實的沙；腳底往下延伸 3 格接到地面 */
function stamp(w, mold, px, py, pz, yaw) {
  const m = typeof mold === 'string' ? MOLDS[mold] : mold;
  const cs = Math.cos(yaw), sn = Math.sin(yaw);
  const R = m.r + 1;
  let added = 0;
  const x0 = Math.max(0, Math.floor(px - R)), x1 = Math.min(w.NX - 1, Math.ceil(px + R));
  const z0 = Math.max(0, Math.floor(pz - R)), z1 = Math.min(w.NZ - 1, Math.ceil(pz + R));
  const y0 = Math.max(0, Math.floor(py - 4)), y1 = Math.min(w.NY - 1, Math.ceil(py + m.h + 1));
  for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
    const rx = x - px, rz = z - pz;
    const lx = rx * cs - rz * sn, lz = rx * sn + rz * cs;
    const ly = y - (py - 1);
    if (ly < -3) continue;
    const sd = m.sd(lx, Math.max(0, ly), lz);     // 沙面以下照底面的形狀往下延伸
    const fill = Math.max(0, Math.min(1, 0.5 - sd));
    if (fill <= 0) continue;
    const i = (y * w.NZ + z) * w.NX + x;
    const want = Math.round(fill * 255);
    if (want > w.D[i]) { added += want - w.D[i]; addSand(w, i, want - w.D[i], 235, 235); }
    if (fill > 0.3) { w.W[i] = Math.max(w.W[i], 235); w.F[i] = Math.max(w.F[i], 235); w.S[i] = 255; }
  }
  touchBox(w, x0, y0, z0, x1, y1, z1);
  return added;
}

/* ---------- 滑鼠點到哪：沿著射線取樣，碰到沙（或水、海）就停 ---------- */
function tri(w, px, py, pz, fn) {
  const x0 = Math.floor(px), y0 = Math.floor(py), z0 = Math.floor(pz);
  const fx = px - x0, fy = py - y0, fz = pz - z0;
  const c000 = fn(w, x0, y0, z0), c100 = fn(w, x0 + 1, y0, z0), c010 = fn(w, x0, y0 + 1, z0), c110 = fn(w, x0 + 1, y0 + 1, z0);
  const c001 = fn(w, x0, y0, z0 + 1), c101 = fn(w, x0 + 1, y0, z0 + 1), c011 = fn(w, x0, y0 + 1, z0 + 1), c111 = fn(w, x0 + 1, y0 + 1, z0 + 1);
  const a = c000 + (c100 - c000) * fx, b = c010 + (c110 - c010) * fx;
  const c = c001 + (c101 - c001) * fx, d = c011 + (c111 - c011) * fx;
  const e = a + (b - a) * fy, f = c + (d - c) * fy;
  return e + (f - e) * fz;
}
function raycast(w, ox, oy, oz, dx, dy, dz, maxT, skipWater) {
  maxT = maxT || 600;
  let t = 0;
  const top = w.NY + 1;
  if (oy > top) { if (dy >= 0) return null; t = (oy - top) / -dy; }
  const st = 0.35;
  let pt = t;
  for (; t < maxT; t += st) {
    const x = ox + dx * t, y = oy + dy * t, z = oz + dz * t;
    if (y < -2) return null;
    const inGrid = x >= 0 && x <= w.NX - 1 && z >= 0 && z <= w.NZ - 1;
    if (y < w.seaY && !inGrid && baseH(w, x, z) < w.seaY) {
      const ts = (w.seaY - oy) / dy;
      return { kind: 'sea', t: ts, x: ox + dx * ts, y: w.seaY, z: oz + dz * ts, nx: 0, ny: 1, nz: 0, inGrid: false };
    }
    if (!skipWater && inGrid && tri(w, x, y, z, sampleA) >= 110) return finish('water', pt, t);
    if (tri(w, x, y, z, sampleD) >= 128) return finish('sand', pt, t);
    pt = t;
  }
  return null;
  function finish(kind, a, b) {
    const fn = kind === 'sand' ? sampleD : sampleA, iso = kind === 'sand' ? 128 : 110;
    for (let k = 0; k < 8; k++) {
      const m = (a + b) / 2;
      if (tri(w, ox + dx * m, oy + dy * m, oz + dz * m, fn) >= iso) b = m; else a = m;
    }
    const x = ox + dx * b, y = oy + dy * b, z = oz + dz * b;
    const e = 0.6;
    let gx = tri(w, x + e, y, z, sampleD) - tri(w, x - e, y, z, sampleD);
    let gy = tri(w, x, y + e, z, sampleD) - tri(w, x, y - e, z, sampleD);
    let gz = tri(w, x, y, z + e, sampleD) - tri(w, x, y, z - e, sampleD);
    let len = Math.hypot(gx, gy, gz);
    if (kind === 'water' || len < 1e-3) { gx = 0; gy = -1; gz = 0; len = 1; }
    return { kind, t: b, x, y, z, nx: -gx / len, ny: -gy / len, nz: -gz / len,
             inGrid: x >= 0 && x <= w.NX - 1 && z >= 0 && z <= w.NZ - 1 };
  }
}

function totals(w) {
  let sand = 0, water = 0;
  for (let i = 0; i < w.N; i++) { sand += w.D[i]; water += w.A[i]; }
  return { sand, water };
}
function awakeCount(w) { let n = 0; for (let i = 0; i < w.awake.length; i++) if (w.awake[i]) n++; return n; }

/* ---------- 存檔（見 D021）：整張格子原封不動轉成一串位元組；壓縮、存哪裡是 main.js 的事 ----------
   開頭 10 個位元組：'S' 'B'、格式版本、0、NX、NY、NZ（各 2 個位元組）；後面依序是 D、W、F、S、A、醒著的區塊。
   醒著的區塊也存：存的時候還在流的水、還在塌的沙，讀回來接著動。 */
const SNAP_VER = 1, SNAP_HEAD = 10;
const snapArrays = w => [w.D, w.W, w.F, w.S, w.A, w.awake];
function snapshot(w) {
  const out = new Uint8Array(SNAP_HEAD + w.N * 5 + w.awake.length);
  out[0] = 0x53; out[1] = 0x42; out[2] = SNAP_VER;
  out[4] = w.NX & 255; out[5] = w.NX >> 8; out[6] = w.NY & 255; out[7] = w.NY >> 8; out[8] = w.NZ & 255; out[9] = w.NZ >> 8;
  let o = SNAP_HEAD;
  for (const a of snapArrays(w)) { out.set(a, o); o += a.length; }
  return out;
}
/* 讀回來：格式、大小對不上就回 false，格子一格都不動；讀得進來回 { ox, oz }（貼在網格的哪裡）。
   比現在的網格小的存檔（玩的範圍放大之前存的 128×128，見 開發筆記 D038）：照地形的對法（baseH）貼在中間靠海那一塊，
   其他地方是一開始的沙灘。main.js 拿 ox、oz 把相機、小東西移過去 */
function restore(w, b) {
  if (!b || b.length < SNAP_HEAD || b[0] !== 0x53 || b[1] !== 0x42 || b[2] !== SNAP_VER) return false;
  const nx = b[4] | b[5] << 8, ny = b[6] | b[7] << 8, nz = b[8] | b[9] << 8;
  if (ny !== w.NY || nx > w.NX || nz > w.NZ || nx % CH || nz % CH || (w.NX - nx) % (2 * CH)) return false;
  const n = nx * ny * nz, cx = nx / CH, cz = nz / CH, chunks = cx * w.CY * cz;
  if (b.length !== SNAP_HEAD + n * 5 + chunks) return false;
  const ox = (w.NX - nx) / 2, oz = w.NZ - nz;
  if (ox === 0 && oz === 0) {
    let o = SNAP_HEAD;
    for (const a of snapArrays(w)) { a.set(b.subarray(o, o + a.length)); o += a.length; }
  } else {
    initBeach(w);
    let o = SNAP_HEAD;
    for (const a of snapArrays(w).slice(0, 5)) {
      for (let y = 0; y < ny; y++) for (let z = 0; z < nz; z++) {
        const s = o + (y * nz + z) * nx;
        a.set(b.subarray(s, s + nx), (y * w.NZ + z + oz) * w.NX + ox);
      }
      o += n;
    }
    for (let y = 0; y < w.CY; y++) for (let z = 0; z < cz; z++) for (let x = 0; x < cx; x++) {
      w.awake[(y * w.CZ + z + oz / CH) * w.CX + x + ox / CH] = b[o + (y * cz + z) * cx + x];
    }
  }
  w.dirty.fill(1); w.wdirty.fill(1);
  return { ox, oz };
}

/* ---------- 上一步（見 開發筆記 D026）----------
   每次要改沙灘之前 mark() 記下「現在的樣子」，undo() 回到最近記的那一個（記的那一刻的格子一格不差，連還在流的水、醒著的區塊）。
   不是每次都存整張（一張 3.9 MB）：手上只留一份最近記的整張 base，再往前的每一步只存「跟後一步不一樣的地方」。
   比對用 4 個位元組一組（Uint32），D、W、F、S、A 五張一起看，一組有不一樣就把五張的這一組都記下來（一組 24 位元組）。
   最多記 MAX 步、合起來不超過 MAX_BYTES（整平、讀檔那種整片都變的一步最多 4.7 MB），超過就丟最舊的。
   extra：main 要一起記的東西（工具裡的沙和水、擺在沙灘上的小東西），原封不動還回去。 */
function createHistory(w, opt) {
  opt = opt || {};
  const MAX = opt.max || 40, MAX_BYTES = opt.maxBytes || 64 * 1024 * 1024;
  const names = ['D', 'W', 'F', 'S', 'A'];
  const words = w.N >> 2;
  if (w.N & 3) throw new Error('格子數要是 4 的倍數');
  const live = names.map(k => new Uint32Array(w[k].buffer, w[k].byteOffset, words));
  const baseBytes = names.map(() => new Uint8Array(w.N));
  const base = baseBytes.map(b => new Uint32Array(b.buffer));
  let baseAwake = null, baseExtra = null, has = false;
  const recs = [];                 // recs[k]：把 base 往前推一步要改回去的地方
  let bytes = 0;

  function mark(extra) {
    if (!has) {
      for (let a = 0; a < 5; a++) baseBytes[a].set(w[names[a]]);
      has = true;
    } else {
      // 先數有幾組不一樣，再一次配好陣列
      let n = 0;
      for (let k = 0; k < words; k++) {
        if (live[0][k] !== base[0][k] || live[1][k] !== base[1][k] || live[2][k] !== base[2][k] || live[3][k] !== base[3][k] || live[4][k] !== base[4][k]) n++;
      }
      const at = new Uint32Array(n), old = new Uint32Array(n * 5);
      let j = 0;
      for (let k = 0; k < words && j < n; k++) {
        if (live[0][k] !== base[0][k] || live[1][k] !== base[1][k] || live[2][k] !== base[2][k] || live[3][k] !== base[3][k] || live[4][k] !== base[4][k]) {
          at[j] = k;
          for (let a = 0; a < 5; a++) { old[j * 5 + a] = base[a][k]; base[a][k] = live[a][k]; }
          j++;
        }
      }
      recs.push({ at, old, awake: baseAwake, extra: baseExtra, size: n * 24 + 512 });
      bytes += n * 24 + 512;
      while (recs.length > MAX - 1 || (bytes > MAX_BYTES && recs.length)) bytes -= recs.shift().size;
    }
    baseAwake = w.awake.slice();
    baseExtra = extra;
  }

  /* 回到最近記的那一步：只改跟現在不一樣的格子（標重建、叫醒），回傳那時候的 extra；沒得回就回 undefined */
  function undo() {
    if (!has) return undefined;
    const NX = w.NX, L = w.L;
    for (let k = 0; k < words; k++) {
      if (live[0][k] === base[0][k] && live[1][k] === base[1][k] && live[2][k] === base[2][k] && live[3][k] === base[3][k] && live[4][k] === base[4][k]) continue;
      for (let a = 0; a < 5; a++) live[a][k] = base[a][k];
      const i = k << 2, y = (i / L) | 0, z = ((i - y * L) / NX) | 0, x = i - y * L - z * NX;
      markCell(w, x, y, z); markCell(w, x, y, z, true);
      markCell(w, x + 3, y, z); markCell(w, x + 3, y, z, true);   // 一組 4 格可能跨到下一個區塊
    }
    w.awake.set(baseAwake);
    const extra = baseExtra;
    const r = recs.pop();
    if (r) {
      for (let j = 0; j < r.at.length; j++) { const k = r.at[j]; for (let a = 0; a < 5; a++) base[a][k] = r.old[j * 5 + a]; }
      baseAwake = r.awake; baseExtra = r.extra;
      bytes -= r.size;
    } else has = false;
    return extra;
  }

  return {
    mark, undo,
    get count() { return has ? recs.length + 1 : 0; },
    get bytes() { return bytes; },
    clear() { recs.length = 0; bytes = 0; has = false; baseAwake = baseExtra = null; },
  };
}

const api = {
  CH, createWorld, initBeach, step, baseH, colD, wetAt,
  sampleD, sampleW, sampleA, touchBox, surfaceY,
  dig, massNear, dump, press, pour, takeWater, stamp, MOLDS,
  rake, RAKE, sprinkle, trench, TRENCH,
  raycast, totals, awakeCount, snapshot, restore, createHistory,
  startWave, waveLevel, WAVE,
  washStep, waterAt, WASH,                                // 浪沖小東西（D039）
  sandAt: (w, x, y, z) => tri(w, x, y, z, sampleD),     // 任一點的沙量（內插，128 以上算在沙裡面；小東西判斷撐不撐得住用）
};
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else root.SandSim = api;
})(typeof window !== 'undefined' ? window : this);
