# e2e 測試 · sand-beach

> 狀態：**e2e 層**只有 E1（環境檢查，`tests/e2e.cjs`）；遊戲本體還沒做。**模擬層**還沒做（D007 是提案）。加功能就在這份加案例。
> 為什麼這樣設計：見 開發筆記 D007、D008。

## 分兩層

| 層 | 測什麼 | 怎麼測 | 開瀏覽器 |
|---|---|---|---|
| 模擬（還沒做） | 沙、水的計算：給一張網格，跑幾步，看沙量、水量守不守恆、坡度有沒有塌到安息角以內…… | 純 node 直接呼叫函式 | 不開 |
| e2e | 開真的頁面，點畫面、讀頁面裡的狀態 | Playwright 開 headless Chromium，用 `file://` 開頁面 | 開（headless，不出視窗） |

**能在模擬層驗的規則就在模擬層驗**，不要繞到 e2e——直接呼叫函式又快又不會飄。
e2e 只驗「畫面、操作 ↔ 模擬」接不接得起來，還有 `file://` 雙擊開得起來。

## 跑法

```
node tests/e2e.cjs          e2e 整輪，約 2 秒
```

全部通過 exit 0，有失敗 exit 1，測試自己壞掉 exit 2。
從 PowerShell 跑看到中文亂碼，先 `[Console]::OutputEncoding = [Text.Encoding]::UTF8` 再跑。
整輪變慢（超過一分鐘）再來分級，在那之前不分。

Playwright 不另外裝：沿用 block-builders `tools/e2e-3d.cjs` 裡 `loadPlaywright()` 的找法
（全域 `@playwright/mcp`、`@playwright/cli` 附的 playwright），見 D008。

## 規矩

1. 每條都要能回答：**功能壞掉時，這條會不會照樣綠？** 會的話就沒有鑑別力，要重寫。
2. 期望值從程式的常數、檔案算出來，**不寫死**（例：E1 的版本號從 `lib/three.min.js` 檔頭讀）。
3. headless 用 SwiftShader 軟體算圖，**fps 沒有參考價值**；要量效能就量 CPU 端每一步花多久（D008）。
4. 會飄的（要跑一段模擬才看得出來的）先想辦法押住亂數、固定 dt，讓它變成每次結果都一樣的規則；真的只能看統計的，另外標出來、不判成敗（積木小人吃過「統計型條目判成敗，一輪總有幾條紅」的虧，見 block-builders/CLAUDE.md〈兩種條目〉）。
5. 測試產生的暫存檔放系統暫存區，跑完刪掉，不留在專案裡；開的瀏覽器在 `finally` 關掉。

## 檔案

| 檔 | 內容 |
|---|---|
| `tests/e2e.cjs` | e2e 整輪 |
| `tests/fixtures/env.html` | E1 用：只載 `lib/three.min.js`。`index.html` 做出來之後 E1 改開它，這頁拿掉 |

## 案例

### e2e 層

| # | 做什麼 | 預期 | 守 |
|---|---|---|---|
| E1 | `file://` 開 `tests/fixtures/env.html`；建 WebGLRenderer；shader 寫 `[1.375, -2.5, 1000.25, 0.125]` 進 4×4 FloatType render target 再讀回 | `THREE.REVISION` 跟 `lib/three.min.js` 檔頭一樣；是 WebGL2；讀回的值一模一樣；頁面沒丟例外 | D003、D009 |
