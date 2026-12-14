/* ============================================================
   mesher.js — 把 sim.js 的格子做成平滑的表面（naive surface nets）：不碰 three（見 開發筆記 D016）
   瀏覽器：window.SandMesher；node：module.exports

   一個 16³ 區塊做一份網格。surface nets：每個跨過等值面的小方塊放一個頂點（邊上交點的平均），
   每條跨過等值面的邊連成一個四邊形。法線用密度的梯度，所以隧道、拱門的裡面也是平滑的。
   區塊要用到隔壁兩格的取樣：低的那邊多一格方塊（四邊形要接 i-1 的頂點）、梯度再多一格。
   網格最外圈多做一格（取樣照地形公式），跟場景外的沙灘接得起來。
   ============================================================ */
(function (root) {
'use strict';

const ISO_SAND = 128;
/* 水的網格做的是「水＋沙」合起來的表面（見 D017）：水窪的邊剛好貼著沙；
   每個頂點另外帶「附近有多少水」，乾沙上的那部分在 shader 裡丟掉不畫 */
const ISO_WATER = 128;
const WATER_FULL = 40;      // 附近的水（平均後）有這麼多就算整片是水

/* 12 條邊：角落編號 bit0=x、bit1=y、bit2=z */
const EDGES = [];
for (let c = 0; c < 8; c++) for (let b = 0; b < 3; b++) if (!(c & (1 << b))) EDGES.push([c, c | (1 << b)]);

function createMesher(w) {
  const CH = w.CH, S = CH + 5, R = S + 1;
  return {
    S, CH,
    vals: new Float32Array(S * S * S), wets: new Float32Array(S * S * S), firms: new Float32Array(S * S * S),
    rv: new Float32Array(R * R * R), rw: new Float32Array(R * R * R), rf: new Float32Array(R * R * R),
    vidx: new Int32Array((CH + 2) * (CH + 2) * (CH + 2)),
    cap: 0, pos: null, nrm: null, col: null, wet: null, idx: null, icap: 0,
  };
}
function ensure(m, nv, ni) {
  if (nv > m.cap) {
    const cap = Math.max(nv, m.cap * 2, 4096);
    const grow = (a, k) => { const b = new Float32Array(cap * k); if (a) b.set(a); return b; };
    m.pos = grow(m.pos, 3); m.nrm = grow(m.nrm, 3); m.col = grow(m.col, 3); m.wet = grow(m.wet, 1);
    m.cap = cap;
  }
  if (ni > m.icap) {
    const icap = Math.max(ni, m.icap * 2, 8192);
    const b = new Uint32Array(icap); if (m.idx) b.set(m.idx); m.idx = b; m.icap = icap;
  }
}

function hash3(x, y, z) {
  let h = (x * 374761393 + y * 668265263 + z * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
/* 沙的顏色（sRGB 調好再轉線性，three 的頂點顏色當線性用）：乾＝淺暖色、濕＝深一點；ao 是遮蔽（1＝不暗） */
function sandColor(out, o, wet, firm, ao, gx, gy, gz) {
  const k = Math.pow(wet, 0.8);
  let r = 0.97 + (0.76 - 0.97) * k, g = 0.84 + (0.58 - 0.84) * k, b = 0.60 + (0.37 - 0.60) * k;
  if (firm > 0.72) { const f = (firm - 0.72) * 0.35; r += (1.0 - r) * f; g += (0.9 - g) * f; b += (0.72 - b) * f; }
  const n = (hash3(gx, gy, gz) - 0.5) * 0.07;
  out[o] = Math.pow(Math.max(0, (r + n) * ao), 2.2);
  out[o + 1] = Math.pow(Math.max(0, (g + n) * ao), 2.2);
  out[o + 2] = Math.pow(Math.max(0, (b + n * 0.8) * ao), 2.2);
}

/* 做一個區塊的網格；kind 'sand' 或 'water'。沒有表面回傳 null */
function meshChunk(m, w, sim, cx, cy, cz, kind) {
  const CH = w.CH, NX = w.NX, NY = w.NY, NZ = w.NZ;
  const water = kind === 'water';
  const iso = water ? ISO_WATER : ISO_SAND;
  const lox = cx * CH - (cx === 0 ? 1 : 0), loy = cy * CH - (cy === 0 ? 1 : 0), loz = cz * CH - (cz === 0 ? 1 : 0);
  const hix = cx * CH + CH, hiy = cy * CH + CH, hiz = cz * CH + CH;
  const nsx = hix - lox + 4, nsy = hiy - loy + 4, nsz = hiz - loz + 4;
  const sx0 = lox - 2, sy0 = loy - 2, sz0 = loz - 2;
  const vals = m.vals, wets = m.wets, firms = m.firms;

  /* 1) 取樣：先讀格子本身，再取 2×2×2 的平均（等於在格子的角上取樣，見 D016）。
     沙一柱一柱往下壓實，最上面那格沒滿；直接拿格子值內插的話，表面高度跟沙量不成正比
     （同樣多一點沙，有時高 0.002、有時高 0.008 格），緩坡上就會出現一圈一圈的條紋。
     取平均之後，壓實的一柱表面剛好在「沙量 / 255 - 0.5」，跟沙量成正比。 */
  /* 沙：rv＝沙量、rw＝濕度、rf＝壓實；水：rv＝水＋沙（最多 255）、rw＝水量 */
  const rv = m.rv, rw = m.rw, rf = m.rf;
  const nrx = nsx + 1, nry = nsy + 1, nrz = nsz + 1;
  let anyWater = 0;
  for (let k = 0; k < nrz; k++) for (let j = 0; j < nry; j++) {
    const gz = sz0 + k, gy = sy0 + j;
    let o = (k * nry + j) * nrx;
    const rowIn = gy >= 0 && gy < NY && gz >= 0 && gz < NZ;
    for (let i = 0; i < nrx; i++, o++) {
      const gx = sx0 + i;
      if (rowIn && gx >= 0 && gx < NX) {
        const gi = (gy * NZ + gz) * NX + gx;
        if (water) { const a = w.A[gi]; rw[o] = a; anyWater |= a; rv[o] = Math.min(255, a + w.D[gi]); }
        else { rv[o] = w.D[gi]; rw[o] = w.W[gi]; rf[o] = w.F[gi]; }
      } else if (water) { rv[o] = sim.sampleD(w, gx, gy, gz); rw[o] = 0; }
      else { rv[o] = sim.sampleD(w, gx, gy, gz); rw[o] = sim.sampleW(w, gx, gy, gz); rf[o] = 120; }
    }
  }
  if (water && !anyWater) return null;
  let mn = 1e9, mx = -1e9;
  const ry = nrx, rz = nrx * nry;
  for (let k = 0; k < nsz; k++) for (let j = 0; j < nsy; j++) {
    let o = (k * nsy + j) * nsx, r = (k * nry + j) * nrx;
    for (let i = 0; i < nsx; i++, o++, r++) {
      const v = (rv[r] + rv[r + 1] + rv[r + ry] + rv[r + ry + 1] + rv[r + rz] + rv[r + rz + 1] + rv[r + rz + ry] + rv[r + rz + ry + 1]) * 0.125;
      vals[o] = v;
      wets[o] = (rw[r] + rw[r + 1] + rw[r + ry] + rw[r + ry + 1] + rw[r + rz] + rw[r + rz + 1] + rw[r + rz + ry] + rw[r + rz + ry + 1]) * 0.125;
      if (!water) firms[o] = (rf[r] + rf[r + 1] + rf[r + ry] + rf[r + ry + 1] + rf[r + rz] + rf[r + rz + 1] + rf[r + rz + ry] + rf[r + rz + ry + 1]) * 0.125;
      if (v < mn) mn = v; if (v > mx) mx = v;
    }
  }
  if (mx < iso || mn >= iso) return null;

  /* 遮蔽：從頂點沿法線往外取樣，碰到越多沙越暗（隧道裡、牆角）。
     平地往外都是空的＝不暗；只看方塊周圍的話，表面一跨到上一層方塊取樣範圍就整個跳一格，平地會變一塊一塊的 */
  const rawD = (x, y, z) => (x >= 0 && x < NX && y >= 0 && y < NY && z >= 0 && z < NZ) ? w.D[(y * NZ + z) * NX + x] : sim.sampleD(w, x, y, z);
  function triD(px, py, pz) {
    const x0 = Math.floor(px), y0 = Math.floor(py), z0 = Math.floor(pz);
    const fx = px - x0, fy = py - y0, fz = pz - z0;
    const a = rawD(x0, y0, z0) * (1 - fx) + rawD(x0 + 1, y0, z0) * fx, b = rawD(x0, y0 + 1, z0) * (1 - fx) + rawD(x0 + 1, y0 + 1, z0) * fx;
    const c = rawD(x0, y0, z0 + 1) * (1 - fx) + rawD(x0 + 1, y0, z0 + 1) * fx, d = rawD(x0, y0 + 1, z0 + 1) * (1 - fx) + rawD(x0 + 1, y0 + 1, z0 + 1) * fx;
    return ((a * (1 - fy) + b * fy) * (1 - fz) + (c * (1 - fy) + d * fy) * fz);
  }
  function aoAt(px, py, pz, nx, ny, nz) {
    // 跟法線垂直的兩個方向
    let tx = ny * 1 - nz * 0, ty = nz * 0 - nx * 1, tz = 0;           // n × (0,0,1)
    if (tx * tx + ty * ty < 0.1) { tx = 0; ty = nz; tz = -ny; }        // n 幾乎朝 z 的時候改用 n × (1,0,0)
    let l = Math.hypot(tx, ty, tz); tx /= l; ty /= l; tz /= l;
    const ux = ny * tz - nz * ty, uy = nz * tx - nx * tz, uz = nx * ty - ny * tx;
    let s = 0;
    for (const d of [2.0, 4.0]) {
      s += triD(px + nx * d, py + ny * d, pz + nz * d);
      for (const [ax, ay, az] of [[tx, ty, tz], [-tx, -ty, -tz], [ux, uy, uz], [-ux, -uy, -uz]]) {
        s += triD(px + (nx * 0.75 + ax * 0.66) * d, py + (ny * 0.75 + ay * 0.66) * d, pz + (nz * 0.75 + az * 0.66) * d);
      }
    }
    const occ = s / (10 * 255);
    return Math.max(0.38, 1 - occ * 0.95);
  }

  /* 2) 每個跨過表面的小方塊放一個頂點 */
  const nvx = hix - lox + 1, nvy = hiy - loy + 1, nvz = hiz - loz + 1;
  const vidx = m.vidx;
  vidx.fill(-1, 0, nvx * nvy * nvz);
  const sxs = 1, sys = nsx, szs = nsx * nsy;
  let nv = 0, ni = 0;
  ensure(m, 2048, 4096);
  const cv = new Float64Array(8);
  for (let k = 0; k < nvz; k++) for (let j = 0; j < nvy; j++) for (let i = 0; i < nvx; i++) {
    const s = (k + 1) * szs + (j + 1) * sys + (i + 1);       // 這個方塊的 (0,0,0) 角
    let mask = 0;
    for (let c = 0; c < 8; c++) {
      const v = vals[s + (c & 1) * sxs + ((c >> 1) & 1) * sys + ((c >> 2) & 1) * szs];
      cv[c] = v; if (v >= iso) mask |= 1 << c;
    }
    if (mask === 0 || mask === 255) continue;
    let ax = 0, ay = 0, az = 0, cnt = 0;
    for (let e = 0; e < 12; e++) {
      const a = EDGES[e][0], b = EDGES[e][1];
      const ia = (mask >> a) & 1, ib = (mask >> b) & 1;
      if (ia === ib) continue;
      const t = (iso - cv[a]) / (cv[b] - cv[a]);
      ax += (a & 1) + (((b & 1) - (a & 1)) * t);
      ay += ((a >> 1) & 1) + ((((b >> 1) & 1) - ((a >> 1) & 1)) * t);
      az += ((a >> 2) & 1) + ((((b >> 2) & 1) - ((a >> 2) & 1)) * t);
      cnt++;
    }
    const fx = ax / cnt, fy = ay / cnt, fz = az / cnt;
    ensure(m, nv + 1, 0);
    /* 梯度、濕度、壓實：8 個角三線性內插 */
    let gxs = 0, gys = 0, gzs = 0, wt = 0, ft = 0;
    for (let c = 0; c < 8; c++) {
      const dx = c & 1, dy = (c >> 1) & 1, dz = (c >> 2) & 1;
      const wgt = (dx ? fx : 1 - fx) * (dy ? fy : 1 - fy) * (dz ? fz : 1 - fz);
      const q = s + dx * sxs + dy * sys + dz * szs;
      gxs += (vals[q + sxs] - vals[q - sxs]) * wgt;
      gys += (vals[q + sys] - vals[q - sys]) * wgt;
      gzs += (vals[q + szs] - vals[q - szs]) * wgt;
      wt += wets[q] * wgt;
      if (!water) ft += firms[q] * wgt;
    }
    let len = Math.hypot(gxs, gys, gzs);
    if (len < 1e-6) { gxs = 0; gys = -1; gzs = 0; len = 1; }
    const gx = lox - 1 + i, gy = loy - 1 + j, gz = loz - 1 + k;   // 方塊在網格裡的位置
    const o3 = nv * 3;
    const nx = -gxs / len, ny = -gys / len, nz = -gzs / len;
    // 取樣點在格子的角上（+0.5）
    const px = gx + fx + 0.5, py = gy + fy + 0.5, pz = gz + fz + 0.5;
    const lift = water ? 0.06 : 0;                                    // 水面稍微浮起來，岸邊才不會跟沙面打架
    m.pos[o3] = px + nx * lift - NX / 2; m.pos[o3 + 1] = py + ny * lift; m.pos[o3 + 2] = pz + nz * lift - NZ / 2;
    m.nrm[o3] = nx; m.nrm[o3 + 1] = ny; m.nrm[o3 + 2] = nz;
    if (!water) {
      sandColor(m.col, o3, wt / 255, ft / 255, aoAt(px, py, pz, nx, ny, nz), gx, gy, gz);
      m.wet[nv] = wt / 255;
    } else m.wet[nv] = Math.min(1, wt / WATER_FULL);                  // 水：附近有多少水（0＝乾沙，不畫）
    vidx[(k * nvy + j) * nvx + i] = nv++;
  }
  if (!nv) return null;

  /* 3) 跨過表面的邊連成四邊形：只做這個區塊負責的邊（起點在 [lo, hi)） */
  const vstr = [1, nvx, nvx * nvy];
  const sstr = [sxs, sys, szs];
  for (let k = 0; k < hiz - loz; k++) for (let j = 0; j < hiy - loy; j++) for (let i = 0; i < hix - lox; i++) {
    const s = (k + 2) * szs + (j + 2) * sys + (i + 2);
    const v0 = vals[s] >= iso;
    const vc = ((k + 1) * nvy + (j + 1)) * nvx + (i + 1);     // 方塊 (lo+i, lo+j, lo+k) 的頂點表位置
    for (let a = 0; a < 3; a++) {
      const v1 = vals[s + sstr[a]] >= iso;
      if (v0 === v1) continue;
      const u = (a + 1) % 3, v = (a + 2) % 3;
      const c11 = vidx[vc], c10 = vidx[vc - vstr[v]], c01 = vidx[vc - vstr[u]], c00 = vidx[vc - vstr[u] - vstr[v]];
      if (c00 < 0 || c10 < 0 || c11 < 0 || c01 < 0) continue;
      ensure(m, 0, ni + 6);
      const I = m.idx;
      if (v0) { I[ni++] = c00; I[ni++] = c10; I[ni++] = c11; I[ni++] = c00; I[ni++] = c11; I[ni++] = c01; }
      else { I[ni++] = c00; I[ni++] = c11; I[ni++] = c10; I[ni++] = c00; I[ni++] = c01; I[ni++] = c11; }
    }
  }
  if (!ni) return null;
  return {
    pos: m.pos.slice(0, nv * 3), nrm: m.nrm.slice(0, nv * 3),
    col: water ? null : m.col.slice(0, nv * 3), wet: m.wet.slice(0, nv),     // 水的 wet 是「附近有多少水」
    idx: m.idx.slice(0, ni), nv, ni,
  };
}

const api = { ISO_SAND, ISO_WATER, createMesher, meshChunk, sandColor };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else root.SandMesher = api;
})(typeof window !== 'undefined' ? window : this);
