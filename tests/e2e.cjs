/* ============================================================
   sand-beach 的 e2e：Playwright 開 headless Chromium，載 file:// 的頁面驗。
   跑法：node tests/e2e.cjs
   全部通過 exit 0、有失敗 exit 1、測試自己壞掉 exit 2。
   分層、案例、規矩見 e2e測試.md；為什麼這樣做見 開發筆記 D008。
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

    /* ---------- E1 環境（D009）----------
       file:// 載得到 lib/three.min.js、是 WebGL2、浮點貼圖能當 render target。
       浮點那條是真的畫一次再讀回來：寫進去的值 8 位元貼圖存不下（超過 1、負數、小數），
       讀回來一模一樣才算——只看 getExtension 有沒有，功能壞了也可能照樣綠。 */
    console.log('E1 環境');
    const libHead = fs.readFileSync(path.join(ROOT, 'lib', 'three.min.js'), 'utf8').slice(0, 200);
    const wantRev = (libHead.match(/three\.js 0\.(\d+)\./) || [])[1];   // 期望值從檔頭讀，不寫死
    const WRITE = [1.375, -2.5, 1000.25, 0.125];

    await page.goto(fileUrl('tests/fixtures/env.html'));
    const env = await page.evaluate(write => {
      const r = { rev: typeof THREE === 'object' ? THREE.REVISION : null };
      if (!r.rev) return r;
      const renderer = new THREE.WebGLRenderer();
      const gl = renderer.getContext();
      r.webgl2 = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      r.gpu = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
      r.floatExt = !!gl.getExtension('EXT_color_buffer_float');
      r.maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);

      const rt = new THREE.WebGLRenderTarget(4, 4, { type: THREE.FloatType, format: THREE.RGBAFormat });
      const scene = new THREE.Scene();
      const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
      const v = write.map(x => x.toFixed(4)).join(',');
      scene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
        vertexShader: 'void main(){ gl_Position = vec4(position.xy, 0.0, 1.0); }',
        fragmentShader: 'void main(){ gl_FragColor = vec4(' + v + '); }',
      })));
      renderer.setRenderTarget(rt);
      renderer.render(scene, cam);
      renderer.setRenderTarget(null);
      const px = new Float32Array(4 * 4 * 4);
      renderer.readRenderTargetPixels(rt, 0, 0, 4, 4, px);
      r.floatPx = Array.from(px.slice(0, 4));
      rt.dispose();
      renderer.dispose();
      return r;
    }, WRITE);

    ok('E1', 'file:// 載得到 lib/three.min.js', env.rev === wantRev,
       'REVISION ' + env.rev + '，檔頭 0.' + wantRev);
    ok('E1', '是 WebGL2', env.webgl2 === true, env.gpu);
    ok('E1', '浮點 render target 寫進去讀回來一樣', JSON.stringify(env.floatPx) === JSON.stringify(WRITE),
       '寫 ' + JSON.stringify(WRITE) + ' 讀回 ' + JSON.stringify(env.floatPx) +
       '（EXT_color_buffer_float ' + env.floatExt + '，MAX_TEXTURE_SIZE ' + env.maxTex + '）');
    ok('E1', '頁面沒有丟例外', errors.length === 0, errors.join(' | '));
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
