/* ============================================================
   sand-beach 的 e2e：Playwright 開 headless Chromium，用 file:// 開 index.html（跟雙擊一樣），用真的滑鼠點。
   跑法：node tests/e2e.cjs                 完整（預設）
         node tests/e2e.cjs --tier commit   快速：commit 前跑這個
   全部通過 exit 0、有失敗 exit 1、測試自己壞掉 exit 2。
   分層、案例、規矩見 e2e測試.md；為什麼這樣做見 開發筆記 D008；分兩檔見 D023。
   模擬的規則（守恆、塌、站得住）在 tests/sim.test.cjs 驗，這裡只驗「畫面、滑鼠 ↔ 模擬」接不接得起來。
   ============================================================ */
'use strict';
const fs = require('fs');
const path = require('path');

/* Playwright 不另外裝：找法沿用 block-builders/tools/e2e-3d.cjs 的 loadPlaywright（D008） */
function loadPlaywright() {
  const appdata = process.env.APPDATA || '';
  const tries = [
    'playwright',
    path.join(appdata, 'npm/node_modules/@playwright/mcp/node_modules/playwright'),
    path.join(appdata, 'npm/node_modules/@playwright/cli/node_modules/playwright'),
    path.join(appdata, 'npm/node_modules/playwright'),
  ];
  for (const t of tries) { try { return require(t); } catch (e) { /* 換下一個 */ } }
  console.error('找不到 playwright。任一方式即可：\n' +
    '  npm i -g @playwright/mcp（附帶的 chromium 也能用）\n' +
    '  npm i -D playwright && npx playwright install chromium');
  process.exit(2);
}

const ROOT = path.resolve(__dirname, '..');
const fileUrl = rel => 'file:///' + path.join(ROOT, rel).replace(/\\/g, '/');

let pass = 0, fail = 0;
function ok(id, name, cond, detail) {
  if (cond) pass++; else fail++;
  console.log((cond ? '  ✓ ' : '  ✗ ') + id + ' ' + name + (detail ? '：' + detail : ''));
}

/* 分兩檔（見 開發筆記 D023、D031）：--tier commit 扣掉 FULL_ONLY 那幾條，預設 full 全跑。
   扣掉的是各要 10 秒以上、只在動到那個功能時才會壞的：耙子、篩子、存檔、上一步（規則有模擬層 M13～M16 守著）；
   小東西、小螃蟹（不改格子，沒有模擬層的規則可守，只在動到 props.js、crabs.js 時才會壞）。
   E15 匯出也要 15 秒，但照 D023〈後續〉留在快速檔：遊戲多載別種檔時匯出的那份會開不起來，要每次驗。
   被扣掉的那幾條宣告的變數不能給別條讀（跳掉就沒有了）；共用的小工具寫在它們外面。 */
const FULL_ONLY = ['E10', 'E11', 'E14', 'E17', 'E18', 'E21', 'E24', 'E25'];
const TIER = (() => {
  const k = process.argv.indexOf('--tier');
  const v = k > 0 ? process.argv[k + 1] : 'full';
  if (v !== 'commit' && v !== 'full') { console.error('--tier 只認 commit／full（給的是「' + v + '」）'); process.exit(2); }
  return v;
})();
const skipped = [];
/* 這一條要不要跑：印出標題，跳過就記下來（總結會列出來） */
function run(id, title) {
  const go = TIER === 'full' || !FULL_ONLY.includes(id);
  console.log(id + ' ' + title + (go ? '' : '　跳過（--tier commit）'));
  if (!go) skipped.push(id);
  return go;
}

async function main() {
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: 'zh-TW' });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

    /* 座標：測試裡寫的網格座標都是「原本 128×128 那張網格」的座標。玩的範圍放大之後（D038），那一塊在大網格的
       (OX, OZ) 起（左右置中、靠海那邊對齊，地形一模一樣），所以 screenAt、clickAt、colH 這些都會加上 OX、OZ；
       頁面裡直接寫數字的地方，自己用 (NX - 128) / 2、NZ - 128 算同樣的位移。從頁面讀出來的座標（螃蟹、洞）是大網格的真座標，用 …Raw */
    let OX = 0, OZ = 0;
    /* 共用：網格座標 (gx, gz) 那一點的沙面在螢幕哪裡；真的滑鼠移過去 */
    const screenAtRaw = (gx, gz) => page.evaluate(([gx, gz]) => {
      const w = __sand.world, h = __sand.sim.raycast(w, gx, 60, gz, 0, -1, 0, 200, true);
      return __sand.screenOf(gx, h ? h.y : 20, gz);
    }, [gx, gz]);
    const screenAt = (gx, gz) => screenAtRaw(gx + OX, gz + OZ);
    const waitIdle = () => page.waitForFunction(() => !__sand.tools.state.anim, null, { timeout: 20000 });
    async function clickAtRaw(gx, gz) {
      const p = await screenAtRaw(gx, gz);
      await page.mouse.move(p.x, p.y); await page.waitForTimeout(120);
      await page.mouse.down(); await page.waitForTimeout(60); await page.mouse.up();
      await page.waitForTimeout(150); await waitIdle(); await page.waitForTimeout(100);
    }
    const clickAt = (gx, gz) => clickAtRaw(gx + OX, gz + OZ);
    const totals = () => page.evaluate(() => __sand.sim.totals(__sand.world));
    const colH = (gx, gz) => page.evaluate(([gx, gz]) => {
      const w = __sand.world; let s = 0;
      for (let y = 0; y < w.NY; y++) s += w.D[(y * w.NZ + gz) * w.NX + gx];
      return s / 255 - 0.5;
    }, [gx + OX, gz + OZ]);

    /* ---------- E1 環境（D003、D009）----------
       雙擊開的條件（file://）載得起來；WebGL2；浮點 render target 寫進去讀回來一樣（之後要用 GPU 算水時用得到）。
       浮點那條真的畫一次再讀回來：寫進去的值 8 位元貼圖存不下，只看 getExtension 的話功能壞了也可能照樣綠。 */
    console.log('E1 環境');
    const libHead = fs.readFileSync(path.join(ROOT, 'lib', 'three.min.js'), 'utf8').slice(0, 200);
    const wantRev = (libHead.match(/three\.js 0\.(\d+)\./) || [])[1];   // 期望值從檔頭讀，不寫死
    const srcMain = fs.readFileSync(path.join(ROOT, 'src', 'main.js'), 'utf8');
    const wantVer = (srcMain.match(/const VERSION = '([^']+)'/) || [])[1];
    const wantTools = (srcMain.match(/\['\w+', '[^']+', '\d'\]/g) || []).length;   // TOOL_LIST 有幾把
    const WRITE = [1.375, -2.5, 1000.25, 0.125];
    await page.goto(fileUrl('index.html'));
    await page.waitForFunction(() => window.__sand && window.__sand.ready, null, { timeout: 60000 });
    [OX, OZ] = await page.evaluate(() => [(__sand.world.NX - 128) / 2, __sand.world.NZ - 128]);
    const env = await page.evaluate(write => {
      const r = { rev: THREE.REVISION, ver: __sand.version, verText: document.getElementById('ver').textContent,
                  tools: document.querySelectorAll('#toolbar .tbtn').length, molds: document.querySelectorAll('#molds .mbtn[data-mold]').length };
      const gl = __sand.renderer.getContext();
      r.webgl2 = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      r.gpu = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
      const rt = new THREE.WebGLRenderTarget(4, 4, { type: THREE.FloatType, format: THREE.RGBAFormat });
      const scene = new THREE.Scene(), cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
      scene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
        vertexShader: 'void main(){ gl_Position = vec4(position.xy, 0.0, 1.0); }',
        fragmentShader: 'void main(){ gl_FragColor = vec4(' + write.map(x => x.toFixed(4)).join(',') + '); }',
      })));
      const renderer = __sand.renderer;
      renderer.setRenderTarget(rt); renderer.render(scene, cam); renderer.setRenderTarget(null);
      const px = new Float32Array(64);
      renderer.readRenderTargetPixels(rt, 0, 0, 4, 4, px);
      r.floatPx = Array.from(px.slice(0, 4));
      rt.dispose();
      return r;
    }, WRITE);
    ok('E1', 'file:// 開得起來，three 版本跟 lib/three.min.js 檔頭一樣', env.rev === wantRev, 'REVISION ' + env.rev + '，檔頭 0.' + wantRev);
    ok('E1', '畫面角落的版本號＝程式的 VERSION', env.ver === wantVer && env.verText === 'v' + wantVer, env.verText + '（VERSION ' + wantVer + '）');
    ok('E1', '是 WebGL2', env.webgl2 === true, env.gpu);
    ok('E1', '浮點 render target 寫進去讀回來一樣', JSON.stringify(env.floatPx) === JSON.stringify(WRITE), '讀回 ' + JSON.stringify(env.floatPx));
    ok('E1', '工具列 ' + env.tools + ' 把（TOOL_LIST ' + wantTools + ' 把）、模具 ' + env.molds + ' 種', wantTools >= 7 && env.tools === wantTools && env.molds === 4);

    /* ---------- E2 畫得出東西：上面是天空或海（藍）、中間是沙（暖色） ---------- */
    console.log('E2 畫面');
    const px = await page.evaluate(() => {
      const r = __sand.renderer, gl = r.getContext();
      r.render(__sand.scene, __sand.camera);                // 同一個 task 裡讀，畫面還沒被清掉
      const read = (fx, fy) => { const b = new Uint8Array(4); gl.readPixels(Math.floor(gl.drawingBufferWidth * fx), Math.floor(gl.drawingBufferHeight * fy), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, b); return Array.from(b); };
      return { top: read(0.5, 0.95), mid: read(0.5, 0.45) };     // readPixels 的 y 從下面算
    });
    ok('E2', '畫面上方偏藍（天空、海）', px.top[2] > px.top[0] + 20, 'RGB ' + px.top.slice(0, 3).join(','));
    ok('E2', '畫面中間是沙的暖色（紅 > 藍）', px.mid[0] > px.mid[2] + 20 && px.mid[0] > 120, 'RGB ' + px.mid.slice(0, 3).join(','));

    /* ---------- E3 說明卡：一開始打開，按「開始玩！」關掉 ---------- */
    console.log('E3 說明卡');
    const cardOpen = await page.evaluate(() => document.getElementById('card').classList.contains('show'));
    await page.click('#start');
    const cardClosed = await page.evaluate(() => !document.getElementById('card').classList.contains('show'));
    ok('E3', '一開始有說明卡，按「開始玩！」關掉', cardOpen && cardClosed);

    /* ---------- E4 小鏟子：點一下挖起一鏟（沙少掉的量＝鏟子裡的量），再點一下倒回去（總量回到原本） ---------- */
    console.log('E4 小鏟子');
    await page.click('#toolbar .tbtn[data-tool="shovel"]');
    const s0 = (await totals()).sand;
    await clickAt(60, 50);
    const load = await page.evaluate(() => __sand.tools.state.load.mass);
    const s1 = (await totals()).sand;
    ok('E4', '點沙子挖起一鏟：沙少掉的量＝鏟子裡的量', load > 255 * 30 && s0 - s1 === load, '鏟子裡 ' + load + '、少了 ' + (s0 - s1));
    await clickAt(40, 40);
    const s2 = (await totals()).sand;
    const load2 = await page.evaluate(() => __sand.tools.state.load.mass);
    ok('E4', '再點一下倒出來：鏟子空了、總沙量回到原本', load2 === 0 && s2 === s0, '鏟子裡 ' + load2 + '、跟原本差 ' + (s2 - s0));

    /* ---------- E5 模具：點工具列、選城堡塔，點沙灘壓出一座高高的塔 ---------- */
    console.log('E5 模具');
    await page.click('#toolbar .tbtn[data-tool="mold"]');
    await page.click('#molds .mbtn[data-mold="tower"]');
    const h0 = await colH(80, 60);
    const sa = (await totals()).sand;
    await clickAt(80, 60);
    const h1 = await colH(80, 60);
    const sb = (await totals()).sand;
    const moldH = await page.evaluate(() => __sand.sim.MOLDS.tower.h);
    ok('E5', '壓城堡塔：那一點的沙高起來、總沙量變多', h1 - h0 > moldH * 0.6 && sb > sa, '高 ' + h0.toFixed(1) + ' → ' + h1.toFixed(1) + '（塔高 ' + moldH + '）');

    // 模具還在翻（D040）就換工具：點了就要壓出來；接著按上一步，退掉的就是這一個
    const sc0 = (await totals()).sand, pats0 = await page.evaluate(() => Sound.played.pat || 0);
    const cp = await screenAt(102, 60);
    await page.mouse.move(cp.x, cp.y); await page.waitForTimeout(120);
    await page.mouse.down(); await page.mouse.up();
    const early = await page.waitForFunction(() => { const a = __sand.tools.state.anim; return a && a.kind === 'stamp' ? { done: a.done, t: a.t } : null; }, null, { timeout: 10000, polling: 'raf' }).then(h => h.jsonValue());
    const sc1 = (await totals()).sand;
    await page.keyboard.press('1');
    const sc2 = (await totals()).sand, tool5 = await page.evaluate(() => __sand.tools.state.tool + '/' + (__sand.tools.state.anim ? 'anim' : 'idle'));
    await page.keyboard.press('Control+z'); await page.waitForTimeout(150);
    const sc3 = (await totals()).sand;
    ok('E5', '模具還在半空中翻的時候換成鏟子：沙一樣壓出來；按上一步退掉的就是這一個', !early.done && sc1 === sc0 && sc2 > sc0 + 255 * 500 && tool5 === 'shovel/idle' && sc3 === sc0,
       '多 ' + ((sc2 - sc0) / 255).toFixed(0) + ' 格、' + tool5 + '、退掉之後差 ' + (sc3 - sc0));
    ok('E5', '壓模具的時候扣下去一聲、拍兩下（前面那座塔）', pats0 === 3, pats0 + ' 聲');

    /* ---------- E6 小水桶：按住倒水，桶裡的水變少、沙灘多了水（或被沙吸走變濕）；點海水裝滿 ---------- */
    console.log('E6 小水桶');
    await page.click('#toolbar .tbtn[data-tool="bucket"]');
    const wetSum = () => page.evaluate(() => { const w = __sand.world; let s = 0; for (let i = 0; i < w.N; i++) s += w.W[i]; return s; });
    const b0 = await page.evaluate(() => __sand.tools.state.water);
    const w0 = await wetSum();
    const pp = await screenAt(56, 70);
    await page.mouse.move(pp.x, pp.y); await page.waitForTimeout(120);
    await page.mouse.down(); await page.waitForTimeout(1200); await page.mouse.up();
    await page.waitForTimeout(300);
    const b1 = await page.evaluate(() => __sand.tools.state.water);
    const t6 = await totals();
    const w1 = await wetSum();
    ok('E6', '按住倒水：桶裡的水變少', b1 < b0, Math.round(b0) + ' → ' + Math.round(b1));
    ok('E6', '倒出去的水到了沙灘上（地上有水，或沙變濕）', t6.water > 0 || w1 > w0, '地上的水 ' + t6.water + '、濕度總和 +' + (w1 - w0));
    // 點海：找一個看得到的海面點（網格外、地形在海平面以下）
    const sea = await page.evaluate(() => {
      const w = __sand.world, gx = 64 + (w.NX - 128) / 2;
      for (let gz = w.NZ + 12; gz < w.NZ + 80; gz += 4) {
        if (__sand.sim.baseH(w, gx, gz) < w.seaY - 1) { const p = __sand.screenOf(gx, w.seaY, gz); if (p.y > 30 && p.y < 760) return p; }
      }
      return null;
    });
    if (sea) {
      await page.mouse.move(sea.x, sea.y); await page.waitForTimeout(150);
      await page.mouse.down(); await page.waitForTimeout(60); await page.mouse.up();
      await page.waitForTimeout(150); await waitIdle();
    }
    const b2 = await page.evaluate(() => [__sand.tools.state.water, __sand.tools.BUCKET_CAP]);
    ok('E6', '點海水：水桶裝滿', sea && b2[0] === b2[1], sea ? Math.round(b2[0]) + ' / ' + b2[1] : '畫面上找不到海');

    /* ---------- E7 小手：在沙堆上按住，沙被拍實（壓實變大） ---------- */
    console.log('E7 小手');
    await page.click('#toolbar .tbtn[data-tool="hand"]');
    const firm = () => page.evaluate(() => { const w = __sand.world, OX = (w.NX - 128) / 2, OZ = w.NZ - 128; let s = 0; for (let y = 0; y < w.NY; y++) for (let z = 34 + OZ; z < 47 + OZ; z++) for (let x = 34 + OX; x < 47 + OX; x++) s += w.F[(y * w.NZ + z) * w.NX + x]; return s; });
    const f0 = await firm();
    const hp = await screenAt(40, 40);
    await page.mouse.move(hp.x, hp.y); await page.waitForTimeout(120);
    await page.mouse.down(); await page.waitForTimeout(1200); await page.mouse.up();
    await page.waitForTimeout(150); await waitIdle();
    const f1 = await firm();
    ok('E7', '按住拍：那附近的沙變實', f1 > f0, '壓實總和 ' + f0 + ' → ' + f1);

    /* ---------- E8 整平沙灘：先問一次，按「整平」回到一開始的沙灘 ---------- */
    console.log('E8 整平');
    const init = await page.evaluate(() => {
      const w = __sand.sim.createWorld({ nx: __sand.world.NX, nz: __sand.world.NZ }); __sand.sim.initBeach(w); return __sand.sim.totals(w).sand;
    });
    await page.click('#btnReset');
    const asked = await page.evaluate(() => !document.getElementById('confirm').hidden);
    await page.click('#cfYes');
    await page.waitForTimeout(200);
    const t8 = await totals();
    ok('E8', '按「整平沙灘」先問一次，按「整平」回到原本的沙灘', asked && t8.sand === init && t8.water === 0, '沙 ' + t8.sand + '（原本 ' + init + '）、水 ' + t8.water);

    const asleep = () => page.waitForFunction(() => __sand.sim.awakeCount(__sand.world) === 0, null, { timeout: 60000 });
    /* 一條橫過去的線上，相鄰兩柱高低差加起來（耙過會變大） */
    const rough = (gx, z0, z1) => page.evaluate(([gx, z0, z1]) => {
      let s = 0, p = null;
      for (let z = z0; z <= z1; z++) { const h = __sand.sim.surfaceY(__sand.world, gx, z); if (p != null) s += Math.abs(h - p); p = h; }
      return s;
    }, [gx + OX, z0 + OZ, z1 + OZ]);
    async function drag(x0, z0, x1, z1) {
      let p = await screenAt(x0, z0);
      await page.mouse.move(p.x, p.y); await page.waitForTimeout(120); await page.mouse.down();
      const n = Math.ceil(Math.hypot(x1 - x0, z1 - z0) / 2);
      for (let k = 1; k <= n; k++) { p = await screenAt(x0 + (x1 - x0) * k / n, z0 + (z1 - z0) * k / n); await page.mouse.move(p.x, p.y); await page.waitForTimeout(40); }
      await page.mouse.up();
    }

    /* ---------- E10 耙子：按住拖過去，橫過去的線變得一高一低；沙量不變（D020） ---------- */
    if (run('E10', '耙子')) {
      await page.click('#toolbar .tbtn[data-tool="rake"]');
      await asleep();
      const r0 = await rough(62, 44, 76), sr0 = (await totals()).sand;
      await drag(40, 60, 86, 60);
      await asleep();
      const r1 = await rough(62, 44, 76), sr1 = (await totals()).sand;
      ok('E10', '拖過去：橫過去的線變得一高一低（耙出溝）', r1 > r0 + 5, '高低差總和 ' + r0.toFixed(1) + ' → ' + r1.toFixed(1));
      ok('E10', '耙的時候沙量不變', sr1 === sr0, '差 ' + (sr1 - sr0));
    }

    /* ---------- E11 篩子：點沙子舀一篩（少掉的量＝篩子裡的量），到別的地方按住搖，灑完總量回到原本、灑開一大片（D020） ---------- */
    if (run('E11', '篩子')) {
      await page.click('#toolbar .tbtn[data-tool="sieve"]');
      const ss0 = (await totals()).sand;
      await clickAt(40, 40);
      const sv = await page.evaluate(() => __sand.tools.state.sieve.mass);
      const ss1 = (await totals()).sand;
      ok('E11', '點沙子舀一篩：沙少掉的量＝篩子裡的量', sv > 255 * 20 && ss0 - ss1 === sv, '篩子裡 ' + sv + '、少了 ' + (ss0 - ss1));
      const area = () => page.evaluate(() => { const w = __sand.world, OX = (w.NX - 128) / 2, OZ = w.NZ - 128, a = []; for (let z = 34; z <= 54; z++) for (let x = 70; x <= 90; x++) a.push(__sand.sim.surfaceY(w, x + OX, z + OZ)); return a; });
      const h0s = await area();
      const sp = await screenAt(80, 44);
      await page.mouse.move(sp.x, sp.y); await page.waitForTimeout(150);
      await page.mouse.down();
      await page.waitForFunction(() => __sand.tools.state.sieve.mass === 0, null, { timeout: 30000 }).catch(() => {});
      await page.mouse.up();
      await asleep();
      const h1s = await area(), ss2 = (await totals()).sand;
      const raised = h1s.filter((h, k) => h - h0s[k] > 0.15).length;
      ok('E11', '按住搖：篩子空了、總沙量回到原本', ss2 === ss0 && (await page.evaluate(() => __sand.tools.state.sieve.mass)) === 0, '跟原本差 ' + (ss2 - ss0));
      ok('E11', '灑開一大片（高起來的柱子 40 柱以上）', raised >= 40, raised + ' 柱');
    }

    /* ---------- E12 水管：按住噴水，地上有水（或沙變濕）；水桶的水不變；再噴一次還有水（用不完）（D020） ---------- */
    console.log('E12 水管');
    await page.click('#toolbar .tbtn[data-tool="hose"]');
    const wetness = () => page.evaluate(() => { const w = __sand.world; let s = 0; for (let i = 0; i < w.N; i++) s += w.A[i] * 2 + w.W[i]; return s; });
    const bk0 = await page.evaluate(() => __sand.tools.state.water);
    const hp0 = await screenAt(66, 64);
    const m0 = await wetness();
    await page.mouse.move(hp0.x, hp0.y); await page.waitForTimeout(120);
    await page.mouse.down(); await page.waitForTimeout(1200); await page.mouse.up(); await page.waitForTimeout(200);
    const m1 = await wetness();
    await page.mouse.down(); await page.waitForTimeout(1200); await page.mouse.up(); await page.waitForTimeout(200);
    const m2 = await wetness();
    const bk1 = await page.evaluate(() => __sand.tools.state.water);
    ok('E12', '按住噴：地上多了水（或沙變濕）', m1 - m0 > 255 * 20, '水×2＋濕度 +' + (m1 - m0));
    ok('E12', '再噴一次還有水（用不完）、水桶的水沒少', m2 - m1 > 255 * 20 && bk1 === bk0, '第二次 +' + (m2 - m1) + '、水桶 ' + Math.round(bk0) + ' → ' + Math.round(bk1));

    /* ---------- E13 鏡頭：按住 D 往畫面右邊走、W 往畫面裡面走；Q 往左轉、E 往右轉（D022） ---------- */
    console.log('E13 鏡頭');
    const camNow = () => page.evaluate(() => ({ x: __sand.cam.target.x, z: __sand.cam.target.z, th: __sand.cam.goal.theta }));
    async function holdKey(k, ms) { await page.keyboard.down(k); await page.waitForTimeout(ms); await page.keyboard.up(k); await page.waitForTimeout(100); }
    const c0 = await camNow();
    await holdKey('d', 500);
    const c1 = await camNow();
    // 畫面右邊＝(cos θ, 0, -sin θ)，往畫面裡面＝(-sin θ, 0, -cos θ)
    const along = (a, b, ex, ez) => (b.x - a.x) * ex + (b.z - a.z) * ez;
    const rx = Math.cos(c0.th), rz = -Math.sin(c0.th), ix = -Math.sin(c0.th), iz = -Math.cos(c0.th);
    ok('E13', '按住 D：往畫面右邊走', along(c0, c1, rx, rz) > 5 && Math.abs(along(c0, c1, ix, iz)) < 1, '右 ' + along(c0, c1, rx, rz).toFixed(1) + '、前後 ' + along(c0, c1, ix, iz).toFixed(1));
    await holdKey('w', 500);
    const c2 = await camNow();
    ok('E13', '按住 W：往畫面裡面走', along(c1, c2, ix, iz) > 5 && Math.abs(along(c1, c2, rx, rz)) < 1, '前 ' + along(c1, c2, ix, iz).toFixed(1) + '、左右 ' + along(c1, c2, rx, rz).toFixed(1));
    await holdKey('q', 400);
    const c3 = await camNow();
    await holdKey('e', 400);
    const c4 = await camNow();
    ok('E13', 'Q 往左轉、E 往右轉（跟 ↺、↻ 一樣）', c3.th > c2.th + 0.05 && c4.th < c3.th - 0.05, 'θ ' + c2.th.toFixed(2) + ' → ' + c3.th.toFixed(2) + ' → ' + c4.th.toFixed(2));
    await page.evaluate(() => { const w = __sand.world; __sand.setCam(Math.PI + 0.35, 0.98, 178, 64 + (w.NX - 128) / 2, 68 + w.NZ - 128); });   // 放回開場的位置，後面才點得到
    await page.waitForTimeout(800);

    /* 共用：整張格子（D、W、F、S、A）＋鏟子裡的沙算一個指紋，比「一格不差」 */
    const finger = () => page.evaluate(() => {
      const w = __sand.world; let h = 2166136261;
      for (const a of [w.D, w.W, w.F, w.S, w.A]) for (let i = 0; i < a.length; i++) h = Math.imul(h ^ a[i], 16777619);
      return (h >>> 0) + '/' + __sand.tools.state.load.mass;
    });

    /* ---------- E16 音效（D025）：每一種聲音離線畫出來都有聲音；前面挖、倒、壓模具、裝水、拍、噴水都有叫到；右上角可以關、再開 ---------- */
    console.log('E16 音效');
    const snd = await page.evaluate(async () => {
      const out = { state: Sound.state, silent: [] };
      for (const name of Sound.names) {
        const oac = new OfflineAudioContext(1, 44100 * 4.5, 44100);
        Sound.voice(name, oac, oac.destination, 0.01);
        const d = (await oac.startRendering()).getChannelData(0);
        let peak = 0; for (let i = 0; i < d.length; i++) peak = Math.max(peak, Math.abs(d[i]));
        if (!(peak > 0.02)) out.silent.push(name + ' ' + peak.toFixed(4));
      }
      out.played = Object.assign({}, Sound.played);
      out.n = Sound.names.length;
      return out;
    });
    ok('E16', '按過滑鼠之後聲音開著', snd.state === 'running' || snd.state === 'suspended', snd.state);
    ok('E16', snd.n + ' 種聲音，每一種離線畫出來都有聲音', snd.n >= 10 && snd.silent.length === 0, snd.silent.join('、'));
    const wantSnd = ['dig', 'dump', 'stamp', 'fill', 'pat', 'loop:water'];
    ok('E16', '前面用工具時有叫到聲音（' + wantSnd.join('、') + '）', wantSnd.every(k => snd.played[k] > 0), JSON.stringify(snd.played));
    await page.click('#btnMute'); await page.waitForTimeout(400);
    const off = await page.evaluate(() => ({ m: Sound.muted, lv: Sound.level, ls: localStorage.getItem('sand-beach.mute'), txt: document.getElementById('btnMute').textContent }));
    await page.click('#btnMute'); await page.waitForTimeout(400);
    const on = await page.evaluate(() => ({ m: Sound.muted, lv: Sound.level }));
    ok('E16', '按 🔊 關掉（音量 0、記在瀏覽器裡），再按打開', off.m && off.lv < 0.01 && off.ls === '1' && off.txt === '🔇' && !on.m && on.lv > 0.3,
       '關 ' + off.lv.toFixed(3) + '、開 ' + on.lv.toFixed(3));

    /* ---------- E17 上一步（D026）：挖一鏟後按 Ctrl+Z、按「上一步」，格子和鏟子回到挖之前；整平之後按上一步，沙灘回來 ---------- */
    if (run('E17', '上一步')) {
      await page.click('#toolbar .tbtn[data-tool="shovel"]');
      await asleep();
      const fpU0 = await finger();
      await clickAt(70, 50);
      await asleep();
      const fpU1 = await finger();
      await page.keyboard.press('Control+z'); await page.waitForTimeout(200);
      const fpU2 = await finger();
      ok('E17', '挖一鏟後按 Ctrl+Z：格子、鏟子回到挖之前', fpU1 !== fpU0 && fpU2 === fpU0, fpU0 + ' → ' + fpU1 + ' → ' + fpU2);
      await clickAt(70, 50);
      await clickAt(50, 44);                                   // 挖、倒：兩步
      await page.click('#btnUndo'); await page.waitForTimeout(200);
      const fpU3 = await finger();
      await page.click('#btnUndo'); await page.waitForTimeout(200);
      const fpU4 = await finger();
      ok('E17', '挖、倒之後按兩次「上一步」：先回到倒之前（鏟子裡有沙）、再回到挖之前', /\/[1-9]/.test(fpU3) && fpU4 === fpU0, fpU3 + ' → ' + fpU4);
      await page.click('#btnReset'); await page.click('#cfYes'); await page.waitForTimeout(200);
      const fpU5 = await finger();
      await page.keyboard.press('Control+z'); await page.waitForTimeout(200);
      const fpU6 = await finger();
      ok('E17', '整平之後按上一步：沙灘回來', fpU5 !== fpU0 && fpU6 === fpU0);
    }

    /* ---------- E18 小東西（D027）：插一支小旗子、放一個貝殼；挖掉旗子底下的沙，旗子掉到洞底；點貝殼拿起來，按上一步又回來 ---------- */
    if (run('E18', '小東西')) {
      await page.click('#toolbar .tbtn[data-tool="deco"]');
      await page.click('#decos .mbtn[data-deco="flag"]');
      await clickAt(46, 76);
      await page.click('#decos .mbtn[data-deco="shell"]');
      await clickAt(54, 76);
      const pr0 = await page.evaluate(() => { const w = __sand.world; return { list: __sand.props.list(), surf: __sand.sim.surfaceY(w, 46 + (w.NX - 128) / 2, 76 + w.NZ - 128) }; });
      const flag0 = pr0.list.find(p => p.k === 'flag');
      ok('E18', '點沙灘：插了一支小旗子、放了一個貝殼，旗子在沙面上', pr0.list.length === 2 && flag0 && pr0.list.some(p => p.k === 'shell') &&
         Math.abs(flag0.y - pr0.surf) < 1, pr0.list.map(p => p.k + '@' + p.x.toFixed(0) + ',' + p.y.toFixed(1) + ',' + p.z.toFixed(0)).join(' ') + '（沙面 ' + pr0.surf.toFixed(1) + '）');
      await page.click('#toolbar .tbtn[data-tool="shovel"]');
      await clickAt(46, 76);
      await page.waitForFunction(() => !__sand.props.items.some(p => p.falling), null, { timeout: 10000 }).catch(() => {});
      await page.waitForTimeout(600);
      const flag1 = await page.evaluate(() => { const p = __sand.props.items.find(q => q.kind === 'flag'); return { y: p.y, falling: p.falling, below: __sand.sim.sandAt(__sand.world, p.x, p.y - 0.7, p.z) }; });
      ok('E18', '挖掉旗子底下的沙：旗子掉下去，停在洞底的沙上', flag1.y < flag0.y - 1.5 && !flag1.falling && flag1.below >= 128, 'y ' + flag0.y.toFixed(1) + ' → ' + flag1.y.toFixed(1));
      await page.click('#toolbar .tbtn[data-tool="deco"]');
      const shellAt = await page.evaluate(() => { const p = __sand.props.items.find(q => q.kind === 'shell'); return __sand.screenOf(p.x, p.y + 0.8, p.z); });
      await page.mouse.move(shellAt.x, shellAt.y); await page.waitForTimeout(250);
      await page.mouse.down(); await page.waitForTimeout(60); await page.mouse.up(); await page.waitForTimeout(250);
      const pr2 = await page.evaluate(() => __sand.props.list().map(p => p.k).join());
      await page.keyboard.press('Control+z'); await page.waitForTimeout(200);
      const pr3 = await page.evaluate(() => __sand.props.list().map(p => p.k).join());
      ok('E18', '點貝殼：拿起來；按上一步：貝殼回來', pr2 === 'flag' && pr3.split(',').sort().join() === 'flag,shell', pr2 + ' → ' + pr3);
    }

    /* ---------- E19 拍照（D028）：按「拍照」跳出照片（PNG，看得到天空和沙）、可以存成「沙灘照片-日期-時間.png」，有喀嚓聲 ---------- */
    console.log('E19 拍照');
    const shots0 = await page.evaluate(() => Sound.played.photo || 0);
    await page.click('#btnPhoto');
    await page.waitForSelector('#photo.show', { timeout: 5000 });
    const ph = await page.evaluate(async () => {
      const img = document.getElementById('photoImg'), a = document.getElementById('photoSave');
      await img.decode();
      const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
      const x = c.getContext('2d'); x.drawImage(img, 0, 0);
      const at = (fx, fy) => Array.from(x.getImageData(Math.floor(c.width * fx), Math.floor(c.height * fy), 1, 1).data);
      return { png: img.src.startsWith('data:image/png'), w: img.naturalWidth, h: img.naturalHeight, top: at(0.5, 0.05), mid: at(0.5, 0.55),
               dl: a.download, same: a.href === img.src, shots: Sound.played.photo };
    });
    ok('E19', '照片是整個畫面的 PNG：上面偏藍、中間是沙', ph.png && ph.w >= 1280 && ph.top[2] > ph.top[0] + 20 && ph.mid[0] > ph.mid[2] + 20,
       ph.w + '×' + ph.h + '、上 ' + ph.top.slice(0, 3).join(',') + '、中 ' + ph.mid.slice(0, 3).join(','));
    ok('E19', '「存到電腦」存成 沙灘照片-日期-時間.png，喀嚓響一聲', /^沙灘照片-\d{8}-\d{6}\.png$/.test(ph.dl) && ph.same && ph.shots === shots0 + 1, ph.dl);
    await page.click('#photoClose');
    ok('E19', '按「好了」關掉照片', await page.evaluate(() => !document.getElementById('photo').classList.contains('show')));

    /* ---------- E21 小螃蟹（D030）：三隻都站在沙面上、會走；在一隻旁邊 15 格挖個洞，有一隻跑去躲在洞底 ---------- */
    if (run('E21', '小螃蟹')) {
      const crabNow = () => page.evaluate(() => __sand.crabs.items.map(c => ({ x: c.x, z: c.z, y: c.y, sink: c.sink, state: c.state, ground: __sand.crabs.heightAt(c.x, c.z) })));
      const cr0 = await crabNow();
      await page.waitForTimeout(2500);
      const cr1 = await crabNow();
      const onSand = cr1.every(c => c.state === 'hop' || Math.abs(c.y - c.ground) < 1.5);
      const walked = Math.max(...cr1.map((c, k) => Math.hypot(c.x - cr0[k].x, c.z - cr0[k].z)));
      ok('E21', cr1.length + ' 隻小螃蟹站在沙面上（差 1.5 格內），2.5 秒內有走動', cr1.length === 3 && onSand && walked > 1,
         cr1.map(c => c.state + ' ' + (c.y - c.ground).toFixed(2)).join('、') + '；最多走 ' + walked.toFixed(1) + ' 格');
      // 挑一隻，在牠旁邊 15 格（嚇不到牠，SCARE 9 格）挖個洞
      const hole = await page.evaluate(() => {
        const c = __sand.crabs.items[1], w = __sand.world;
        const hx = c.x + (c.x < w.NX / 2 ? 15 : -15), hz = Math.min(w.NZ - 12, Math.max(12, c.z - 4));
        return { x: Math.round(hx), z: Math.round(hz) };
      });
      await page.click('#toolbar .tbtn[data-tool="shovel"]');
      if (await page.evaluate(() => __sand.tools.state.load.mass > 0)) await clickAt(64, 64);   // E18 挖過，鏟子裡還有沙：先倒在畫面中間，下一下才是挖
      const emptied = await page.evaluate(() => __sand.tools.state.load.mass === 0);
      // 記下挖洞時通知了哪一隻（main 每挖一鏟叫一次 crabs.noteHole）
      await page.evaluate(() => {
        const cr = __sand.crabs, orig = cr.noteHole; window.__holes = []; window.__trail = [];
        cr.noteHole = (x, y, z) => { const c = orig(x, y, z); __holes.push({ x, z, k: c ? cr.items.indexOf(c) : -1 }); return c; };
        window.__trailT = setInterval(() => __trail.push(cr.items.map(c => c.state).join('/')), 1000);
      });
      await clickAtRaw(hole.x, hole.z);                        // 從螃蟹的位置算的，已經是大網格的真座標
      const note = await page.evaluate(() => __holes[__holes.length - 1] || null);
      const crabsAtDig = await page.evaluate(() => __sand.crabs.items.map(c => c.state + '@' + c.x.toFixed(0) + ',' + c.z.toFixed(0)).join(' '));
      const hid = note && note.k >= 0 && await page.waitForFunction(n => { const c = __sand.crabs.items[n.k]; return c.state === 'hide' && Math.hypot(c.x - n.x, c.z - n.z) < 1.5; },
                                                                      note, { timeout: 30000 }).then(() => true, () => false);
      const hider = note && note.k >= 0 && await page.evaluate(n => { const c = __sand.crabs.items[n.k];
        return { d: Math.hypot(c.x - n.x, c.z - n.z), y: c.y, rim: __sand.sim.surfaceY(__sand.world, Math.round(n.x), Math.round(n.z) - 6) }; }, note);
      const trail = await page.evaluate(() => { clearInterval(__trailT); return __trail.join(' → '); });
      ok('E21', '挖了一個洞：離得最近的那隻跑去躲在洞底（比洞邊低）', hid && hider.y < hider.rim - 1,
         !note ? '挖洞沒有通知螃蟹（鏟子先倒空了：' + emptied + '）' : note.k < 0 ? '45 格內沒有閒著的螃蟹（洞 ' + note.x.toFixed(0) + ',' + note.z.toFixed(0) + '；那時 ' + crabsAtDig + '）'
         : '第 ' + note.k + ' 隻、離洞中心 ' + hider.d.toFixed(1) + ' 格、高 ' + hider.y.toFixed(1) + '（洞邊 ' + hider.rim.toFixed(1) + '）' + (hid ? '' : '；狀態 ' + trail));
    }

    /* ---------- E20 海浪（D029）：按「叫浪來」：按鈕先不能按、浪聲；海面漲、網格靠海那邊有水、螃蟹往岸上跑；
       浪過了按鈕又能按、網格外的沙也變濕；按上一步回到浪來之前 ---------- */
    console.log('E20 海浪');
    await asleep();
    const fpW0 = await finger();
    const waves0 = await page.evaluate(() => Sound.played.wave || 0);
    await page.click('#btnWave');
    const wv1 = await page.evaluate(() => ({ dis: document.getElementById('btnWave').disabled, on: !!__sand.world.wave, snd: Sound.played.wave }));
    ok('E20', '按「叫浪來」：浪開始、按鈕先不能按、浪聲響一次', wv1.on && wv1.dis && wv1.snd === waves0 + 1);
    // headless 一幀很慢，直接推模擬步數到浪最高的時候，再等一幀讓畫面跟上
    await page.evaluate(() => { const s = __sand; while (s.world.wave && s.world.wave.t < s.sim.WAVE.rise + 10) s.sim.step(s.world); });
    await page.waitForTimeout(400);
    const wv2 = await page.evaluate(() => {
      const s = __sand, w = s.world; let near = 0;
      for (let y = 0; y < w.NY; y++) for (let z = w.NZ - 25; z < w.NZ; z++) for (let x = 0; x < w.NX; x++) near += w.A[(y * w.NZ + z) * w.NX + x];
      // 遮罩（D032）：最靠海 5 排、水到海面高的柱子交給海的 shader 畫
      const m = s.look.maskData; let edge = 0;
      for (let z = w.NZ - 5; z < w.NZ; z++) for (let x = 0; x < w.NX; x++) if (m[z * w.NX + x] === 255) edge++;
      return { lv: s.sim.waveLevel(w), sea: s.look.seaLevel, seaY: w.seaY, near: near / 255, crabs: s.crabs.items.map(c => c.state), edge: edge / (5 * w.NX) };
    });
    ok('E20', '浪最高的時候：海面漲 4 格以上、畫面的海跟著漲、網格靠海 25 排有水', wv2.lv > wv2.seaY + 4 && Math.abs(wv2.sea - wv2.lv) < 0.5 && wv2.near > 500,
       '海面 ' + wv2.lv.toFixed(1) + '（畫的 ' + wv2.sea.toFixed(1) + '）、靠海的水 ' + wv2.near.toFixed(0) + ' 格');
    ok('E20', '浪水跟網格外的海用同一支 shader 畫：最靠海 5 排九成以上交給海（網格邊上不會畫出一塊方的水）', wv2.edge > 0.9, (wv2.edge * 100).toFixed(0) + '%');
    ok('E20', '螃蟹往岸上跑（或已經在岸上）', wv2.crabs.every(st => st === 'flee' || st === 'hop') || (await page.evaluate(() => __sand.crabs.items.every(c => c.state === 'flee' || c.state === 'hop' || c.z <= __sand.world.NZ - 68))), wv2.crabs.join('、'));
    await page.evaluate(() => { const s = __sand; while (s.world.wave) s.sim.step(s.world); });
    await page.waitForTimeout(400);
    const wv3 = await page.evaluate(() => ({ dis: document.getElementById('btnWave').disabled, wet: __sand.look.wetUpTo, seaY: __sand.world.seaY, sea: __sand.look.seaLevel,
                                             mask: __sand.look.maskData.reduce((s, v) => s + v, 0) }));
    ok('E20', '浪過了：按鈕又能按、海面退回去、遮罩清空、網格外的沙也打濕到浪最高的地方', !wv3.dis && Math.abs(wv3.sea - wv3.seaY) < 0.01 && wv3.mask === 0 && wv3.wet > wv3.seaY + 4, '濕到 ' + wv3.wet.toFixed(1));
    await page.keyboard.press('Control+z'); await page.waitForTimeout(200);
    ok('E20', '按上一步：回到浪來之前', (await finger()) === fpW0);

    /* ---------- E27 浪和小東西（D039）：靠海放貝殼、小石頭、小旗子（位置用探針量過：浪高 5～7 都是這個結果），叫浪：主迴圈會放新的貝殼、海星在海上；浪過了貝殼不見、小石頭還在、
       旗子倒了、新的留在沙灘上、跳提示；存下來讀回去旗子還是倒的；按上一步全部回到浪來之前 ---------- */
    console.log('E27 浪和小東西');
    const deco0 = await page.evaluate(() => {
      const s = __sand, w = s.world, ox = (w.NX - 128) / 2, oz = w.NZ - 128;
      const keep = JSON.stringify(s.props.list());
      for (const [k, x, z] of [['shell', 60, 124], ['pebble', 70, 124], ['flag', 80, 118]]) s.props.add(k, x + ox, s.sim.surfaceY(w, x + ox, z + oz), z + oz, 0, 1, 0, 0, 0);
      return { keep, before: JSON.stringify(s.props.list()), n: s.props.count };
    });
    await page.click('#btnWave');
    // 前 20 步由遊戲自己的主迴圈走（驗接線），之後一步一步快轉
    const came = await page.waitForFunction(() => __sand.props.items.filter(p => p.gift).length, null, { timeout: 20000 }).then(h => h.jsonValue(), () => 0);
    const wash = await page.evaluate(() => {
      const s = __sand, w = s.world; let guard = 0, lying = null;
      while (w.wave && guard++ < 800) { s.sim.step(w); s.props.waveStep(w.NX / 2); s.props.update(1 / 90); }
      for (let k = 0; k < 90; k++) s.props.update(1 / 90);
      const it = s.props.items, flag = it.find(p => p.kind === 'flag' && p.lying);
      const off = p => Math.abs(p.y - s.sim.surfaceY(w, Math.round(p.x), Math.round(p.z)));
      if (flag) { const l = s.props.list(); s.props.setAll(l); lying = JSON.stringify(s.props.list()) === JSON.stringify(l) && s.props.items.some(p => p.lying && p.tip === 1); }
      return { list: s.props.list(), flag: !!flag, lying, floating: s.props.items.some(p => p.afloat), off: Math.max(...s.props.items.map(off)) };
    });
    const before27 = JSON.parse(deco0.before), has = (l, k, x) => l.some(p => p.k === k && Math.abs(p.x - x) < 0.01);
    const [sx, px27] = [60, 70].map(v => v + OX);
    ok('E27', '叫浪：海上多了 2～4 個新的貝殼、海星；浪過了都留在沙灘上', came >= 2 && came <= 4 && wash.list.length >= before27.length - 1 + came - 1 && !wash.floating && wash.off < 1,
       '帶來 ' + came + ' 個、總共 ' + before27.length + ' → ' + wash.list.length + ' 個、離沙面最多 ' + wash.off.toFixed(2) + ' 格');
    ok('E27', '靠海的貝殼被沖走、小石頭還在原地、小旗子倒了（存下來再讀回去還是倒的）', has(before27, 'shell', sx) && !has(wash.list, 'shell', sx) && has(wash.list, 'pebble', px27) && wash.flag && wash.lying);
    await page.keyboard.press('Control+z'); await page.waitForTimeout(200);
    ok('E27', '按上一步：小東西都回到浪來之前', (await page.evaluate(() => JSON.stringify(__sand.props.list()))) === deco0.before);
    await page.evaluate(k => __sand.props.setAll(JSON.parse(k)), deco0.keep);     // 放回 E27 之前的，後面 E14 要存 E18 放的
    await asleep();

    /* ---------- E14 存檔：存在第 1 格 → 整平 → 拿出來，每一格跟存的時候一樣；重新開頁面還在；已經存過的格子要按兩次才蓋掉（D021） ---------- */
    if (run('E14', '存檔')) {
      await page.click('#toolbar .tbtn[data-tool="shovel"]');
      await clickAt(60, 50);                                   // 挖一鏟（鏟子裡有沙，也要存）
      await asleep();
      const fpSaved = await finger();
      const propsNow = () => page.evaluate(() => JSON.stringify(__sand.props.list()));
      const propsSaved = await propsNow();                     // E18 放的小東西也要存（D027）
      const openSaves = async () => { await page.click('#btnSave'); await page.waitForSelector('.slot[data-slot="1"]'); };
      await openSaves();
      const empty1 = await page.evaluate(() => !document.querySelector('.slot[data-slot="1"] img'));
      await page.click('.slot[data-slot="1"] .sv');
      await page.waitForSelector('.slot[data-slot="1"] img', { timeout: 20000 });
      ok('E14', '空的第 1 格按「存在這裡」：存好、有縮圖', empty1 && (await page.evaluate(() => (localStorage.getItem('sand-beach.save.1') || '').length)) > 1000);
      await page.click('#savesClose');
      await page.click('#btnReset'); await page.click('#cfYes'); await page.waitForTimeout(200);
      const fpReset = await finger();
      const loadSlot1 = async () => {
        await openSaves();
        await page.click('.slot[data-slot="1"] .ld');
        await page.waitForFunction(() => !document.getElementById('saves').classList.contains('show'), null, { timeout: 20000 });
        await page.waitForTimeout(200);
      };
      await loadSlot1();
      const fpLoaded = await finger();
      ok('E14', '整平之後按「拿出來玩」：沙、濕度、壓實、支撐、水、鏟子裡的沙都跟存的時候一樣', fpReset !== fpSaved && fpLoaded === fpSaved, '存 ' + fpSaved + '、整平 ' + fpReset + '、拿出來 ' + fpLoaded);
      const propsLoaded = await propsNow();
      ok('E14', '擺在沙灘上的小東西也一起拿出來', propsSaved.length > 10 && propsLoaded === propsSaved, propsSaved.length > 10 ? JSON.parse(propsSaved).length + ' 個' : '存的時候沒有小東西');
      await page.reload();
      await page.waitForFunction(() => window.__sand && window.__sand.ready, null, { timeout: 60000 });
      await page.click('#start');
      await loadSlot1();
      const fpReload = await finger();
      ok('E14', '重新開頁面之後存檔還在，拿出來一樣', fpReload === fpSaved, fpReload);
      await openSaves();
      const time0 = await page.evaluate(() => JSON.parse(localStorage.getItem('sand-beach.save.1')).time);
      await page.click('.slot[data-slot="1"] .sv');
      await page.waitForTimeout(300);
      const once = await page.evaluate(() => ({ time: JSON.parse(localStorage.getItem('sand-beach.save.1')).time, warn: document.querySelector('.slot[data-slot="1"] .sv').classList.contains('warn') }));
      await page.click('.slot[data-slot="1"] .sv');
      await page.waitForFunction(t => JSON.parse(localStorage.getItem('sand-beach.save.1')).time !== t, time0, { timeout: 20000 }).catch(() => {});
      const time2 = await page.evaluate(() => JSON.parse(localStorage.getItem('sand-beach.save.1')).time);
      ok('E14', '已經存過的格子：按一次先問、再按一次才蓋掉', once.time === time0 && once.warn && time2 !== time0);
      await page.click('#savesClose');
    }

    /* ---------- E15 匯出：tools/export-game.cjs 匯到系統暫存區，只有 index.html 和它載的檔；
       另開一頁用 file:// 開匯出來的 index.html 開得起來、沒有錯誤；再匯一次會清掉重來；
       匯進原始碼、目標資料夾有別的東西、--out 沒給路徑都不匯（別人的檔不動）（D024） ---------- */
    if (run('E15', '匯出')) {
      const { spawnSync } = require('child_process');
      const os = require('os');
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sand-beach-export-'));
      try {
        const exportTo = (...args) => spawnSync(process.execPath, [path.join(ROOT, 'tools', 'export-game.cjs'), ...args], { encoding: 'utf8' });
        const out = path.join(tmp, 'game');
        const r = exportTo('--out', out);
        const want = ['index.html', ...[...fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').matchAll(/<script\s+src="([^"]+)"/g)].map(m => m[1])].sort();
        const listAll = d => fs.readdirSync(d, { recursive: true }).filter(f => fs.statSync(path.join(d, f)).isFile()).map(f => f.replace(/\\/g, '/')).sort();
        const got = r.status === 0 ? listAll(out) : [];
        ok('E15', '匯出成功，裡面只有 index.html 和它載的 ' + (want.length - 1) + ' 支', r.status === 0 && JSON.stringify(got) === JSON.stringify(want),
           r.status === 0 ? got.join('、') : 'exit ' + r.status + ' ' + r.stdout);
        const p2 = await browser.newPage({ viewport: { width: 800, height: 600 }, locale: 'zh-TW' });
        const err2 = [];
        p2.on('pageerror', e => err2.push(e.message));
        p2.on('console', m => { if (m.type() === 'error') err2.push('console: ' + m.text()); });
        await p2.goto('file:///' + path.join(out, 'index.html').replace(/\\/g, '/'));
        await p2.waitForFunction(() => window.__sand && window.__sand.ready, null, { timeout: 60000 });
        const v2 = await p2.evaluate(() => ({ ver: __sand.version, tools: document.querySelectorAll('#toolbar .tbtn').length }));
        await p2.close();
        ok('E15', '用 file:// 開匯出來的 index.html：開得起來、版本一樣、工具列齊、沒有錯誤',
           v2.ver === wantVer && v2.tools === wantTools && err2.length === 0, 'v' + v2.ver + '、工具 ' + v2.tools + ' 把' + (err2.length ? '、' + err2[0] : ''));
        fs.writeFileSync(path.join(out, 'old-file.txt'), '上一次匯出留下的');
        const again = exportTo('--out', out);
        ok('E15', '再匯一次：上一次匯出的整個清掉重來（舊檔不會留著）', again.status === 0 && !fs.existsSync(path.join(out, 'old-file.txt')));
        const other = path.join(tmp, 'other');
        fs.mkdirSync(other); fs.writeFileSync(path.join(other, 'mine.txt'), '別人的檔');
        const r3 = exportTo('--out', other), r4 = exportTo('--out', path.join(ROOT, 'src')), r5 = exportTo('--out');
        ok('E15', '目標有別的東西、匯進原始碼、--out 沒給路徑：都不匯，別人的檔還在',
           r3.status === 1 && fs.readdirSync(other).join() === 'mine.txt' && r4.status === 1 && r5.status === 1,
           'exit ' + [r3.status, r4.status, r5.status].join('／'));
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    }

    /* ---------- E22 大鏟子（D035）：按 9 換大鏟子；點一下挖起來的沙比小鏟子多很多（小鏟子一鏟約 150 格）、按鈕亮小圓點；再點一下倒出來，沙量回到原本 ---------- */
    console.log('E22 大鏟子');
    await page.keyboard.press('9'); await page.waitForTimeout(150);
    const bTool = await page.evaluate(() => __sand.tools.state.tool);
    if (await page.evaluate(() => __sand.tools.state.big.mass > 0)) await clickAt(64, 64);   // 前面的案例留了沙在裡面：先倒掉
    await asleep();
    const bs0 = (await totals()).sand;
    await clickAt(96, 22);
    const bg = await page.evaluate(() => ({ mass: __sand.tools.state.big.mass, dot: document.querySelector('.tbtn[data-tool="big"]').classList.contains('loaded') }));
    const bs1 = (await totals()).sand;
    ok('E22', '按 9 換大鏟子，點一下挖起 350 格以上的沙（小鏟子約 150 格），工具列的按鈕亮小圓點', bTool === 'big' && bg.mass > 255 * 350 && bs0 - bs1 === bg.mass && bg.dot,
       '挖起 ' + (bg.mass / 255).toFixed(0) + ' 格、沙灘少了 ' + ((bs0 - bs1) / 255).toFixed(0) + ' 格');
    await clickAt(84, 22);
    const bs2 = (await totals()).sand;
    ok('E22', '再點一下倒出來：大鏟子空了、沙量回到原本', bs2 === bs0 && (await page.evaluate(() => __sand.tools.state.big.mass)) === 0, '差 ' + (bs2 - bs0));

    /* ---------- E23 水道鏟（D035）：按 0 換水道鏟，按住拖過去挖出一條溝（中間低下去、兩邊的堤不會疊成高高的沙柱），沙量不變、有刮沙聲 ---------- */
    console.log('E23 水道鏟');
    await page.keyboard.press('0'); await page.waitForTimeout(150);
    await asleep();
    // z 36 那一排：再靠近玩家的話在畫面最下面，會被工具列擋住（滑鼠點到的是按鈕，不是沙灘）
    const tr0 = await page.evaluate(() => { const s = __sand.sim, w = __sand.world, OX = (w.NX - 128) / 2, OZ = w.NZ - 128, a = []; for (let z = 25; z <= 47; z++) a.push(s.surfaceY(w, 64 + OX, z + OZ)); return { sec: a, sand: s.totals(w).sand, snd: Sound.played['loop:trench'] || 0 }; });
    await drag(40, 36, 90, 36);
    await asleep();
    const tr1 = await page.evaluate(() => { const s = __sand.sim, w = __sand.world, OX = (w.NX - 128) / 2, OZ = w.NZ - 128, a = []; for (let z = 25; z <= 47; z++) a.push(s.surfaceY(w, 64 + OX, z + OZ)); return { sec: a, sand: s.totals(w).sand, snd: Sound.played['loop:trench'] || 0, tool: __sand.tools.state.tool }; });
    const trDepth = tr0.sec[11] - tr1.sec[11], trBank = Math.max(...tr1.sec.map((h, k) => h - tr0.sec[k]));
    ok('E23', '按 0 換水道鏟，拖過去：溝中間低下去 1.5 格以上、堤最多高出 2.5 格、沙量不變、有刮沙聲',
       tr1.tool === 'trench' && trDepth > 1.5 && trBank < 2.5 && tr1.sand === tr0.sand && tr1.snd > tr0.snd,
       '中間低了 ' + trDepth.toFixed(2) + '、堤最多高了 ' + trBank.toFixed(2) + '、沙量差 ' + (tr1.sand - tr0.sand));

    /* ---------- E26 玩的範圍放大（D038）：開場的畫面左右兩邊、靠近玩家那邊的沙灘（原本是範圍外畫出來的假地面）點下去挖得起來；
       按住 A 一直往左走，看的地方停在範圍裡（畫面上不會跑出一大片範圍外的沙灘） ---------- */
    console.log('E26 玩的範圍');
    await page.evaluate(() => { const w = __sand.world; __sand.setCam(Math.PI + 0.35, 0.98, 178, 64 + (w.NX - 128) / 2, 68 + w.NZ - 128); });
    await page.waitForTimeout(600);
    await page.keyboard.press('1'); await page.waitForTimeout(150);
    // 畫面上（工具列以上）32×20 個點從鏡頭打射線：打到格子裡的沙、範圍外的沙、還是海
    const view = await page.evaluate(() => {
      const T = THREE, ray = new T.Raycaster(), w = __sand.world, OX = (w.NX - 128) / 2, OZ = w.NZ - 128;
      const bar = document.getElementById('toolbar').getBoundingClientRect().top - 10, pts = [];
      let inG = 0, outG = 0;
      for (let j = 0; j < 20; j++) for (let i = 0; i < 32; i++) {
        const sx = (i + 0.5) / 32 * innerWidth, sy = (j + 0.5) / 20 * innerHeight;
        if (sy > bar || document.elementFromPoint(sx, sy) !== __sand.renderer.domElement) continue;   // 被按鈕蓋住的點不算（點下去是按鈕）
        ray.setFromCamera(new T.Vector2(sx / innerWidth * 2 - 1, 1 - sy / innerHeight * 2), __sand.camera);
        const o = ray.ray.origin, d = ray.ray.direction;
        const h = __sand.sim.raycast(w, o.x + w.NX / 2, o.y, o.z + w.NZ / 2, d.x, d.y, d.z, 1500, true);
        if (!h || h.kind === 'sea') continue;
        if (!h.inGrid) { outG++; continue; }
        inG++;
        // 原本範圍外多遠（左右、內陸），挑最遠的去挖。離網格四邊 10 格以內的不挑：挖出來的洞碰到網格邊，
        // 同一點再點一下射線會穿過洞打到網格外，倒不出來（探針看過：z 250.6 挖完，同一點打到 z 255.5）
        const away = Math.max(OX - h.x, h.x - (OX + 127), OZ - h.z);
        if (away > 6 && h.x > 10 && h.x < w.NX - 11 && h.z > 10 && h.z < w.NZ - 11) pts.push({ sx, sy, x: h.x, z: h.z, away });
      }
      const left = pts.filter(p => p.x < OX).sort((a, b) => b.away - a.away)[0], right = pts.filter(p => p.x > OX + 127).sort((a, b) => b.away - a.away)[0];
      return { inG, outG, picks: [left, right].filter(Boolean) };
    });
    ok('E26', '開場畫面上的沙灘九成以上在玩的範圍裡（原本約七成）', view.inG / (view.inG + view.outG) > 0.9,
       (100 * view.inG / (view.inG + view.outG)).toFixed(0) + '%（範圍裡 ' + view.inG + ' 點、範圍外 ' + view.outG + ' 點）');
    const edgeDig = [];
    for (const pk of view.picks) {
      const sx = pk.sx, sy = pk.sy, at = { x: pk.x, z: pk.z, away: pk.away };
      const s0 = (await totals()).sand;
      await page.mouse.move(sx, sy); await page.waitForTimeout(120);
      await page.mouse.down(); await page.waitForTimeout(60); await page.mouse.up();
      await page.waitForTimeout(150); await waitIdle();
      const got = await page.evaluate(() => __sand.tools.state.load.mass), s1 = (await totals()).sand;
      await page.mouse.down(); await page.waitForTimeout(60); await page.mouse.up();     // 倒回去
      await page.waitForTimeout(150); await waitIdle();
      edgeDig.push({ at, got, diff: s0 - s1, back: await page.evaluate(() => __sand.tools.state.load.mass) });
    }
    ok('E26', '開場畫面左邊、右邊原本範圍外的沙灘（離原本的邊 6 格以上）點下去挖得起來：挖起來的量＝沙灘少掉的，再點一下倒回去',
       edgeDig.length === 2 && edgeDig.every(e => e.got > 255 * 30 && e.diff === e.got && e.back === 0),
       edgeDig.map(e => Math.round(e.at.x) + ',' + Math.round(e.at.z) + '（離原本的邊 ' + e.at.away.toFixed(0) + ' 格）挖起 ' + (e.got / 255).toFixed(0) + ' 格').join('、') || '畫面上找不到原本範圍外的沙');
    // 按住 A（往畫面左邊）走 4 秒：開場的方向，畫面左邊是世界的 +x
    const x0 = await page.evaluate(() => __sand.cam.target.x);
    await page.keyboard.down('a'); await page.waitForTimeout(4000); await page.keyboard.up('a');
    const tgt = await page.evaluate(() => ({ x: __sand.cam.target.x, r: __sand.cam.r, NX: __sand.world.NX }));
    const lim = tgt.NX / 2 - tgt.r * 0.45;
    ok('E26', '按住 A 往左走 4 秒：走了一段，停在範圍裡（離邊至少「拉多遠 × 0.45」）', Math.abs(tgt.x - x0) > 10 && Math.abs(tgt.x) <= lim + 0.5,
       '看的地方 x ' + x0.toFixed(1) + ' → ' + tgt.x.toFixed(1) + '（最多到 ±' + lim.toFixed(1) + '）');
    await page.evaluate(() => { const w = __sand.world; __sand.setCam(Math.PI + 0.35, 0.98, 178, 64 + (w.NX - 128) / 2, 68 + w.NZ - 128); });
    await page.waitForTimeout(600);

    /* ---------- E24 小手抓東西（D034）：指到貝殼按住拖到別處放開，貝殼跟著走、放開掉回沙上、按上一步回到原處；
       抓小螃蟹：抓著的時候在半空中踢腳，放開掉下來跑掉；放進洞裡會躲起來 ---------- */
    if (run('E24', '小手抓東西')) {
      await page.keyboard.press('2'); await page.waitForTimeout(150);
      const snd0 = await page.evaluate(() => Object.assign({}, Sound.played));
      const sh0 = await page.evaluate(() => {
        const s = __sand, w = s.world, x = 104 + (w.NX - 128) / 2, z = 46 + w.NZ - 128, y = s.sim.surfaceY(w, x, z);
        const p = s.props.add('shell', x, y, z, 0, 1, 0, 0, 0);
        return { x: p.x, y: p.y, z: p.z, n: s.props.count };
      });
      const shAt = await page.evaluate(p => __sand.screenOf(p.x, p.y + 0.6, p.z), sh0);
      await page.mouse.move(shAt.x, shAt.y); await page.waitForTimeout(250);
      const hint1 = await page.evaluate(() => document.getElementById('hint').textContent);
      await page.mouse.down(); await page.waitForTimeout(120);
      const to = await screenAt(104, 60);
      for (let k = 1; k <= 8; k++) { await page.mouse.move(shAt.x + (to.x - shAt.x) * k / 8, shAt.y + (to.y - shAt.y) * k / 8); await page.waitForTimeout(50); }
      await page.waitForTimeout(150);
      const shH = await page.evaluate(() => { const p = __sand.props.items[__sand.props.items.length - 1]; return { held: !!p.held, up: p.y - __sand.sim.surfaceY(__sand.world, Math.round(p.x), Math.round(p.z)) }; });
      await page.mouse.up();
      await page.waitForFunction(() => !__sand.props.items.some(p => p.falling || p.held), null, { timeout: 10000 }).catch(() => {});
      const sh1 = await page.evaluate(() => { const p = __sand.props.items[__sand.props.items.length - 1]; return { x: p.x, y: p.y, z: p.z, surf: __sand.sim.surfaceY(__sand.world, Math.round(p.x), Math.round(p.z)) }; });
      ok('E24', '指到貝殼有提示；按住拖：貝殼抓在半空中跟著走，放開掉回沙面上', /抓起來/.test(hint1) && shH.held && shH.up > 2 &&
         Math.hypot(sh1.x - sh0.x, sh1.z - sh0.z) > 8 && Math.abs(sh1.y - sh1.surf) < 1, '提示「' + hint1 + '」；抓著高出沙面 ' + shH.up.toFixed(1) + '；搬了 ' + Math.hypot(sh1.x - sh0.x, sh1.z - sh0.z).toFixed(1) + ' 格');
      await page.keyboard.press('Control+z'); await page.waitForTimeout(200);
      const sh2 = await page.evaluate(() => { const p = __sand.props.items[__sand.props.items.length - 1]; return { x: p.x, z: p.z }; });
      ok('E24', '按上一步：貝殼回到原處', Math.hypot(sh2.x - sh0.x, sh2.z - sh0.z) < 0.01);
      // 小螃蟹：讓第一隻停在 (100, 70)（測試的擺設），抓起來拖 12 格放開。crabAt 回的座標換回原本那張網格的座標（減 OX、OZ）
      const crabAt = () => page.evaluate(() => { const c = __sand.crabs.items[0], w = __sand.world, OX = (w.NX - 128) / 2, OZ = w.NZ - 128;
        return { state: c.state, x: c.x - OX, y: c.y, z: c.z - OZ, g: __sand.crabs.heightAt(c.x, c.z), scr: __sand.screenOf(c.x, c.y + 2, c.z) }; });
      const putCrab = (x, z) => page.evaluate(([x, z]) => { const c = __sand.crabs.items[0]; c.x = x; c.z = z; c.y = __sand.crabs.heightAt(x, z); c.state = 'idle'; c.t = 99; c.hole = null; }, [x + OX, z + OZ]);
      await putCrab(100, 70);
      await page.waitForTimeout(300);
      let cb = await crabAt();
      await page.mouse.move(cb.scr.x, cb.scr.y); await page.waitForTimeout(250);
      await page.mouse.down(); await page.waitForTimeout(120);
      const to2 = await screenAt(88, 70);
      for (let k = 1; k <= 8; k++) { await page.mouse.move(cb.scr.x + (to2.x - cb.scr.x) * k / 8, cb.scr.y + (to2.y - cb.scr.y) * k / 8); await page.waitForTimeout(50); }
      await page.waitForTimeout(150);
      const cbH = await crabAt();
      await page.mouse.up();
      await page.waitForFunction(() => __sand.crabs.items[0].state !== 'drop' && __sand.crabs.items[0].state !== 'held', null, { timeout: 5000 }).catch(() => {});
      const cbL = await crabAt();
      ok('E24', '抓小螃蟹：抓著的時候在半空中（高出沙面 3 格以上）、跟著拖過去；放開掉回沙上跑掉', cbH.state === 'held' && cbH.y - cbH.g > 3 && Math.hypot(cbH.x - 100, cbH.z - 70) > 6 &&
         (cbL.state === 'flee' || cbL.state === 'hide') && Math.abs(cbL.y - cbL.g) < 1.5, '抓著 ' + cbH.state + ' 高出 ' + (cbH.y - cbH.g).toFixed(1) + '、拖了 ' + Math.hypot(cbH.x - 100, cbH.z - 70).toFixed(1) + ' 格；放開後 ' + cbL.state);
      // 放進洞裡：大鏟子在 (110, 88) 挖個洞，把螃蟹抓過去放開
      await page.keyboard.press('9'); await page.waitForTimeout(150);
      if (await page.evaluate(() => __sand.tools.state.big.mass > 0)) await clickAt(64, 64);
      await clickAt(110, 88);
      await page.keyboard.press('2'); await page.waitForTimeout(150);
      await putCrab(100, 80);
      await page.waitForTimeout(300);
      cb = await crabAt();
      await page.mouse.move(cb.scr.x, cb.scr.y); await page.waitForTimeout(250);
      await page.mouse.down(); await page.waitForTimeout(120);
      // 抓著的東西跟滑鼠指到的沙面差一段（抓的那一刻記下來的，東西才不會一抓就跳過去）：先拖到洞，再看螃蟹實際在哪、照差的距離修正兩次
      let aim = { x: 110, z: 88 }, at3 = await screenAt(aim.x, aim.z);
      for (let k = 1; k <= 8; k++) { await page.mouse.move(cb.scr.x + (at3.x - cb.scr.x) * k / 8, cb.scr.y + (at3.y - cb.scr.y) * k / 8); await page.waitForTimeout(50); }
      for (let it = 0; it < 2; it++) {
        await page.waitForTimeout(300);
        const c = await crabAt();
        aim = { x: aim.x + 110 - c.x, z: aim.z + 88 - c.z };
        at3 = await screenAt(aim.x, aim.z); await page.mouse.move(at3.x, at3.y);
      }
      await page.waitForTimeout(300);
      const overHole = await crabAt();
      await page.mouse.up();
      await page.waitForFunction(() => __sand.crabs.items[0].state !== 'drop' && __sand.crabs.items[0].state !== 'held', null, { timeout: 5000 }).catch(() => {});
      const cbHole = await crabAt();
      const snd1 = await page.evaluate(() => Object.assign({}, Sound.played));
      ok('E24', '把小螃蟹放進挖好的洞：牠躲起來；抓、放、螃蟹吱吱都有聲音', cbHole.state === 'hide' &&
         (snd1.grab || 0) - (snd0.grab || 0) >= 3 && (snd1.drop || 0) - (snd0.drop || 0) >= 3 && (snd1.crab || 0) - (snd0.crab || 0) >= 2,
         '放開時在 ' + overHole.x.toFixed(1) + ',' + overHole.z.toFixed(1) + '（' + overHole.state + '）、放開後 ' + cbHole.state + '（' + cbHole.x.toFixed(0) + ',' + cbHole.z.toFixed(0) + '）；抓 ' + ((snd1.grab || 0) - (snd0.grab || 0)) + ' 次、放 ' + ((snd1.drop || 0) - (snd0.drop || 0)) + ' 次、吱吱 ' + ((snd1.crab || 0) - (snd0.crab || 0)) + ' 次');
    }

    /* ---------- E25 小螃蟹碰到小東西（D034）：走路撞到貝殼會把它推開；小石頭推不動，繞過去（不會穿過去） ---------- */
    if (run('E25', '小螃蟹推貝殼')) {
      const res = await page.evaluate(async () => {
        const s = __sand, w = s.world, OX = (w.NX - 128) / 2, OZ = w.NZ - 128, h = (x, z) => s.sim.surfaceY(w, x, z);
        const shell = s.props.add('shell', 40 + OX, h(40 + OX, 30 + OZ), 30 + OZ, 0, 1, 0, 0, 1);
        const peb = s.props.add('pebble', 40 + OX, h(40 + OX, 44 + OZ), 44 + OZ, 0, 1, 0, 0, 1);
        const [a, b] = [s.crabs.items[1], s.crabs.items[2]];
        // 測試的擺設：兩隻螃蟹從左邊橫著走過去，一隻對著貝殼、一隻對著小石頭
        Object.assign(a, { x: 30 + OX, z: 30 + OZ, y: s.crabs.heightAt(30 + OX, 30 + OZ), state: 'walk', tx: 52 + OX, tz: 30 + OZ, hole: null, pushed: 0 });
        Object.assign(b, { x: 30 + OX, z: 44 + OZ, y: s.crabs.heightAt(30 + OX, 44 + OZ), state: 'walk', tx: 52 + OX, tz: 44 + OZ, hole: null, pushed: 0 });
        let minPeb = 99;
        const t0 = performance.now();
        await new Promise(r => { const id = setInterval(() => { minPeb = Math.min(minPeb, Math.hypot(b.x - peb.x, b.z - peb.z)); if (performance.now() - t0 > 4000) { clearInterval(id); r(); } }, 30); });
        return { shellMoved: Math.hypot(shell.x - 40 - OX, shell.z - 30 - OZ), pushed: a.pushed, minPeb, pebMoved: Math.hypot(peb.x - 40 - OX, peb.z - 44 - OZ), shellOnSand: Math.abs(shell.y - h(Math.round(shell.x), Math.round(shell.z))) };
      });
      ok('E25', '走路撞到貝殼：把貝殼推開（貝殼還貼在沙面上）', res.pushed > 0 && res.shellMoved > 1 && res.shellOnSand < 1, '推了 ' + res.pushed + ' 次、貝殼移了 ' + res.shellMoved.toFixed(1) + ' 格');
      ok('E25', '小石頭推不動、螃蟹不會穿過去（身體 2.6＋石頭 1.6 格）', res.pebMoved === 0 && res.minPeb > 3.9, '最近 ' + res.minPeb.toFixed(2) + ' 格');
    }

    ok('E9', '整輪沒有丟例外、沒有 console error', errors.length === 0, errors.slice(0, 3).join(' | '));
  } finally {
    await browser.close();   // 不關會留下 chrome-headless-shell
  }
}

main().then(() => {
  console.log('\n' + (fail ? '有失敗' : '全部通過') + '：' + pass + ' 過、' + fail + ' 失敗' +
              (skipped.length ? '（--tier commit，跳過 ' + skipped.join('、') + '）' : '（完整）'));
  process.exit(fail ? 1 : 0);
}, e => {
  console.error('測試自己壞掉：' + (e && e.stack || e));
  process.exit(2);
});
