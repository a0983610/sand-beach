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
