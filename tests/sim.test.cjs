/* ============================================================
   模擬層測試：純 node 直接呼叫 src/sim.js、src/mesher.js，不開瀏覽器（見 開發筆記 D007、e2e測試.md）
   跑法：node tests/sim.test.cjs
   全部通過 exit 0、有失敗 exit 1、測試自己壞掉 exit 2。
   期望值從常數或量到的「改之前」算出來，不寫死；每條都要能回答「功能壞掉時會不會照樣綠」。
   ============================================================ */
'use strict';
const path = require('path');
const sim = require(path.join(__dirname, '..', 'src', 'sim.js'));
const mesher = require(path.join(__dirname, '..', 'src', 'mesher.js'));

let pass = 0, fail = 0;
function ok(id, name, cond, detail) {
  if (cond) pass++; else fail++;
  console.log((cond ? '  ✓ ' : '  ✗ ') + id + ' ' + name + (detail ? '：' + detail : ''));
}
const idx = (w, x, y, z) => (y * w.NZ + z) * w.NX + x;
function settle(w, max) {
  let n = 0;
  while (n < max && sim.awakeCount(w) > 0) { sim.step(w); n++; }
  return n;
}
function boxSum(w, arr, x0, x1, y0, y1, z0, z1) {
  let s = 0;
  for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) s += arr[idx(w, x, y, z)];
  return s;
}
function fillBox(w, x0, x1, y0, y1, z0, z1, d, wet, firm) {
  for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
    const i = idx(w, x, y, z);
    w.D[i] = d; w.W[i] = d ? wet : 0; w.F[i] = d ? firm : 0; w.S[i] = 0; w.A[i] = 0;
  }
  sim.touchBox(w, x0, y0, z0, x1, y1, z1);
}
const colH = (w, x, z) => { let s = 0; for (let y = 0; y < w.NY; y++) s += w.D[idx(w, x, y, z)]; return s / 255; };
function flatWorld(wet, firm) {
  const w = sim.createWorld({ nx: 64, ny: 32, nz: 64, flat: true, base: 8, springs: false });
  sim.initBeach(w);
  for (let i = 0; i < w.N; i++) if (w.D[i]) { w.W[i] = wet; w.F[i] = firm; }
  return w;
}

console.log('M 模擬');

/* M1 初始沙灘是靜的：全部叫醒跑 40 步，一格都不該動，而且會睡著 */
{
  const w = sim.createWorld();
  sim.initBeach(w);
  const before = w.D.slice();
  w.awake.fill(12);
  for (let k = 0; k < 40; k++) sim.step(w);
  let moved = 0;
  for (let i = 0; i < w.N; i++) if (w.D[i] !== before[i]) moved++;
  ok('M1', '初始沙灘全部叫醒跑 40 步，沒有一格動', moved === 0, moved + ' 格動了');
  ok('M1', '靜下來之後全部睡著', sim.awakeCount(w) === 0, sim.awakeCount(w) + ' 個區塊還醒著');
}

/* M2 沙量守恆：工具改完之後，模擬怎麼塌、怎麼滑，總沙量都不變 */
{
  const w = sim.createWorld();
  sim.initBeach(w);
  const r = sim.dig(w, 64, 20.5, 60, 0, -1, 0, 4.5);
  sim.dump(w, 50, 21, 50, r.mass, r.wet);
  sim.press(w, 70, 20.5, 70, 0, 1, 0, 4, 1);
  sim.stamp(w, 'tower', 40, 20.5, 80, 0.4);
  const t0 = sim.totals(w).sand;
  const n = settle(w, 3000);
  const t1 = sim.totals(w).sand;
  ok('M2', '挖、倒、拍、壓模具之後跑到靜止，總沙量不變', t0 === t1, '前 ' + t0 + '、後 ' + t1 + '（跑了 ' + n + ' 步）');
  ok('M2', '跑得到靜止（全部睡著）', sim.awakeCount(w) === 0, n + ' 步後還有 ' + sim.awakeCount(w) + ' 個區塊醒著');
}

/* M3 乾沙堆會塌到安息角：一根 20 格高的乾沙柱，塌完相鄰兩柱的高度差不超過安息角（D016） */
{
  const w = flatWorld(0, 0);
  fillBox(w, 30, 33, 9, 28, 30, 33, 255, 0, 0);
  const t0 = sim.totals(w).sand;
  const n = settle(w, 6000);
  let maxDiff = 0, peak = 0;
  for (let z = 10; z < 54; z++) for (let x = 10; x < 54; x++) {
    const h = colH(w, x, z); if (h > peak) peak = h;
    maxDiff = Math.max(maxDiff, Math.abs(h - colH(w, x + 1, z)), Math.abs(h - colH(w, x, z + 1)));
  }
  ok('M3', '乾沙柱塌下來（原本 29 格高）', peak < 20, '最高 ' + peak.toFixed(1) + ' 格（' + n + ' 步）');
  ok('M3', '塌完相鄰兩柱高度差 ≤ 1.2 格（乾沙安息角 0.67 格＋一格的誤差）', maxDiff <= 1.2, '最大 ' + maxDiff.toFixed(2));
  ok('M3', '沙量不變', sim.totals(w).sand === t0);
}

/* M4／M5 隧道：濕又壓實的沙挖隧道撐得住，乾沙挖的會塌（D011、D016） */
function tunnel(wet, firm) {
  const w = flatWorld(wet, firm);
  fillBox(w, 10, 54, 9, 18, 14, 50, 255, wet, firm);         // 一座 10 格高的沙台
  settle(w, 4000);
  const roofBefore = boxSum(w, w.D, 20, 44, 13, 15, 29, 34);
  fillBox(w, 20, 44, 9, 12, 30, 33, 0, 0, 0);                 // 從中間挖一條 4 寬 4 高的隧道
  const n = settle(w, 6000);
  return { w, n, roofBefore, roof: boxSum(w, w.D, 20, 44, 13, 15, 29, 34),
           hole: boxSum(w, w.D, 22, 42, 9, 12, 30, 33) / (21 * 4 * 4 * 255) };
}
{
  const a = tunnel(255, 230);
  ok('M4', '濕又壓實的沙：隧道頂撐住（頂上的沙剩 95% 以上）', a.roof >= a.roofBefore * 0.95,
     (100 * a.roof / a.roofBefore).toFixed(1) + '%（' + a.n + ' 步）');
  ok('M4', '濕又壓實的沙：隧道裡沒被填回去（< 5%）', a.hole < 0.05, (100 * a.hole).toFixed(1) + '%');
  const b = tunnel(0, 0);
  ok('M5', '乾沙：隧道塌了，被填回 40% 以上', b.hole > 0.4, (100 * b.hole).toFixed(1) + '%（' + b.n + ' 步）');

  /* G2 隧道有畫出來：網格裡有朝下的面（隧道頂） */
  const m = mesher.createMesher(a.w);
  let down = 0;
  for (let cy = 0; cy < a.w.CY; cy++) for (let cz = 0; cz < a.w.CZ; cz++) for (let cx = 0; cx < a.w.CX; cx++) {
    const g = mesher.meshChunk(m, a.w, sim, cx, cy, cz, 'sand');
    if (!g) continue;
    for (let v = 0; v < g.nv; v++) {
      const x = g.pos[v * 3] + 32, y = g.pos[v * 3 + 1], z = g.pos[v * 3 + 2] + 32;
      if (g.nrm[v * 3 + 1] < -0.7 && x > 21 && x < 43 && z > 29 && z < 34 && y > 11 && y < 14) down++;
    }
  }
  ok('G2', '隧道頂有朝下的面（網格做得出隧道）', down > 40, down + ' 個頂點');
}

/* M6 水往低處流：在往海邊斜的沙灘上倒水（不吸水），水會往海那邊跑，總水量不變、不會超過格子能裝的 */
{
  const w = sim.createWorld({ absorb: false, springs: false });
  sim.initBeach(w);
  let poured = 0;
  for (let k = 0; k < 6; k++) poured += sim.pour(w, 64, sim.baseH(w, 64, 96) + 1, 96, 255 * 6);
  const meanZ = () => { let s = 0, n = 0; for (let i = 0; i < w.N; i++) if (w.A[i]) { s += Math.floor(i / w.NX) % w.NZ * w.A[i]; n += w.A[i]; } return s / n; };
  const z0 = meanZ();
  for (let k = 0; k < 1500; k++) sim.step(w);
  let over = 0;
  for (let i = 0; i < w.N; i++) if (w.A[i] > 255 - w.D[i]) over++;
  const water = sim.totals(w).water;
  ok('M6', '水量守恆（不吸水時）', water === poured, '倒 ' + poured + '、剩 ' + water);
  ok('M6', '沒有一格的水超過沙留下的空間', over === 0, over + ' 格超過');
  ok('M6', '水往海那邊（z 大的那邊）流了 5 格以上', meanZ() - z0 > 5, 'z 平均 ' + z0.toFixed(1) + ' → ' + meanZ().toFixed(1));
}

/* M7 水被乾沙吸走、沙變濕 */
{
  const w = flatWorld(0, 100);
  const W0 = boxSum(w, w.W, 24, 40, 0, 10, 24, 40);
  const poured = sim.pour(w, 32, 9, 32, 255 * 4);
  settle(w, 3000);
  const left = sim.totals(w).water;
  const W1 = boxSum(w, w.W, 24, 40, 0, 10, 24, 40);
  ok('M7', '倒在乾沙上的水大部分被吸走', left < poured * 0.3, '倒 ' + poured + '、剩 ' + left);
  ok('M7', '吸了水的沙變濕', W1 - W0 > poured, '濕度總和 +' + (W1 - W0));
}

/* M8 挖到海平面以下，洞底會滲水；水不會滲到海平面以上（D017） */
{
  const w = sim.createWorld();
  sim.initBeach(w);
  const sea = w.seaY;
  fillBox(w, 60, 67, sea - 3, w.NY - 1, 118, 125, 0, 0, 0);
  for (let k = 0; k < 800; k++) sim.step(w);
  const below = boxSum(w, w.A, 61, 66, sea - 3, sea - 1, 119, 124);
  const above = boxSum(w, w.A, 61, 66, sea + 1, w.NY - 1, 119, 124);
  ok('M8', '海平面以下的洞底滲出水', below > 255 * 20, '水量 ' + below);
  ok('M8', '海平面以上沒有滲出來的水', above === 0, '水量 ' + above);
}

/* M9 模具壓出來的造型站得住：壓完跑到靜止，造型範圍裡沙面以上的沙剩 95% 以上 */
for (const id of Object.keys(sim.MOLDS)) {
  const w = flatWorld(120, 120);
  const m = sim.MOLDS[id];
  const added = sim.stamp(w, id, 32, 8.5, 32, 0.3);
  const top = (ww) => boxSum(ww, ww.D, 32 - m.r - 1, 32 + m.r + 1, 9, w.NY - 1, 32 - m.r - 1, 32 + m.r + 1);
  const a0 = top(w);
  const n = settle(w, 3000);
  const a1 = top(w);
  let peak = 0;
  for (let z = 20; z < 44; z++) for (let x = 20; x < 44; x++) peak = Math.max(peak, colH(w, x, z));
  ok('M9', m.name + '：壓出來的沙站得住', added > 0 && a1 >= a0 * 0.95,
     '加了 ' + added + '，沙面以上剩 ' + (100 * a1 / a0).toFixed(1) + '%（' + n + ' 步），最高 ' + peak.toFixed(1) + ' 格');
  ok('M9', m.name + '：高度有到造型的八成', peak - 8.5 >= m.h * 0.6, '高出沙面 ' + (peak - 8.5).toFixed(1) + '，造型高 ' + m.h);
  // 形狀沒有裡外顛倒：中間那一柱有沙、包圍盒的角落沒有（星星曾經反過來，變成一塊板中間挖一個星形的洞）
  const mid = colH(w, 32, 32) - 8.5, corner = colH(w, 32 + m.r, 32 + m.r) - 8.5;
  ok('M9', m.name + '：中間有沙、角落沒有（形狀沒有裡外顛倒）', mid > 2 && corner < 0.5, '中間高出 ' + mid.toFixed(1) + '、角落高出 ' + corner.toFixed(1));
}

/* M7b 一桶水倒進乾沙挖的洞：洞底吸飽之後會積成水窪，不會一倒下去就被吸光（小朋友要看得到水，見 D017）
   照遊戲裡的倒法：每一步倒一點（水桶一幀倒 1.4 格的水），7×7 的洞倒 80 格的水 */
{
  const w = flatWorld(0, 100);
  fillBox(w, 29, 35, 5, 8, 29, 35, 0, 0, 0);
  settle(w, 2000);
  let poured = 0;
  for (let k = 0; k < 40 && poured < 255 * 80; k++) { poured += sim.pour(w, 32, 6, 32, Math.min(255 * 2, 255 * 80 - poured)); sim.step(w); }
  for (let k = 0; k < 180; k++) sim.step(w);             // 兩秒（一秒 90 步）；乾沙坑壁會先塌成斜坡，吸水的面比坑大
  const left2 = sim.totals(w).water;
  for (let k = 0; k < 90; k++) sim.step(w);
  const left3 = sim.totals(w).water;
  // 之後還會慢慢滲（泡在水裡的斜坡沙也會吸），這條只守「倒完幾秒內看得到水」
  ok('M7b', '倒進乾沙洞：3 秒後水還剩兩成以上（看得到水窪）',
     left3 > poured * 0.2, '倒 ' + poured + '、2 秒剩 ' + left2 + '、3 秒剩 ' + left3);
}

/* M10 小手拍：凸起變平、沙量不變、表面變實 */
{
  const w = flatWorld(200, 80);
  sim.dump(w, 32, 8.5, 32, 255 * 60, 200);
  settle(w, 2000);
  let peak0 = 0; for (let z = 26; z < 39; z++) for (let x = 26; x < 39; x++) peak0 = Math.max(peak0, colH(w, x, z));
  const t0 = sim.totals(w).sand;
  const F0 = boxSum(w, w.F, 28, 36, 8, 16, 28, 36);
  for (let k = 0; k < 6; k++) {
    let top = 0; for (let y = w.NY - 1; y > 0; y--) if (w.D[idx(w, 32, y, 32)] >= 128) { top = y; break; }
    sim.press(w, 32, top + 0.5, 32, 0, 1, 0, 5, 1);
    settle(w, 300);
  }
  let peak1 = 0; for (let z = 26; z < 39; z++) for (let x = 26; x < 39; x++) peak1 = Math.max(peak1, colH(w, x, z));
  ok('M10', '拍了之後凸起變低', peak1 < peak0 - 0.5, '最高 ' + peak0.toFixed(1) + ' → ' + peak1.toFixed(1));
  ok('M10', '拍的時候沙量不變', sim.totals(w).sand === t0);
  ok('M10', '拍過的地方變實', boxSum(w, w.F, 28, 36, 8, 16, 28, 36) > F0, '壓實總和 ' + F0 + ' → ' + boxSum(w, w.F, 28, 36, 8, 16, 28, 36));
}

/* M11 小鏟子：挖起來的量＝沙少掉的量；倒回去剛好補回 */
{
  const w = sim.createWorld();
  sim.initBeach(w);
  const t0 = sim.totals(w).sand;
  const r = sim.dig(w, 40, 20.5, 40, 0, -1, 0, 4.5);
  const t1 = sim.totals(w).sand;
  const put = sim.dump(w, 80, 21, 80, r.mass, r.wet);
  const t2 = sim.totals(w).sand;
  ok('M11', '挖一鏟：挖起來的量＝沙少掉的量', r.mass > 255 * 50 && t0 - t1 === r.mass, '挖起 ' + r.mass + '、少了 ' + (t0 - t1));
  ok('M11', '倒出來：全部放得下、總量回到原本', put === r.mass && t2 === t0, '倒 ' + put + '、差 ' + (t2 - t0));
}

/* M12 點到哪：往下的射線打在沙面上；往海的射線打到海 */
{
  const w = sim.createWorld();
  sim.initBeach(w);
  const h = sim.baseH(w, 64, 40);
  const r = sim.raycast(w, 64, 60, 40, 0, -1, 0);
  ok('M12', '往下的射線打在沙面（差 0.6 格內）', r && r.kind === 'sand' && Math.abs(r.y - h) < 0.6, r ? r.kind + ' y=' + r.y.toFixed(2) + '，沙面 ' + h.toFixed(2) : '沒打到');
  ok('M12', '沙面法線朝上', r && r.ny > 0.9, r ? 'ny=' + r.ny.toFixed(2) : '');
  const L = Math.hypot(0, -0.25, 1);
  const s = sim.raycast(w, 64, 30, 120, 0, -0.25 / L, 1 / L);
  ok('M12', '往海裡的射線打到海', s && s.kind === 'sea', s ? s.kind : '沒打到');
}

/* M13 耙子（D020）：齒下是溝、齒中間是埂，沙量不變；同一個地方再耙不會更深；濕沙靜下來溝還在；沙堡不會被耙到 */
{
  const w = flatWorld(230, 120);
  const t0 = sim.totals(w).sand;
  const G = sim.RAKE.gap;
  sim.rake(w, 18, 32, 46, 32, 8);                          // 沿 x 拖，中間那根齒走 z = 32
  const groove = sim.surfaceY(w, 32, 32), ridge = sim.surfaceY(w, 32, Math.round(32 + G / 2));
  ok('M13', '齒下是溝、齒中間是埂（高低差 1 格以上）', ridge - groove > 1, '溝 ' + groove.toFixed(2) + '、埂 ' + ridge.toFixed(2));
  ok('M13', '耙的時候沙量不變', sim.totals(w).sand === t0);
  sim.rake(w, 46, 32, 18, 32, 8);
  const groove2 = sim.surfaceY(w, 32, 32);
  ok('M13', '同一個地方反方向再耙一次，溝不會更深', groove2 >= groove - 0.05, groove.toFixed(2) + ' → ' + groove2.toFixed(2));
  const n = settle(w, 3000);
  const keep = sim.surfaceY(w, 32, Math.round(32 + G / 2)) - sim.surfaceY(w, 32, 32);
  ok('M13', '濕沙：靜下來之後溝還在（高低差 1 格以上）', keep > 1, keep.toFixed(2) + ' 格（' + n + ' 步）');

  const v = flatWorld(120, 120);
  sim.stamp(v, 'tower', 32, 8.5, 32, 0);
  settle(v, 3000);
  const tower = ww => boxSum(ww, ww.D, 28, 36, 13, ww.NY - 1, 28, 36);
  const a0 = tower(v), b0 = sim.totals(v).sand;
  sim.rake(v, 8, 32, 56, 32, 8);
  settle(v, 3000);
  ok('M13', '耙過城堡塔：塔身沒被耙到、沙量不變', tower(v) >= a0 * 0.99 && sim.totals(v).sand === b0, '塔身剩 ' + (100 * tower(v) / a0).toFixed(1) + '%');
}

/* M14 篩子（D020）：舀起來的沙灑完，總量回到原本；同樣的量，灑的比鏟子倒的散（最高比較低、蓋到的柱子比較多） */
{
  const spread = (useSieve) => {
    const w = flatWorld(60, 60);
    const t0 = sim.totals(w).sand;
    const before = []; for (let z = 0; z < 64; z++) for (let x = 0; x < 64; x++) before.push(colH(w, x, z));
    const r = sim.dig(w, 16, 8.5, 16, 0, -1, 0, 4);
    if (useSieve) { let left = r.mass; while (left > 0) { const put = sim.sprinkle(w, 40, 40, Math.min(left, 400), r.wet, 5.5); if (!put) break; left -= put; } }
    else sim.dump(w, 40, 8.5, 40, r.mass, r.wet);
    settle(w, 3000);
    let peak = 0, cols = 0, k = 0;
    for (let z = 0; z < 64; z++) for (let x = 0; x < 64; x++, k++) {
      if (Math.hypot(x - 40, z - 40) > 14) continue;
      const d = colH(w, x, z) - before[k]; if (d > peak) peak = d; if (d > 0.15) cols++;
    }
    return { mass: r.mass, back: sim.totals(w).sand === t0, peak, cols };
  };
  const s = spread(true), d = spread(false);
  ok('M14', '舀起來的沙全部灑回去，總量回到原本', s.mass > 255 * 30 && s.back, '舀起 ' + s.mass);
  ok('M14', '灑的比倒的散：最高比較低、高起來的柱子比較多', s.peak < d.peak && s.cols > d.cols,
     '篩子最高 +' + s.peak.toFixed(2) + '、' + s.cols + ' 柱；鏟子最高 +' + d.peak.toFixed(2) + '、' + d.cols + ' 柱');
}

/* M15 存檔（D021）：存起來再讀進另一張格子，每一格（沙、濕度、壓實、支撐、水、醒著的區塊）都一模一樣；格式、大小不對就不讀、格子不動 */
{
  const w = sim.createWorld();
  sim.initBeach(w);
  const r = sim.dig(w, 50, 20.5, 50, 0, -1, 0, 4.3);
  sim.dump(w, 70, 21, 60, r.mass, r.wet);
  sim.stamp(w, 'wall', 40, 20.5, 80, 0.5);
  sim.pour(w, 60, 21, 70, 255 * 30);
  for (let k = 0; k < 20; k++) sim.step(w);                // 還在流、還在塌（有醒著的區塊）
  const snap = sim.snapshot(w);
  const w2 = sim.createWorld();
  sim.initBeach(w2);
  w2.dirty.fill(0);
  const done = sim.restore(w2, snap);
  const names = ['D', 'W', 'F', 'S', 'A', 'awake'];
  const diff = names.filter(k => Buffer.compare(Buffer.from(w[k]), Buffer.from(w2[k])) !== 0);
  ok('M15', '存起來再讀回去，每一格都一樣（含醒著的區塊）', done && diff.length === 0 && sim.awakeCount(w) > 0,
     done ? (diff.length ? '不一樣：' + diff.join('、') : sim.awakeCount(w) + ' 個區塊醒著，gzip 後 ' + Math.round(require('zlib').gzipSync(snap).length / 1024) + ' KB') : 'restore 回 false');
  ok('M15', '讀回去之後整片標成要重建網格', w2.dirty.every(v => v === 1) && w2.wdirty.every(v => v === 1));
  const small = sim.createWorld({ nx: 64, ny: 32, nz: 64 });
  sim.initBeach(small);
  const keepD = small.D.slice();
  const bad = snap.slice(); bad[0] = 0;
  const w3 = sim.createWorld(); sim.initBeach(w3);
  const keepD3 = w3.D.slice();
  ok('M15', '大小不對、開頭不對的存檔不讀，格子不動',
     !sim.restore(small, snap) && Buffer.compare(Buffer.from(small.D), Buffer.from(keepD)) === 0 &&
     !sim.restore(w3, bad) && Buffer.compare(Buffer.from(w3.D), Buffer.from(keepD3)) === 0);
}

/* M16 上一步（D026）：記兩次、各做一些事，undo 一次回到第二次記的那一刻、再一次回到第一次；每一格（含醒著的區塊）都一樣，extra 原封不動還回來 */
{
  const fp = w => {
    let h = 2166136261;
    for (const a of [w.D, w.W, w.F, w.S, w.A, w.awake]) for (let i = 0; i < a.length; i++) h = Math.imul(h ^ a[i], 16777619);
    return h >>> 0;
  };
  const w = sim.createWorld();
  sim.initBeach(w);
  const hist = sim.createHistory(w);
  let t = process.hrtime.bigint();
  hist.mark({ n: 1 });
  const markFirstMs = Number(process.hrtime.bigint() - t) / 1e6;
  const fp0 = fp(w), sand0 = sim.totals(w).sand;
  const r = sim.dig(w, 64, 20.5, 60, 0, -1, 0, 4.5);
  for (let k = 0; k < 30; k++) sim.step(w);
  t = process.hrtime.bigint();
  hist.mark({ n: 2 });
  const markMs = Number(process.hrtime.bigint() - t) / 1e6;
  const fp1 = fp(w), bytes1 = hist.bytes;
  sim.dump(w, 50, 21, 50, r.mass, r.wet);
  sim.pour(w, 70, 21, 70, 255 * 30);
  for (let k = 0; k < 30; k++) sim.step(w);              // 還在流、還在塌
  const fp2 = fp(w);
  w.dirty.fill(0); w.wdirty.fill(0);
  t = process.hrtime.bigint();
  const e1 = hist.undo();
  const undoMs = Number(process.hrtime.bigint() - t) / 1e6;
  const fpU1 = fp(w), dirtyN = w.dirty.reduce((s, v) => s + v, 0);
  const e2 = hist.undo();
  const fpU2 = fp(w);
  const e3 = hist.undo();
  ok('M16', '上一步：回到第二次記的那一刻（每一格、醒著的區塊都一樣）', fp2 !== fp1 && fpU1 === fp1 && e1 && e1.n === 2, fp2 + ' → ' + fpU1 + '（記的是 ' + fp1 + '）');
  ok('M16', '再上一步：回到第一次記的那一刻，沙量回到原本；再按就沒得回', fpU2 === fp0 && e2 && e2.n === 1 && e3 === undefined && hist.count === 0 && sim.totals(w).sand === sand0);
  ok('M16', '只標改到的區塊要重建（不是整片）', dirtyN > 0 && dirtyN < w.dirty.length, dirtyN + ' / ' + w.dirty.length + ' 個區塊');
  // 最多記幾步：超過的丟最舊的，留下的照樣回得去
  const w2 = sim.createWorld({ nx: 32, ny: 16, nz: 32, flat: true, base: 6 });
  sim.initBeach(w2);
  const h2 = sim.createHistory(w2, { max: 3 });
  const fps = [];
  for (let k = 0; k < 5; k++) { h2.mark({ k }); fps.push(fp(w2)); sim.dig(w2, 8 + k * 4, 6, 16, 0, -1, 0, 2); }
  const back = [];
  for (let k = 0; k < 4; k++) { const e = h2.undo(); back.push(e ? e.k : 'x'); if (e) ok('M16', '只留 3 步：退回第 ' + e.k + ' 步一格不差', fp(w2) === fps[e.k]); }
  ok('M16', '只留最近 3 步（2、3、4），第 4 次按沒得回', back.join() === '4,3,2,x', back.join());
  console.log('  · 上一步：第一次記 ' + markFirstMs.toFixed(1) + ' ms、之後每次記 ' + markMs.toFixed(1) + ' ms、退一步 ' + undoMs.toFixed(1) +
              ' ms；挖一鏟＋流 30 步記下來 ' + (bytes1 / 1024).toFixed(0) + ' KB');
}

/* M17 海浪（D029）：靠海壓一座城堡塔、一道城牆，挖一個沒擋的坑、一個用實心濕沙圍起來的坑，來一道浪（海面漲 6 格）。
   浪要打到岸上、退得掉；沒擋的坑留著水、圍起來的坑進的水少很多；城堡被打掉一些但還站著；沒蓋東西的沙灘沒被沖低；沙量不變。
   對照：沒有浪，在城堡旁邊倒一大堆水，城堡一點都不少（平常的水不沖沙） */
{
  const w = sim.createWorld();
  sim.initBeach(w);
  const sY = (x, z) => sim.surfaceY(w, x, z);
  const foot = (cx, cz, r) => {
    let s = 0;
    for (let z = cz - r; z <= cz + r; z++) for (let x = cx - r; x <= cx + r; x++) {
      if ((x - cx) ** 2 + (z - cz) ** 2 > r * r) continue;
      const b = sim.baseH(w, x, z);
      for (let y = 0; y < w.NY; y++) if (y > b + 0.5) s += w.D[idx(w, x, y, z)];
    }
    return s / 255;
  };
  const water = (cx, cz, r) => boxSum(w, w.A, cx - r, cx + r, 0, w.NY - 1, cz - r, cz + r) / 255;
  sim.stamp(w, 'tower', 40, sY(40, 112) + 0.5, 112, 0);
  sim.stamp(w, 'wall', 88, sY(88, 114) + 0.5, 114, 0);
  const openHole = [110, 106], ringHole = [64, 106];
  // 圍起來的坑：一圈 5 格厚、頂到 y 21 的濕又實的沙（比浪高），中間挖一個坑（3 格厚的會被浪打穿：一道浪打掉城牆一半）
  for (let z = ringHole[1] - 9; z <= ringHole[1] + 9; z++) for (let x = ringHole[0] - 9; x <= ringHole[0] + 9; x++) {
    if (Math.max(Math.abs(x - ringHole[0]), Math.abs(z - ringHole[1])) < 5) continue;
    for (let y = 0; y <= 21; y++) { const i = idx(w, x, y, z); if (w.D[i] < 255) { w.D[i] = 255; w.W[i] = 235; w.F[i] = 235; w.S[i] = 255; } }
  }
  sim.touchBox(w, ringHole[0] - 9, 0, ringHole[1] - 9, ringHole[0] + 9, 22, ringHole[1] + 9);
  for (const h of [openHole, ringHole]) sim.dig(w, h[0], sY(h[0], h[1]), h[1], 0, -1, 0, 3);
  settle(w, 3000);
  const keep = [];
  const far = (x, z) => [[40, 112], [88, 114], openHole, ringHole].every(p => Math.abs(x - p[0]) > 12 || Math.abs(z - p[1]) > 12);
  for (let z = 90; z < w.NZ; z++) for (let x = 0; x < w.NX; x++) if (far(x, z)) keep.push([x, z, sY(x, z)]);
  const tower0 = foot(40, 112, 7), wall0 = foot(88, 114, 6), sand0 = sim.totals(w).sand;
  sim.startWave(w, 6);
  let reach = 999, peak = 0, steps = 0, openMax = 0, ringMax = 0, maxLv = 0;
  while (w.wave && steps < 2000) {
    sim.step(w); steps++;
    maxLv = Math.max(maxLv, sim.waveLevel(w));
    if (steps % 20 === 0) {
      for (let z = 0; z < w.NZ; z++) { const y = Math.floor(sY(20, z) + 1); if (w.A[idx(w, 20, y, z)] + w.A[idx(w, 20, y - 1, z)] >= 80) { reach = Math.min(reach, z); break; } }
      peak = Math.max(peak, sim.totals(w).water);
      openMax = Math.max(openMax, water(openHole[0], openHole[1], 3)); ringMax = Math.max(ringMax, water(ringHole[0], ringHole[1], 3));
    }
  }
  for (let k = 0; k < 300; k++) sim.step(w);
  const end = sim.totals(w);
  // 沙灘本身不會被沖低（打下來的沙會落在旁邊，所以只看有沒有變低）
  let moved = 0; for (const [x, z, h] of keep) moved = Math.max(moved, h - sY(x, z));
  // 看得到的水：沙面那一格（最上面有沙的那格）和它上面；埋在沙裡的不算
  let left = 0; for (const [x, z] of keep) { const t = Math.max(0, Math.floor(sY(x, z) + 0.5)); for (let y = t; y < w.NY; y++) left += w.A[idx(w, x, y, z)]; }
  // 撒出網格外的沙被海帶走：最靠海那一排不會被堆高（D032）
  let edgeUp = 0; for (let x = 0; x < w.NX; x++) edgeUp = Math.max(edgeUp, sY(x, w.NZ - 1) - sim.baseH(w, x, w.NZ - 1));
  const tower1 = foot(40, 112, 7), wall1 = foot(88, 114, 6), openEnd = water(openHole[0], openHole[1], 3);
  ok('M17', '浪：海面漲到 seaY＋6、照時間退掉（' + steps + ' 步）', Math.abs(maxLv - w.seaY - 6) < 0.01 && !w.wave && steps === sim.WAVE.rise + sim.WAVE.hold + sim.WAVE.fall + sim.WAVE.tail + 1, '最高 ' + maxLv.toFixed(2));
  // 海面 18 照地形算打到 baseH < 18 的地方（z 約 104），網格裡要真的有水到那裡
  ok('M17', '水打到岸上：沒蓋東西的地方（x 20）水到 z 106 以內', reach <= 106, 'z ' + reach);
  ok('M17', '退得掉：浪過了 300 步，水剩最多時的一成以下', end.water < peak * 0.1, (end.water / 255).toFixed(0) + ' / ' + (peak / 255).toFixed(0) + ' 格');
  // 沙灘本身起伏的凹槽不留水、沙面上不留一層水（waterWant 從沙面往上算、整個坑一起決定，D032）
  ok('M17', '沒蓋東西的沙灘退完，沙面上一滴水都不留（不會留一窪一窪的）', left === 0, (left / 255).toFixed(2) + ' 格');
  // 圍起來的也會滲一點：泡水的沙牆會往外滑，滑的時候水跟沙換位置（D017 的 moveSand），水就慢慢滲進去
  ok('M17', '沒擋的坑留著水；用沙圍起來的坑進的水不到沒擋的一半', openEnd > 5 && ringMax < openMax * 0.5, '沒擋的坑最多 ' + openMax.toFixed(1) + '、最後 ' + openEnd.toFixed(1) + ' 格；圍起來的最多 ' + ringMax.toFixed(1));
  ok('M17', '城堡塔被打掉一些（3% 以上）但還站著（60% 以上）、城牆被打掉 15% 以上', tower1 < tower0 * 0.97 && tower1 > tower0 * 0.6 && wall1 < wall0 * 0.85,
     '塔 ' + (tower1 / tower0 * 100).toFixed(1) + '%、牆 ' + (wall1 / wall0 * 100).toFixed(1) + '%（打下來 ' + (w.surged / 255).toFixed(0) + ' 格）');
  // 城堡前面本來就會落一些沙（約 1 格）；撒出網格的沙原本夾回最靠海那一排時堆到 3 格
  ok('M17', '沒蓋東西的沙灘（' + keep.length + ' 柱）沒被沖低（0.05 格以內）；少掉的沙剛好是被海帶走的；最靠海那一排沒堆成沙丘（2 格以內）',
     moved < 0.05 && sand0 - end.sand === w.washed && edgeUp < 2,
     '最多低了 ' + moved.toFixed(3) + '、少了 ' + (sand0 - end.sand) + '（被海帶走 ' + w.washed + '）、海邊最多高了 ' + edgeUp.toFixed(2));
  // 對照：沒有浪，城堡旁邊倒一大堆水
  const w2 = sim.createWorld();
  sim.initBeach(w2);
  sim.stamp(w2, 'tower', 40, sim.surfaceY(w2, 40, 112) + 0.5, 112, 0);
  settle(w2, 3000);
  const t2a = boxSum(w2, w2.D, 30, 50, 0, w2.NY - 1, 102, 122);
  for (let k = 0; k < 60; k++) { sim.pour(w2, 40, sim.surfaceY(w2, 40, 121), 121, 255 * 20); sim.step(w2); }
  for (let k = 0; k < 300; k++) sim.step(w2);
  ok('M17', '對照：沒有浪時在城堡旁邊倒 1200 格的水，城堡一點都不少（平常的水不沖沙）', boxSum(w2, w2.D, 30, 50, 0, w2.NY - 1, 102, 122) === t2a && w2.surged === 0);
}

/* M18 水窪會慢慢滲乾（D033）：內陸乾沙挖兩鏟的洞倒 80 格水。3 秒還看得到水窪；之後穿過濕透的沙往下滲，一分半鐘內滲到剩一成以下、洞底下面的沙變濕。
   改之前：洞底那層一濕透水窪就不動了，10 秒後 28.7%、之後 2 分鐘一格都沒變（區塊也睡了） */
{
  const w = sim.createWorld();
  sim.initBeach(w);
  const X = 64, Z = 40;
  const hole = () => sim.dig(w, X, sim.surfaceY(w, X, Z), Z, 0, -1, 0, 4.3);
  hole(); for (let k = 0; k < 30; k++) sim.step(w);
  hole(); for (let k = 0; k < 60; k++) sim.step(w);
  const water = () => boxSum(w, w.A, X - 14, X + 14, 0, w.NY - 1, Z - 14, Z + 14);
  let poured = 0;
  for (let k = 0; k < 40 && poured < 255 * 80; k++) { poured += sim.pour(w, X, sim.surfaceY(w, X, Z) + 1, Z, Math.min(255 * 4, 255 * 80 - poured)); sim.step(w); sim.step(w); }
  const bottom = Math.floor(sim.surfaceY(w, X, Z));
  const W0 = boxSum(w, w.W, X - 3, X + 3, bottom - 3, bottom - 1, Z - 3, Z + 3);
  for (let k = 0; k < 270; k++) sim.step(w);
  const at3 = water();
  for (let k = 0; k < 90 * 87; k++) sim.step(w);
  const at90 = water(), W1 = boxSum(w, w.W, X - 3, X + 3, bottom - 3, bottom - 1, Z - 3, Z + 3);
  ok('M18', '倒完 3 秒還看得到水窪（兩成以上）、一分半鐘後滲到剩一成以下', at3 > poured * 0.2 && at90 < poured * 0.1,
     '3 秒 ' + (100 * at3 / poured).toFixed(1) + '%、90 秒 ' + (100 * at90 / poured).toFixed(1) + '%（滲進地下水 ' + (w.seeped / 255).toFixed(1) + ' 格）');
  ok('M18', '水往下滲：洞底下面 1～3 格的沙變濕', W1 > W0 + 255 * 10, '濕度總和 ' + W0 + ' → ' + W1);
  let n = 0; while (n < 6000 && sim.awakeCount(w)) { sim.step(w); n++; }
  ok('M18', '滲完會睡著（不會一直醒著空轉）', sim.awakeCount(w) === 0, (90 * 90 + n) + ' 步後還有 ' + sim.awakeCount(w) + ' 個區塊醒著');
}

/* M19 網格邊上的沙會滑出去（D033）：靠左邊倒 400 格乾沙，塌完邊上那柱跟網格外的地形差不到 1.2 格（安息角 0.67 格＋誤差），
   滑出去的量＋網格裡的量＝原本的量。改之前外面當成一面牆：邊上那柱比外面高 5.6 格 */
{
  const w = sim.createWorld();
  sim.initBeach(w);
  for (let i = 0; i < w.N; i++) if (w.D[i]) w.W[i] = 0;
  const t0 = sim.totals(w).sand;
  sim.dump(w, 2, sim.surfaceY(w, 2, 50) + 1, 50, 255 * 400, 0);
  const n = settle(w, 6000);
  let worst = 0;
  for (let z = 30; z <= 70; z++) worst = Math.max(worst, sim.surfaceY(w, 0, z) - sim.baseH(w, -1, z));
  ok('M19', '邊上的沙堆往外塌：邊上那柱比網格外的沙灘高不到 1.2 格', worst < 1.2 && w.spilled > 0, '最多高 ' + worst.toFixed(2) + '、滑出去 ' + (w.spilled / 255).toFixed(0) + ' 格（' + n + ' 步）');
  ok('M19', '網格裡的沙＋滑出去的沙＝原本的沙＋倒的沙', sim.totals(w).sand + w.spilled === t0 + 255 * 400);
}

/* M20 水道鏟（D035）＋水往低處流（D033）：內陸拖一條 70 格長的水道，中間低下去、堤不會疊成高高的沙柱、沙量不變；
   從一頭噴 20 秒的水，水面沿著水道拉平、流到 38 格外。改之前（只比水量、一次流四分之一）同樣的水只流到 x70 0.8 格深 */
{
  const w = sim.createWorld();
  sim.initBeach(w);
  const s0 = sim.totals(w).sand, Z = 40;
  const base = []; for (let z = Z - 12; z <= Z + 12; z++) base.push(sim.surfaceY(w, 64, z));
  let px = 30, ph = sim.surfaceY(w, 30, Z);
  for (let x = 31.5; x <= 98; x += 1.5) { const h = sim.surfaceY(w, Math.round(x), Z); sim.trench(w, px, Z, x, Z, ph, h); px = x; ph = h; sim.step(w); }
  settle(w, 4000);
  const sec = []; for (let z = Z - 12; z <= Z + 12; z++) sec.push(sim.surfaceY(w, 64, z));
  const depth = base[12] - sec[12], bank = Math.max(...sec.map((h, k) => h - base[k]));
  let spike = 0;
  for (let z = Z - 12; z <= Z + 12; z++) for (let x = 30; x <= 98; x++) {
    const h = sim.surfaceY(w, x, z), nb = (sim.surfaceY(w, x + 1, z) + sim.surfaceY(w, x - 1, z) + sim.surfaceY(w, x, z + 1) + sim.surfaceY(w, x, z - 1)) / 4;
    spike = Math.max(spike, h - nb);
  }
  ok('M20', '水道：中間低下去 1.5 格以上、堤最多高 2.5 格、沒有細高的沙柱（比旁邊四柱平均高不到 2 格）、沙量不變',
     depth > 1.5 && bank < 2.5 && spike < 2 && sim.totals(w).sand === s0, '深 ' + depth.toFixed(2) + '、堤 ' + bank.toFixed(2) + '、沙柱 ' + spike.toFixed(2));
  // 水管：一秒 110 格，分三個點（照遊戲裡的噴法，位置固定）
  for (let k = 0; k < 90 * 20; k++) {
    for (const d of [-1.2, 0, 1.2]) sim.pour(w, 32 + d, sim.surfaceY(w, 32, Z), Z + d * 0.5, 255 * 110 / 90 / 3);
    sim.step(w);
  }
  const col = x => { let s = 0; for (let y = 0; y < w.NY; y++) s += w.A[idx(w, x, y, Z)]; return s / 255; };
  ok('M20', '從一頭噴 20 秒：水沿著水道流到 38 格外（x70 有 1.2 格深以上的水）', col(70) > 1.2, 'x40 ' + col(40).toFixed(2) + '、x50 ' + col(50).toFixed(2) + '、x60 ' + col(60).toFixed(2) + '、x70 ' + col(70).toFixed(2) + '、x80 ' + col(80).toFixed(2));
}

/* M21 連通管（D036）：濕又拍實的沙台上兩個 8×8 的坑，底下一條 2×2 的隧道連著（頂在 11.5），A 灌到 19.5（不吸水，看水量）。
   10 秒後 B 的水面漲過隧道頂、跟 A 差不到 0.3 格；水量一份不少；平了會睡。
   改之前（格子水沒有水壓）：10 秒後 A 17.50、B 10.48，30 秒後 A 16.50、B 11.23 就睡了（B 只到隧道頂）。
   對照：中間沒有隧道，B 一滴水都沒有、A 不降（水壓只走連著的水，不會穿過沙） */
{
  const waterTop = (w, x, z) => { for (let y = w.NY - 1; y >= 0; y--) { const i = idx(w, x, y, z); if (w.A[i] > 20) return y + (w.A[i] + w.D[i]) / 255 - 0.5; } return 0; };
  function pits(tunnel) {
    const w = sim.createWorld({ nx: 64, ny: 32, nz: 64, flat: true, base: 8, springs: false, absorb: false });
    sim.initBeach(w);
    for (let i = 0; i < w.N; i++) if (w.D[i]) { w.W[i] = 255; w.F[i] = 230; }
    const box = (x0, x1, y0, y1, z0, z1, d) => {
      for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
        const i = idx(w, x, y, z); w.D[i] = d; w.W[i] = d ? 255 : 0; w.F[i] = d ? 230 : 0; w.S[i] = d ? 255 : 0; w.A[i] = 0;
      }
      sim.touchBox(w, x0, y0, z0, x1, y1, z1);
    };
    box(10, 54, 9, 20, 20, 44, 255); settle(w, 400);            // 沙台頂在 20.5
    box(14, 21, 10, 20, 28, 35, 0);                              // 坑 A
    box(43, 50, 10, 20, 28, 35, 0);                              // 坑 B
    if (tunnel) box(22, 42, 10, 11, 31, 32, 0);                  // 底下的隧道
    settle(w, 400);
    for (let y = 10; y <= 19; y++) for (let z = 28; z <= 35; z++) for (let x = 14; x <= 21; x++) w.A[idx(w, x, y, z)] = 255;
    sim.touchBox(w, 14, 10, 28, 21, 19, 35);
    const water0 = sim.totals(w).water;
    for (let k = 0; k < 90 * 10; k++) sim.step(w);
    return { w, water0, a: waterTop(w, 17, 31), b: waterTop(w, 46, 31) };
  }
  const p = pits(true);
  ok('M21', '連通管：10 秒後 B 的水面漲過隧道頂（11.5）、跟 A 差不到 0.3 格；水量不變', p.b > 12 && Math.abs(p.a - p.b) < 0.3 && sim.totals(p.w).water === p.water0,
     'A ' + p.a.toFixed(2) + '、B ' + p.b.toFixed(2) + '、水量 ' + sim.totals(p.w).water + ' / ' + p.water0);
  const n = settle(p.w, 3000);
  ok('M21', '平了之後會睡著', sim.awakeCount(p.w) === 0, 900 + n + ' 步後還有 ' + sim.awakeCount(p.w) + ' 個區塊醒著');
  const c = pits(false);
  let bWater = 0; for (let y = 0; y < c.w.NY; y++) for (let z = 28; z <= 35; z++) for (let x = 43; x <= 50; x++) bWater += c.w.A[idx(c.w, x, y, z)];
  ok('M21', '對照：中間沒有隧道，B 一滴水都沒有、A 還在 19.4 以上（水不會穿過沙）', bWater === 0 && c.a > 19.4, 'B 的水 ' + bWater + '、A ' + c.a.toFixed(2));
}

/* M22 玩的範圍放大到 256×256（D038）：地形照原本 128×128 網格的座標算，中間靠海那一塊（x 64～191、z 128～255）跟原本每一格都一樣；
   網格外的地形（baseH）也對得上；大網格的初始沙灘也是靜的；原本 128×128 的存檔讀得進來，貼在那一塊、其他地方是一開始的沙灘 */
{
  const big = sim.createWorld({ nx: 256, nz: 256 }), small = sim.createWorld();
  sim.initBeach(big); sim.initBeach(small);
  let diff = 0;
  for (let y = 0; y < small.NY; y++) for (let z = 0; z < 128; z++) for (let x = 0; x < 128; x++) {
    const i = idx(small, x, y, z), j = idx(big, x + 64, y, z + 128);
    if (small.D[i] !== big.D[j] || small.W[i] !== big.W[j] || small.F[i] !== big.F[j] || small.S[i] !== big.S[j]) diff++;
  }
  let hdiff = 0;
  for (const [x, z] of [[-20, 30], [140, 200], [-40, -40], [60, 140], [10, 127]]) hdiff = Math.max(hdiff, Math.abs(sim.baseH(big, x + 64, z + 128) - sim.baseH(small, x, z)));
  ok('M22', '256×256 的中間靠海那一塊跟 128×128 每一格都一樣（沙、濕度、壓實、支撐），網格外的地形也一樣', diff === 0 && hdiff === 0, diff + ' 格不一樣、地形最多差 ' + hdiff);
  const before = big.D.slice();
  big.awake.fill(12);
  for (let k = 0; k < 40; k++) sim.step(big);
  let moved = 0; for (let i = 0; i < big.N; i++) if (big.D[i] !== before[i]) moved++;
  ok('M22', '256×256 的初始沙灘全部叫醒跑 40 步，沒有一格動、會睡著', moved === 0 && sim.awakeCount(big) === 0, moved + ' 格動了、' + sim.awakeCount(big) + ' 個區塊醒著');
  // 舊存檔：128×128 挖一鏟、倒水、還在流的時候存起來，讀進 256×256
  const r = sim.dig(small, 50, sim.surfaceY(small, 50, 60), 60, 0, -1, 0, 4.3);
  sim.dump(small, 70, sim.surfaceY(small, 70, 60) + 1, 60, r.mass, r.wet);
  sim.pour(small, 60, 22, 100, 255 * 20);
  for (let k = 0; k < 10; k++) sim.step(small);
  const snap = sim.snapshot(small);
  const fresh = sim.createWorld({ nx: 256, nz: 256 }); sim.initBeach(fresh);
  const got = sim.restore(big, snap);
  let inside = 0, outside = 0;
  for (let y = 0; y < big.NY; y++) for (let z = 0; z < 256; z++) for (let x = 0; x < 256; x++) {
    const j = idx(big, x, y, z), inReg = x >= 64 && x < 192 && z >= 128;
    if (inReg) { const i = idx(small, x - 64, y, z - 128); if (small.D[i] !== big.D[j] || small.W[i] !== big.W[j] || small.A[i] !== big.A[j] || small.S[i] !== big.S[j] || small.F[i] !== big.F[j]) inside++; }
    else if (fresh.D[j] !== big.D[j] || fresh.A[j] !== big.A[j] || fresh.W[j] !== big.W[j]) outside++;
  }
  let awakeOk = true;
  for (let cy = 0; cy < small.CY; cy++) for (let cz = 0; cz < small.CZ; cz++) for (let cx = 0; cx < small.CX; cx++) {
    if (small.awake[(cy * small.CZ + cz) * small.CX + cx] !== big.awake[(cy * big.CZ + cz + 8) * big.CX + cx + 4]) awakeOk = false;
  }
  ok('M22', '128×128 的存檔讀進 256×256：貼在中間靠海那一塊（每一格、醒著的區塊都一樣），其他地方是一開始的沙灘',
     got && got.ox === 64 && got.oz === 128 && inside === 0 && outside === 0 && awakeOk && sim.awakeCount(small) > 0,
     JSON.stringify(got) + '、那一塊 ' + inside + ' 格不一樣、外面 ' + outside + ' 格不一樣、醒著的區塊' + (awakeOk ? '一樣' : '不一樣'));
}

/* M23 浪沖小東西（D039）：靠海的貝殼被沖走、遠一點的被沖到別的地方擱淺、浪打不到的不動、沙圈圍著的出不去；
   小石頭不動；旗子要水更深才倒；浪帶來的（gift）留在岸上。擱淺的都貼在沙面上（差 0.8 格內，props.js 再放下去）。對照：平常倒水不會把貝殼漂走 */
{
  const w = sim.createWorld();
  sim.initBeach(w);
  // 沙圈：外徑 9、內徑 4 的實心濕沙，裡面放一個貝殼
  sim.stamp(w, { r: 10, h: 8, sd: (x, y, z) => Math.max(Math.hypot(x, z) - 9, 4 - Math.hypot(x, z), y - 7) }, 70, sim.surfaceY(w, 70, 112), 112, 0);
  for (let n = 0; n < 3000 && sim.step(w); n++);
  const P = {}, put = (id, kind, x, z, more) => { P[id] = Object.assign({ kind, x, z, x0: x, z0: z, y: sim.surfaceY(w, x, z), phase: 1, ev: [] }, more); };
  put('near', 'shell', 20, 123); put('mid', 'shell', 20, 108); put('far', 'shell', 20, 85); put('ring', 'shell', 70, 112); put('open', 'shell', 20, 112);
  put('pebble', 'pebble', 88, 122); put('flagDeep', 'flag', 35, 116); put('flagShallow', 'flag', 35, 108);
  put('gift', 'star', 44, 134, { y: 11.8, afloat: true, gift: true, tx: 48, tz: 110, vx: 0, vz: 0 });
  sim.startWave(w, 6);
  const list = Object.values(P);
  for (let n = 0; n < 700 && (w.wave || list.some(p => p.afloat)); n++) {
    sim.step(w);
    for (const p of list) if (!p.ev.includes('out')) { const e = sim.washStep(w, p); if (e) p.ev.push(e); }
  }
  const moved = p => Math.hypot(p.x - p.x0, p.z - p.z0), off = p => Math.abs(p.y - sim.surfaceY(w, Math.round(p.x), Math.round(p.z)));
  const say = p => p.ev.join('→') + ' 移了 ' + moved(p).toFixed(1);
  ok('M23', '浪：靠海的貝殼被沖走；遠一點的浮起來、換個地方擱淺在沙面上', P.near.ev.join() === 'lift,out' && P.mid.ev.join() === 'lift,strand' && moved(P.mid) > 1 && off(P.mid) < 0.8, say(P.near) + '；' + say(P.mid));
  ok('M23', '浪打不到的貝殼不動；小石頭一直在浪裡也不動', [P.far, P.pebble].every(p => p.ev.length === 0 && moved(p) === 0), [P.far, P.pebble].map(say).join('；'));
  ok('M23', '沙圈圍著的貝殼會浮起來（沙牆滲水）但出不去，最後還在圈裡（內徑 4 格；不能從沙牆滲出來的縫鑽出去）；對照：同一排沒圍的被帶走 5 格以上', P.ring.ev.includes('lift') && moved(P.ring) < 4.5 && moved(P.open) > 5, say(P.ring) + '；' + say(P.open));
  ok('M23', '小旗子：水深的地方倒下來、水淺的地方（同一排的貝殼漂走了）還站著', P.flagDeep.ev[0] === 'lift' && P.flagShallow.ev.length === 0, say(P.flagDeep) + '；' + say(P.flagShallow));
  ok('M23', '浪帶來的海星留在岸上（離要去的地方 6 格內）', P.gift.ev.join() === 'strand' && Math.hypot(P.gift.x - 48, P.gift.z - 110) < 6 && off(P.gift) < 0.8, 'x ' + P.gift.x.toFixed(1) + '、z ' + P.gift.z.toFixed(1));
  // 對照：沒有浪的時候，把貝殼泡在一大灘水裡
  const w2 = flatWorld(255, 200), shell = { kind: 'shell', x: 32, z: 32, y: w2.base, phase: 1 }, at = { top: 0, floor: 0 };
  let deep = 0, evs = 0;
  for (let n = 0; n < 60; n++) { sim.pour(w2, 32, w2.base + 1, 32, 255 * 8); sim.step(w2); sim.waterAt(w2, 32, w2.base, 32, at); deep = Math.max(deep, at.top - at.floor); if (sim.washStep(w2, shell)) evs++; }
  ok('M23', '對照：沒有浪時倒水淹過貝殼（水比浮起來要的還深），貝殼不會漂走', deep > sim.WASH.shell.lift && evs === 0 && shell.x === 32 && shell.z === 32, '水深 ' + deep.toFixed(2));
}

/* G1 平地的網格：頂點都在沙面（base）上、法線朝上 */
{
  const w = flatWorld(0, 0);
  const m = mesher.createMesher(w);
  let nv = 0, bad = 0;
  for (let cy = 0; cy < w.CY; cy++) for (let cz = 0; cz < w.CZ; cz++) for (let cx = 0; cx < w.CX; cx++) {
    const g = mesher.meshChunk(m, w, sim, cx, cy, cz, 'sand');
    if (!g) continue;
    for (let v = 0; v < g.nv; v++) {
      nv++;
      const y = g.pos[v * 3 + 1];
      if (Math.abs(y - w.base) > 0.05 || g.nrm[v * 3 + 1] < 0.95) bad++;
    }
  }
  ok('G1', '平地：頂點都在沙面上（差 0.05 格內）、法線朝上', nv > 64 * 64 && bad === 0, nv + ' 個頂點，' + bad + ' 個不對');
}

/* G3 有起伏的沙灘：網格的高度跟地形公式一致（表面高度跟沙量成正比，緩坡上才不會有一圈一圈的條紋，見 D016） */
{
  const w = sim.createWorld();
  sim.initBeach(w);
  const m = mesher.createMesher(w);
  let nv = 0, maxErr = 0;
  for (let cy = 0; cy < w.CY; cy++) for (let cz = 1; cz < w.CZ - 1; cz++) for (let cx = 1; cx < w.CX - 1; cx++) {
    const g = mesher.meshChunk(m, w, sim, cx, cy, cz, 'sand');
    if (!g) continue;
    for (let v = 0; v < g.nv; v++) {
      const gx = g.pos[v * 3] + w.NX / 2, y = g.pos[v * 3 + 1], gz = g.pos[v * 3 + 2] + w.NZ / 2;
      // 一柱沙在整數座標上，頂點在柱跟柱之間，拿旁邊四柱的地形高度內插來比
      const x0 = Math.floor(gx), z0 = Math.floor(gz), fx = gx - x0, fz = gz - z0;
      const h = (sim.baseH(w, x0, z0) * (1 - fx) + sim.baseH(w, x0 + 1, z0) * fx) * (1 - fz) +
                (sim.baseH(w, x0, z0 + 1) * (1 - fx) + sim.baseH(w, x0 + 1, z0 + 1) * fx) * fz;
      maxErr = Math.max(maxErr, Math.abs(y - h)); nv++;
    }
  }
  ok('G3', '起伏的沙灘：頂點高度跟地形差不到 0.1 格', nv > 10000 && maxErr < 0.1, nv + ' 個頂點，最大差 ' + maxErr.toFixed(3) + ' 格');
}

/* 效能：在沙灘上倒一大堆乾沙，量每一步花多久（只印數字，不判成敗；見 e2e測試.md） */
{
  const w = sim.createWorld();
  sim.initBeach(w);
  for (let k = 0; k < 4; k++) sim.dump(w, 40 + k * 15, 21, 64, 255 * 250, 0);
  let steps = 0, t = process.hrtime.bigint(), maxAwake = 0;
  while (steps < 400 && sim.awakeCount(w)) { maxAwake = Math.max(maxAwake, sim.awakeCount(w)); sim.step(w); steps++; }
  const ms = Number(process.hrtime.bigint() - t) / 1e6;
  const m = mesher.createMesher(w);
  let t2 = process.hrtime.bigint(), chunks = 0;
  for (let cy = 0; cy < w.CY; cy++) for (let cz = 0; cz < w.CZ; cz++) for (let cx = 0; cx < w.CX; cx++) if (mesher.meshChunk(m, w, sim, cx, cy, cz, 'sand')) chunks++;
  const ms2 = Number(process.hrtime.bigint() - t2) / 1e6;
  console.log('  · 效能：倒 4 堆沙塌下來，' + steps + ' 步平均 ' + (ms / steps).toFixed(2) + ' ms（最多 ' + maxAwake +
              ' 個區塊醒著）；整片重建網格 ' + ms2.toFixed(0) + ' ms（' + chunks + ' 個有表面的區塊）');
}

console.log('\n' + (fail ? '有失敗' : '全部通過') + '：' + pass + ' 過、' + fail + ' 失敗');
process.exit(fail ? 1 : 0);
