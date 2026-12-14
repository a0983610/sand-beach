/* ============================================================
   把「雙擊就能玩」需要的檔案匯出成一個資料夾，整個資料夾拿去別台電腦就能玩（見 開發筆記 D024）。
   跑法：雙擊 tools/export-game.cmd，或
         node tools/export-game.cjs               → dist/沙灘玩沙-v版本號/
         node tools/export-game.cjs --out 資料夾   → 匯到指定的資料夾（e2e 用系統暫存區）
   沿用 block-builders/tools/export-game.py 的做法：

   要匯哪些檔不寫死：index.html ＋ 它用 <script src> 載的每一支。之後多加一支 .js，這支不用跟著改。
   資料夾名字的遊戲名讀 index.html 的 <title>、版本號讀 src/main.js 的 VERSION。
   目標資料夾已經有東西：是上一次匯出的（裡面的 index.html 標題一樣）就整個清掉重來，免得留下舊檔；
   不是的話一個檔都不動、直接結束。也不准匯進原始碼裡（專案裡只准 dist/ 底下）。
   匯出成功 exit 0，沒匯出 exit 1。
   ============================================================ */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = f => fs.readFileSync(f, 'utf8');
const scriptsIn = html => [...read(html).matchAll(/<script\s+src="([^"]+)"/g)].map(m => m[1]);
const titleOf = html => (read(html).match(/<title>([^<]+)<\/title>/) || [])[1];
const human = n => n < 1024 * 1024 ? (n / 1024).toFixed(0) + ' KB' : (n / 1024 / 1024).toFixed(2) + ' MB';

function main() {
  const index = path.join(ROOT, 'index.html');
  const name = titleOf(index);
  const ver = (read(path.join(ROOT, 'src', 'main.js')).match(/const VERSION = '([^']+)'/) || [])[1];
  const files = ['index.html', ...scriptsIn(index)];

  // 缺東西先擋下來：寧可不匯，也不要匯出一包開起來是白畫面的
  const missing = files.filter(f => !fs.existsSync(path.join(ROOT, f)));
  if (!name || !ver || missing.length) {
    if (!name) console.log('  ✗ index.html 裡找不到 <title>');
    if (!ver) console.log('  ✗ src/main.js 裡找不到 VERSION');
    for (const f of missing) console.log('  ✗ index.html 要載的檔不存在：' + f);
    console.log('沒有匯出任何東西。');
    return 1;
  }

  const k = process.argv.indexOf('--out');
  if (k > 0 && !process.argv[k + 1]) { console.log('  ✗ --out 後面要接資料夾'); return 1; }
  const out = path.resolve(k > 0 ? process.argv[k + 1] : path.join(ROOT, 'dist', name + '-v' + ver));
  const rel = path.relative(ROOT, out);
  const inProject = !rel.startsWith('..') && !path.isAbsolute(rel);
  if (inProject && !(rel.split(path.sep)[0] === 'dist' && rel !== 'dist')) {
    console.log('  ✗ 不能匯到 ' + out + '（在專案裡只能匯到 dist\\ 底下）');
    return 1;
  }

  let cleaned = false;
  if (fs.existsSync(out) && fs.readdirSync(out).length) {
    const old = path.join(out, 'index.html');
    if (!fs.existsSync(old) || titleOf(old) !== name) {
      console.log('  ✗ ' + out + ' 裡面已經有別的東西（不是上一次匯出的' + name + '），沒有動它。');
      return 1;
    }
    fs.rmSync(out, { recursive: true, force: true });
    cleaned = true;
  }
  let total = 0;
  for (const f of files) {
    const dst = path.join(out, f);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(path.join(ROOT, f), dst);
    total += fs.statSync(dst).size;
  }

  // 自我檢查：匯出去的 index.html 要載的每一支，在新資料夾裡都找得到
  const bad = scriptsIn(path.join(out, 'index.html')).filter(s => !fs.existsSync(path.join(out, s)));
  console.log(name + ' v' + ver + '：' + files.length + ' 支檔、' + human(total));
  for (const f of files) console.log('  ' + f);
  console.log('  → ' + out + (cleaned ? '（上一次匯出的已經清掉重來）' : ''));
  if (bad.length) { for (const s of bad) console.log('  ✗ 匯出之後還是缺：' + s); return 1; }
  console.log('整個資料夾拿去就能玩：雙擊裡面的 index.html（用 Chrome 或 Edge 開）。');
  return 0;
}

process.exitCode = main();
