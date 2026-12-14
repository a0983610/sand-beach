/* ============================================================
   sand-beach 的 e2e：Playwright 開 headless Chromium，用 file:// 開 index.html（跟雙擊一樣），用真的滑鼠點。
   跑法：node tests/e2e.cjs
   全部通過 exit 0、有失敗 exit 1、測試自己壞掉 exit 2。
   分層、案例、規矩見 e2e測試.md；為什麼這樣做見 開發筆記 D008。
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

async function main() {
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: 'zh-TW' });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

    /* 共用：網格座標 (gx, gz) 那一點的沙面在螢幕哪裡；真的滑鼠移過去 */
    const screenAt = (gx, gz) => page.evaluate(([gx, gz]) => {
      const w = __sand.world, h = __sand.sim.raycast(w, gx, 60, gz, 0, -1, 0, 200, true);
      return __sand.screenOf(gx, h ? h.y : 20, gz);
    }, [gx, gz]);
    const waitIdle = () => page.waitForFunction(() => !__sand.tools.state.anim, null, { timeout: 20000 });
    async function clickAt(gx, gz) {
      const p = await screenAt(gx, gz);
      await page.mouse.move(p.x, p.y); await page.waitForTimeout(120);
      await page.mouse.down(); await page.waitForTimeout(60); await page.mouse.up();
      await page.waitForTimeout(150); await waitIdle(); await page.waitForTimeout(100);
    }
    const totals = () => page.evaluate(() => __sand.sim.totals(__sand.world));
    const colH = (gx, gz) => page.evaluate(([gx, gz]) => {
      const w = __sand.world; let s = 0;
      for (let y = 0; y < w.NY; y++) s += w.D[(y * w.NZ + gz) * w.NX + gx];
      return s / 255 - 0.5;
    }, [gx, gz]);

    /* ---------- E1 環境（D003、D009）----------
       雙擊開的條件（file://）載得起來；WebGL2；浮點 render target 寫進去讀回來一樣（之後要用 GPU 算水時用得到）。
       浮點那條真的畫一次再讀回來：寫進去的值 8 位元貼圖存不下，只看 getExtension 的話功能壞了也可能照樣綠。 */
    console.log('E1 環境');
    const libHead = fs.readFileSync(path.join(ROOT, 'lib', 'three.min.js'), 'utf8').slice(0, 200);
    const wantRev = (libHead.match(/three\.js 0\.(\d+)\./) || [])[1];   // 期望值從檔頭讀，不寫死
    const srcMain = fs.readFileSync(path.join(ROOT, 'src', 'main.js'), 'utf8');
    const wantVer = (srcMain.match(/const VERSION = '([^']+)'/) || [])[1];
    const WRITE = [1.375, -2.5, 1000.25, 0.125];
    await page.goto(fileUrl('index.html'));
    await page.waitForFunction(() => window.__sand && window.__sand.ready, null, { timeout: 60000 });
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
    ok('E1', '工具列 4 把、模具 ' + env.molds + ' 種', env.tools === 4 && env.molds === 4);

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
      const w = __sand.world;
      for (let gz = w.NZ + 12; gz < w.NZ + 80; gz += 4) {
        if (__sand.sim.baseH(w, 64, gz) < w.seaY - 1) { const p = __sand.screenOf(64, w.seaY, gz); if (p.y > 30 && p.y < 760) return p; }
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
    const firm = () => page.evaluate(() => { const w = __sand.world; let s = 0; for (let y = 0; y < w.NY; y++) for (let z = 34; z < 47; z++) for (let x = 34; x < 47; x++) s += w.F[(y * w.NZ + z) * w.NX + x]; return s; });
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
      const w = __sand.sim.createWorld(); __sand.sim.initBeach(w); return __sand.sim.totals(w).sand;
    });
    await page.click('#btnReset');
    const asked = await page.evaluate(() => !document.getElementById('confirm').hidden);
    await page.click('#cfYes');
    await page.waitForTimeout(200);
    const t8 = await totals();
    ok('E8', '按「整平沙灘」先問一次，按「整平」回到原本的沙灘', asked && t8.sand === init && t8.water === 0, '沙 ' + t8.sand + '（原本 ' + init + '）、水 ' + t8.water);

    ok('E9', '整輪沒有丟例外、沒有 console error', errors.length === 0, errors.slice(0, 3).join(' | '));
  } finally {
    await browser.close();   // 不關會留下 chrome-headless-shell
  }
}

main().then(() => {
  console.log('\n' + (fail ? '有失敗' : '全部通過') + '：' + pass + ' 過、' + fail + ' 失敗');
  process.exit(fail ? 1 : 0);
}, e => {
  console.error('測試自己壞掉：' + (e && e.stack || e));
  process.exit(2);
});
