# clip-upload（Sunbird 插件 1.0.1）

把本機 MP4 以 Discord **Clip** 的形式上傳到目前頻道：訊息框旁的
composer button → 選 MP4 → 確認對話框（檔名、大小、編碼、標題、參與者）
→ 上傳 → 訊息以 Clip 呈現（標題、參與者名單、Remix 按鈕那套介面），
而不是普通影片附件。

來源：gist「Send Video File As Clip」
<https://gist.github.com/BachLe2000/2487b1df2ac45ae94ad3e06191188655>
（Electron 版 Discord 的 DevTools 片段）。本插件是它的 Sunbird 版。

## 機制（已查證的部分）

gist 分兩步：先用客戶端內部媒體引擎 `updateClipMetadata(path, "{}")`
給影片檔加 metadata，沒這步伺服器回 `50174 Not a valid clip`；再走
上傳槽 → PUT → 訊息 POST，附件帶 `is_clip` 等欄位。

查證結果：

- **Phoenix 沒有 webpack，Sunbird 插件摸不到 `updateClipMetadata`。**
  但那個呼叫實際寫進檔案的東西很簡單：檔尾附加 ASCII `uuid` ＋
  硬編碼的 16-byte UUID `a1c85299-3346-4db8-88f0-83f57a75a5ef` ＋
  metadata JSON（gist 傳 `"{}"`）。Discord 伺服器驗的就是這個標記。
  佐證：Equicord 的 ClipUpload 插件解析真 Clip 檔時找的正是這串
  marker，後面接 JSON（`applicationId` / `applicationName` / `users` /
  `version` 等欄位）；Discord Userdoccers 的訊息文件也寫了同樣的
  附加方式。真 Clip 檔就是 MP4 本體後面掛這串 footer。
- 所以本插件**不修改你的原始檔案**：native DLL 在上傳 PUT 時把
  22 bytes footer（`uuid` + UUID + `{}`，與 `updateClipMetadata`
  寫入的相同）接在串流尾巴一起送出。實機訊息 POST 曾回 HTTP 500
  （footer 帶 `{}` 與 marker-only 都一樣），0.1.3 起 payload 全面
  對齊 Equicord ClipUpload 的已驗證形狀再驗證（見版本紀錄）。
  選到的檔案若已內含 marker（真 Clip），就原樣上傳，並自動把檔案內
  的參與者 / Application ID / 應用名稱帶進設定缺口（設定欄位優先）。
- **上傳欄位走 `discord-write` 原始請求**：`phoenix.discord.post`
  直接送 gist 的 payload（上傳槽與訊息 POST 都帶 `is_clip`、
  `is_spoiler`、`is_remix`、`is_thumbnail`、`clip_created_at`、
  `clip_participant_ids`、`title`、`application_id`），不需要特殊
  附件 API。`ui.add-attach-action` 在 v0.9.0 只有 WASM 版
  （`wit/ui.wit`），JS 沒有，所以入口用 composer button；
  絕對不用 slash command（本使用者客戶端一打就閃退）。
- **選檔走 native DLL**：桌面 JS 讀不到本機檔案（`files` 權限只能
  存檔），跟 attachment-replace 同一條路。DLL 同時唯讀檢查檔案：
  ftyp brand、track 編碼（avc1/hvc1/mp4a…）、時長、解析度、是否已含
  clip marker。DLL 不接觸帳號 token，只 PUT 到 JS 給它的預簽名網址。

尚未驗證（要靠實機測試）：Discord 伺服器是否接受「串流附加 footer」
的檔案為有效 Clip（理論上與改檔後上傳的位元組完全相同）、Phoenix
客戶端是否正確呈現這樣送出的 Clip、HEVC 等非 H.264 編碼是否如 gist
所說會被判 invalid（確認對話框會先警告）。

## 組成

- `clip-upload.js` — Sunbird JS 插件。權限
  `discord-write messages native`。負責所有帶 session 的 Discord
  請求、設定、確認對話框、錯誤呈現（長錯誤走本機訊息，不塞 toast）。
- `native/` — Rust native DLL（Windows x86_64），兩個匯出：
  `pick_clip_file`（選檔＋唯讀檢查）、`upload_clip`（串流 PUT，
  必要時附加 footer）。`dist/clip-upload-native.dll` 是編好的
  DLL（3,597,312 bytes，SHA-256
  `e5755d10f3376f04aea46aa7b54370c42bdfcfd7a2abf28b9d4e934778501d07`）。
- `tests/test-clip-upload.js` — Node mock 測試（payload 形狀、完整
  流程、取消路徑、50174 呈現），`node tests/test-clip-upload.js`。
  mock 只證明 payload 符合預期，不證明 Discord 接受。
- `native/tests/inspect_real.rs` — 對真 MP4 跑檢查的 ignored 測試。

設定（插件設定頁）：Clip 標題（留空用檔名）、訊息文字、參與者 ID
（空白/逗號分隔，最多 100）、Application ID、劇透、Remix。

## DLL 託管

DLL 託管在 GitHub `nbtiantian123/clip-upload` 的 Release v0.1.3，
`clip-upload.js` 開頭的 `DLL_URL` / `DLL_SHA256` 已填入對應網址與
hash；Sunbird 第一次使用時下載、驗證並快取，你只需要安裝 JS。
之後重編 DLL 時順序是先上傳新 DLL、再交付新 JS，順序反了 hash
驗證會失敗。自編 DLL 的 hash 不同，需自己的網址＋hash。

## 安裝

1. Sunbird 設定 → 插件 → 從檔案安裝 `clip-upload.js`。
2. 啟用時接受 `native` 警告對話框（native 程式碼在 Discord 程序內
   執行，有檔案存取能力；原始碼在 `native/`，可自行檢視/重編）。
3. 第一次使用會下載並快取 DLL。
4. 僅桌面 Windows；手機/Android 不支援（DLL 是 Windows x86_64）。
   最低 Sunbird 版本無特殊要求（composer button 與 discord-write
   都是既有 API）；在 v0.9.0 的 API 定義上核對過。

## 測試步驟（首次務必用私人頻道或 DM）

1. 準備一支小的 H.264（avc1）MP4（例如幾秒鐘的錄影）。
2. 切到私人測試頻道，按訊息框旁的 Clip 按鈕 → 選檔。
3. 確認對話框應顯示檔名、大小、編碼 avc1、「上傳時附加」。
   按「上傳」。
4. 預期：頻道出現 Clip 呈現的訊息（標題＋Clip 介面），插件另外
   留一則本機訊息顯示 attachment flags（1 = IS_CLIP）、title、
   clip_created_at、參與者數——這是驗證成功的證據。
5. 再測：真 Clip 檔（已含 metadata，應顯示「原樣上傳」並帶入參與者）、
   HEVC 檔（預期可能 50174，錯誤會以本機訊息顯示全文）。
6. 失敗時看 Sunbird console 的 `clip-upload:` log，最後一行指出卡在
   哪一層（選檔／上傳槽／PUT／訊息 POST）。停用或移除插件即可完全
   停用；已送出的 Clip 不會被收回（要刪請用 Discord 自己的刪除）。

注意：選檔與上傳是同步 native 呼叫，上傳大檔案期間插件執行緒會被
佔住。Clip 的預設大小上限是 100 MiB，超過確認對話框會警告。

## 限制 / 未實作（探針版範圍）

- 只接受 `.mp4`（檔頭需有 ftyp）；不做轉檔，HEVC 等格式請先用
  ffmpeg 重編：`ffmpeg -i in.mp4 -movflags +faststart -pix_fmt yuv420p
  -c:v libx264 -profile:v high -level 4.0 -c:a aac -b:a 128k out.mp4`
- `is_thumbnail` 固定 false（gist 警告設 true 會讓 Clip 看不見）；
  `clip_created_at` 用上傳當下時間，不可自訂；檔名用原檔名，不可改。
- 一次上傳一支；不支援手機；參與者只能填 ID（無挑人 UI）。

## 建置 DLL

- Muse VM 交叉編譯：`cd native && cargo build --release --target
  x86_64-pc-windows-gnu`（`.cargo/config.toml` 指到 chat-export 旁的
  mingw 工具鏈）。產物複製到 `dist/clip-upload-native.dll`。
- 測試：`cd native && cargo test`。

## 版本紀錄

- 1.0.1：手動頻道 ID 有填時成為清單預設。DLL 不變。
  Manual channel ID, when set, becomes the picker default.
  DLL unchanged.
- 1.0.0：正式版。一般 MP4 以 Clip 上傳已實機驗證，移除診斷
  模式。DLL 不變，只需更新 JS。
  Release: general MP4 clip upload verified on-client,
  diagnostic mode removed. DLL unchanged; JS only.
- 0.1.19：footer 改為正確的 MP4 uuid box 格式（真 Clip 檔實測
  結構），DLL 0.1.6。第一次使用自動下載新 DLL。
  Footer now a proper MP4 uuid box (from a real clip file),
  DLL 0.1.6, auto-downloaded on first use.
- 0.1.16：診斷第四輪——真 footer 的 version 6 / length / 縮圖
  逐一驗證。DLL 不變，只需更新 JS。
  Diagnostic round 4: real footer's version 6 / length /
  thumbnail, tested one by one. DLL unchanged; JS only.
- 0.1.15：確認對話框顯示內含 footer 原文（格式對照用）。新 DLL
  （Release v0.1.6）第一次使用自動下載。
  Confirm dialog shows the embedded footer verbatim. New DLL
  (Release v0.1.6) auto-downloads on first use.
- 0.1.14：頻道記錄訊號補強（已讀回報、頻道相關請求），切換
  頻道即記錄，不必來回切換。DLL 不變，只需更新 JS。
  Stronger channel signals (read acks, channel-scoped requests)
  so switching channels records immediately. DLL unchanged.
- 0.1.13：頻道清單預設目前所在頻道（藍色按鈕），最近清單擴到
  12 個。DLL 不變，只需更新 JS。
  Picker defaults to the current channel (blue button); recent
  list widened to 12. DLL unchanged; update the JS only.
- 0.1.12：診斷第三輪——全套欄位（標題+Application ID+參與者）
  組合測試（真 Clip 帶全套欄位上傳成功）。DLL 不變，只需更新 JS。
  Diagnostic round 3: full field set combination (a real clip
  carrying all fields uploaded fine). DLL unchanged; JS only.
- 0.1.11：頻道清單顯示伺服器/頻道名稱（新增 discord-read 權限，
  安裝時需接受）；診斷第二輪改測 Application ID 與完整 footer
  metadata。新 DLL（Release v0.1.4）第一次使用自動下載。
  Picker shows guild/channel names (new discord-read permission to
  accept on install); diagnostic round 2 tests application ID and
  full footer metadata. New DLL (Release v0.1.4) auto-downloads.
- 0.1.10：頻道清單來源補強——打字/送訊也記錄頻道、設定可填
  手動目標頻道 ID 保底。DLL 不變，只需更新 JS。
  More channel sources for the picker: typing/sending notes the
  channel, and a manual target-channel ID setting as a fallback.
  DLL unchanged; update the JS only.
- 0.1.9：目標頻道一律清單選擇（偵測到的排第一、最近頻道在後），
  絕不默默用記住的頻道上傳。DLL 不變，只需更新 JS。
  Always pick the target channel from a list (detected first, then
  recent); never silently upload to a remembered channel. DLL
  unchanged; update the JS only.
- 0.1.8：頻道偵測加強——最近開啟的頻道持久保存（重載/重啟
  不遺失）、偵測不到時跳出最近頻道清單讓使用者選、確認對話框
  顯示目標頻道與來源。DLL 不變，只需更新 JS。
  Sturdier channel detection: recent channels persist across
  reloads, a picker appears when detection fails, and the confirm
  dialog shows the target channel and its source. DLL unchanged.
- 0.1.7：診斷模式改為確認對話框的選項按鈕（移除設定開關，
  不用再 Reload 才生效）。DLL 不變，只需更新 JS。
  Diagnostic mode is now a choice in the confirm dialog instead of a
  settings switch. DLL unchanged; update the JS only.
- 0.1.6：診斷模式擴充為四步（對照組、無 footer 預期 50174、
  關劇透 Clip、加自己為參與者；自己的 ID 從對照組訊息作者取得）。
  DLL 不變，只需更新 JS。
  Diagnostic mode now runs four steps: control, no-footer clip
  (expect 50174), spoiler-off clip, clip with yourself as
  participant (self ID from the control message author). DLL
  unchanged; update the JS only.
- 0.1.5：新增上傳檔名設定與診斷模式（一般附件對照組、短檔名/
  短標題 Clip、加自己為參與者，依序試、成功就停，結果彙整成一則
  本機訊息）。DLL 不變，只需更新 JS。
  Add an upload-filename setting and a diagnostic mode that tries a
  plain-attachment control, a short-name/short-title clip, then a clip
  with yourself as participant, stopping at the first success. DLL
  unchanged; update the JS only.
- 0.1.4：Application ID 設定欄位移到設定頁上方並補上取得方式說明
  （本來就在設定裡，只是排在參與者下面）。DLL 不變，只需更新 JS。
  Move the Application ID setting up the settings page with a note on
  where to copy it from. DLL unchanged; update the JS only.
- 0.1.3：訊息 POST 仍回 HTTP 500，payload 全面對齊 Equicord
  ClipUpload：上傳槽 id 改 "0" 並帶 original_content_type、
  Application ID 留空時省略欄位（不再送 null）、訊息帶
  nonce/channel_id/sticker_ids/type、PUT 的 Content-Type 改
  video/mp4、footer 回到 marker + `{}`。DLL 已更新，安裝新 JS
  即可，第一次使用會自動下載新 DLL。
  Align the whole payload with Equicord ClipUpload after repeated
  HTTP 500s: slot id "0" with original_content_type, omit empty
  application_id instead of null, client-shaped message body,
  video/mp4 PUT content type, marker + "{}" footer. Install the new
  JS; the updated DLL downloads on first use.
- 0.1.2：上傳附加的 footer 改為只有 20 bytes marker（實機仍
  HTTP 500，已由 0.1.3 取代）。
  Marker-only footer; still HTTP 500 on-client, superseded by 0.1.3.
- 0.1.1：修正桌面版按鈕讀不到目前頻道——插件會記住最後開啟的頻道
  當備援，確認對話框也顯示目標頻道 ID。DLL 不變，只需更新 JS。
  Fix the composer button not seeing the current channel on desktop by
  remembering the last opened channel; the confirm dialog shows the
  target channel ID. DLL unchanged, JS-only update.
- 0.1.0：首版探針。composer button 選 MP4、確認後以 Clip 上傳，
  metadata footer 上傳時附加、原始檔不動；真 Clip 檔原樣上傳並帶入
  內含資訊。DLL 託管於 GitHub Release，只需安裝 JS。
  First probe: upload a local MP4 as a Clip from a composer button,
  appending the clip metadata footer in flight without touching the
  original file; real clip files upload as-is with their embedded info
  carried over. DLL hosted on a GitHub Release; install the JS only.
