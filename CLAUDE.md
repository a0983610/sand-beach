# CLAUDE.md — 在 sand-beach 動手前先讀這份

給接手的 Claude（與人）看的**開發規矩**。sand-beach 是給小朋友在電腦裡玩沙的 three.js 遊戲（倒水、塑形、堆沙堡、挖隧道，D005、D011、D014），
純 HTML／JS、雙擊 `index.html` 就能玩（D003），單人維護。**第一版能玩了**（v0.1.0），現在有哪些功能看 `README.md`。

## 文件的分工

| | 裝什麼 | 什麼時候改 |
|---|---|---|
| `README.md` | 怎麼玩、操作、檔案在哪、怎麼跑測試 | 玩法／操作／檔案／指令變了 |
| `CLAUDE.md`（這份） | 開發規矩與流程 | 規矩變了 |
| `開發筆記.md` ＋ `開發筆記/` | 每個決定的來龍去脈，依主題分檔，每條有編號（`D001`…）；還沒決定的事也列在入口 | 每做完一個決定 |
| `e2e測試.md` | 測試分層、案例、跑法 | 加功能就加案例 |

為什麼這樣分：見 開發筆記 D002。

## 動手前

1. **先查開發筆記。** 程式註解寫 `見 開發筆記 D016`，就在 `開發筆記/` grep `## D016`；
   沒有編號就拿關鍵字 grep `開發筆記/`。查法見 `開發筆記.md`〈怎麼找〉。**先讀了再改**，很多怪寫法都有理由（例：網格取樣前先取 2×2×2 平均，不然緩坡會有條紋，D016）。
2. **看狀態。** 「已定案」是使用者確認過的，要改先問；「提案」是 Claude 定的，可以改，改了在收尾報告講。
3. **先量再答，不要臆測。** 手感、效能、「為什麼看不到水」這類，寫探針量出數字再講（模擬的事用 node 直接跑 `src/sim.js` 最快）；沒證據就說查不到。
4. **技術做法 Claude 自己定，使用者只看結果**（D013）：沙、水怎麼算、怎麼畫、怎麼操作不用一題一題問，定了開一條「提案」的決定。
   玩法、畫風、工具這類使用者講過的照原話做；描述模糊、可以多種解讀的才一次問完。
5. **做到能玩再給看**：造型、手感類也是做好、自己截圖看過（headless 截圖、用 Read 看圖），再交給使用者看結果。

## 做的時候

- **精準打擊**：只改目標範圍，不順手重構。
- **要裝新套件先問**：目前什麼都沒裝；three 是 `lib/three.min.js`（`node tools/build-three.cjs` 從 `three.js-master/` 轉出來的，D003），不要手改。
- **不要改成 ES module**：`file://` 會擋，雙擊就不能玩了（D003）。`src/*.js` 都是 classic script，掛在 `window` 上；`sim.js`、`mesher.js` 另外支援 node 的 `require`。
- **`sim.js`、`mesher.js` 不碰 three、不碰畫面**（D007）：規則才能用 node 測。工具的樣子、動畫放 `tools.js`，改格子的事放 `sim.js`。
- 改格子的函式要叫 `markCell`／`touchBox`：標重建網格、叫醒區塊，不然畫面不會變、沙也不會動（D016）。
- 程式裡有理由的特殊寫法，註解寫 `見 開發筆記 D0xx` 回指。
- three r185 的坑見 D019〈試錯〉（`Color` 已經是線性色、`convertSRGBToLinear` 沒了、`PCFSoftShadowMap` 棄用、`onBeforeCompile` 的快取鍵）。

## 做完

1. **跑測試**：`node tests/sim.test.cjs`（約 3 秒）→ 過了再 `node tests/e2e.cjs --tier commit`（約 45 秒）。
   動到耙子、篩子、存檔就改跑完整檔 `node tests/e2e.cjs`（約 1 分 45 秒，D023）。跑法與規矩見 `e2e測試.md`。
2. **寫開發筆記**：做了決定就開一條新的 `D0xx`，索引加一行。格式、編號、不讓檔案長大的規矩見 `開發筆記.md`〈怎麼寫〉。
3. 動到玩法／操作／檔案，改 `README.md`。
4. **收尾報告**：做了什麼、實證數字、測了哪些，還有**什麼沒做、沒測**（例：真的顯示卡上的 fps 還沒看過，D019）。

## commit

- 用 git，repo 根目錄就是 `sand-beach`，分支 `master`（D010）。`three.js-master/` 不進 git；`lib/three.min.js` 要進（clone 下來直接能玩、能跑測試）。
- **改好、測試過了就自己 commit，不必每次問；不要 push**（D012）。現在沒有遠端，要不要推是使用者的決定。
- **每次 commit 都要跳版本號**（D012）：版本號只放在 `src/main.js` 的 `VERSION` 一處，畫面角落顯示（E1 會比對）。
  - 加功能 → 第二碼（0.1.0 → 0.2.0）
  - 只修錯、改文件、小調整 → 第三碼（0.1.0 → 0.1.1）
- 訊息用繁體中文：標題一句話講做了什麼＋`（vX.Y.Z）`；內文寫「使用者要求 → 查到什麼 → 怎麼改 → 測了什麼」；最後一行照 Claude Code 給的 `Co-Authored-By`。
  多行訊息先寫進 scratchpad 的暫存檔再 `git commit -F <檔>`，commit 完刪掉暫存檔（PowerShell 的 here-string 接 `-F -` 會失敗）。

## 語言

文件、註解、commit 訊息、畫面上的字一律**繁體中文**。程式識別字用英文短名。

## 環境

- Windows／PowerShell。路徑有中文，Bash 呼叫時一律加雙引號；優先用 PowerShell 工具。
- PowerShell 跑 node 看到中文亂碼，先 `[Console]::OutputEncoding = [Text.Encoding]::UTF8`。
- 暫存檔（探針、截圖腳本、截圖）放 scratchpad，不要丟進專案資料夾。
- `three.js-master/`（575 MB）只有換 three 版本、查範例時才用（D004）。
