# 全站改版交接（Claude → Codex，2026-12-21）

接手者先讀本檔，再讀 `AGENTS.md` 開頭的 repo 導覽與 `docs/DESIGN_HANDBOOK.md`。

## 在哪裡工作

- 工作資料夾：`.local/redesign-batch-1`（git worktree），分支 `redesign-batch-1`，基底 `origin/main` b9c0b1e。
- **改版內容已做本機提交，但沒有推送、沒有部署**（推送到 main 會觸發自動部署，需使用者同意）。不要在根目錄 checkout 開發，不要清掉 `.local`，不要 `reset` 掉本機提交。
- `node_modules` 已用 `pnpm install --offline --frozen-lockfile` 安裝。

## 已完成（本機）

1. 共用顏色（藍調時刻）與主要按鈕樣式。
2. 首頁＋找不到頁面：`apps/web/target-ui/home-page.tsx`、`home-page.css`、`home-scene.ts`。
3. 客戶挑片頁照定案原型重排：封面併頁首、四個篩選、右下角選取圈、照片標記、浮動送出列；次要功能收進「下載」與「更多功能」。
4. 客戶頁不分頁（使用者 2026-12-21 要求）：伺服器仍一次 24 張，前端自動接著載完；評星收藏分批讀；批次留言／標籤每次仍最多 24 張。
5. 新增唯讀 `GET /api/guest/albums/:albumId/heading`（專案名、相簿名、封面），已加入正式站訪客路由白名單。不需 migration。
6. 預覽工具 `apps/worker/tools/studio-review-server.mjs` 的素材數量修正（73→76）。

## 驗證狀態（2026-12-21）

- `pnpm test:cloudflare`：第十一輪 **374 項全部通過**（實際 workerd/D1/R2/Chromium，約 14 分鐘）。該輪暫時把單項上限由 120 秒放寬到 420 秒，跑完已還原；沒有任何一項因此超過 120 秒（最慢約 66 秒）。
- 攝影師端第一個瀏覽器流程（`same-origin React UI creates D1 workspace…`）十一輪中有三次卡滿 120 秒而失敗，原因未定，也未確認改版前是否就有。CI 上可能再遇到。
- 已改的瀏覽器測試：分頁、選單展開、文字與讀取次數。移除了一段「翻頁時舊評星回應不可覆蓋新資料」的斷言（已無翻頁操作）。
- 實體手機、超過 24 張的實際畫面截圖尚未驗。

## Codex 接手與回歸驗證（2026-12-21）

- 接手時 `redesign-batch-1` 停在 `f2452dd`，比 `origin/main` 多兩筆本機提交，工作樹乾淨。本輪修改留在同一工作樹。
- 首輪完整測試通過 356 項，第 357 項在準備與驗證 1,001 筆合成版本時超過 120 秒。把準備資料拆成四步，各步仍受 120 秒限制。版本總數、索引分批進度與第 1,001 筆可判定重複的斷言保留。
- 重跑時，攝影師流程偶發逾時再現。專項追蹤重現了封存後重新整理找不到專案標題，完整測試也記到 `route.fulfill` 失敗。攝影師測試改用本機 HTTP 將請求交給同一個 Miniflare Worker，保留建立、釘選、封存、重新整理、網址與資料庫斷言。改後 `album-tabs-focused.mjs` 連續五次通過。
- 最終 `pnpm test:cloudflare` 以原本的 120 秒上限完成，378 項通過、結束碼 0。多出的四項是合成資料的準備步驟。兩個曾失敗的案例都通過。OAuth 只用本機測試資料，未驗真實 OAuth 或遠端資源。
- 本輪只改測試與交接文件。未提交、推送、部署、套用正式 D1 migration 或讀取正式資料。未驗實體手機、未和定案原型逐頁比對，也未重做超過 24 張時的人工畫面驗收。

## 攝影師相簿頁（本機，2026-12-21）

- 專案與相簿名稱合併到相簿頁首，可從相簿名稱切換。同一排保留分享、查看客戶挑片與上傳。排序、檢視方式和下載留在照片上方。重新整理、瀏覽與下載紀錄、推薦設定、相簿設定和進階整理移到「更多相簿功能」。專案的相簿總覽仍以封面卡片開啟。
- 手機窄版採雙欄瀑布流。空白相簿提供選擇照片按鈕，開啟現有上傳視窗。原本的攝影師載入分批、分享權限、排序和上傳流程沿用。
- 本機前端建置、TypeScript、`album-tabs-focused.mjs` 通過。專項測了 375px、鍵盤切換、網址返回與重新整理、釘選與封存。1440px／390px 用有 8 張合成照片的本機相簿檢查設定、下載選單與多選，兩個寬度都沒有水平捲動。扣掉 40px 本機提示橫幅，第一張照片頂端分別在 150px／167px。
- 已和定案原型逐尺寸比對首屏。管理端仍沿用共用頂欄。原型裡的客戶已選／有留言篩選、對應照片標記、交付狀態與依提交狀態切換主要按鈕尚未接線。沒有重跑整套 Cloudflare 測試、實機手機或正式 OAuth。此輪也未套用正式遷移或發布。

## 攝影師相簿的挑片、留言與交付（本機，2026-12-21）

- 照片工具列有「全部／客戶已選／有留言／推薦」及各自張數。客戶已選包含目前各挑片輪次的選取。相片卡用數字顯示各版本合計未刪除的文字留言，包含訪客留言與攝影師回覆，不算獨立手繪註記。已有未撤回的成品時標示「已交付」。
- 空相簿以「選擇照片」為主要操作。草稿有照片時突出「上傳照片」。使用中的相簿尚無當輪提交時突出「分享相簿」，當輪有提交時改為「查看挑片」，在照片上方展開既有結果與匯出。手機保留主要動作文字。重新開放且沒有其他已提交的輪次時切回分享。
- 新增只供已登入攝影師使用的唯讀 `GET /api/v1/albums/:albumId/review-summary`。每頁最多 200 張，查詢內同時核對工作階段和相簿範圍，只回傳狀態，不回傳留言內容或訪客身分。前端分批讀取摘要。選取「客戶已選」或「有留言」時自動接著讀照片頁，直到找到符合條件的照片。沒有新增 migration。
- 以 28 張合成照片跑本機 Chromium 1440px／390px。用真實 API 建立挑片提交、兩則留言與交付，驗過第一批之外的篩選命中、三種檢視、照片標記、空相簿、重開挑片切回分享、撤回交付，以及窄版無水平溢出。匿名摘要 401，不存在相簿 404。攝影師 375px 專項、23 項測試環境範圍檢查、TypeScript 和 Worker dry-run 建置通過。
- 加上篩選後，390px 會把篩選和排序工具分成兩列，第一張照片約在 200px（扣除本機提示橫幅）。未重跑完整 Cloudflare 測試，未驗實體手機或正式環境。沒有提交、推送、部署或套用正式遷移。

可用 `$env:KINO_REVIEW_ALBUM_SUMMARY='1'` 與 `$env:KINO_REVIEW_PORT='4192'` 啟動下方的本機預覽工具，產生 28 張照片及已提交、留言與交付的臨時合成資料。

## 補正 Claude 原型落差（本機，2026-12-21）

- 以上一輪的攝影師首屏為基準，重新比對 `prototypes/album-pages.html` 與 Claude scratchpad 的 `ref/i4.png` 等對照圖。上一輪驗證了挑片功能，但還保留舊工作台頂欄，導致兩層頁首。
- 攝影師相簿頁現在共用一列專案／相簿導覽、通知和相簿動作。舊的工作台頂欄與標籤在此頁隱藏，登出移入側欄，手機選單跟相簿名稱同列。客戶提交後顯示提示列和「查看與匯出」，可直接展開既有挑片結果。客戶已選照片改用黃框與右下勾選圈，留言與交付仍在左上。
- 28 張合成相簿通過 1440px／390px 的本機 Chromium 檢查，確認單一頂欄、移動後的通知、手機選單和登出位置、跨批留言篩選與查看匯出。含提交提示時，扣掉本機預覽橫幅，首張照片頂端為 149px／198px。TypeScript、Worker dry-run 建置與既有 375px 相簿操作專項通過。
- 仍有原型差異：手機篩選和排序／檢視工具仍分列，下載在工具列，重新開放仍使用既有挑片結果中的操作。全螢幕看圖和其他管理頁未在此輪重排。未重跑完整 Cloudflare 套件，也未驗實體手機或發布。

## 下一步（依序）

1. 繼續管理端其餘頁面。攝影師是否也取消一般瀏覽的分批載入仍待決定。
2. 全螢幕看圖畫面還沒照原型重排。留言數標記目前已接上攝影師相簿的照片卡。
3. 客戶頁的「連結失效」說明頁（手冊第 9 節）。
4. 本機截圖給使用者看過，取得同意後才提交、推送、部署。

## 第二批（需要後端／資料庫，每項都要使用者另外同意）

超過上限只在送出時擋；整個專案分享（含之後新增的相簿）；依拍攝時間排序（需回填舊照片）；免密碼開啟的 QR（需專用掃描權杖，並顯示「拿到這張圖的人都能看，請只給信任的人」）；用序號／相簿名開啟、4 碼自訂密碼、錯誤次數限制（5 次冷卻 5 分鐘、第二輪 10 分鐘、累計超過 50 次封 IP 30 天；序號 6 位純數字；密碼預設 5 位、自訂至少 4 位）；單張／多張刪除照片。

## 使用者偏好

- 一律用繁體中文回覆（含進度短訊、摘要、問題），白話、不堆術語。
- 流程：先確認方向 → 做原型 → 再改正式頁面。原型 `prototypes/album-pages.html` 已定案（2026-12-20），首頁方向 C＋。
- 改版只能搬位置，不能刪功能；挑片只顯示打勾，不要動畫。
- 做完要和定案原型並排比對，落差主動講。
- 最小可行改動；回報沒做、沒驗的部分與風險。
- 不安裝／下載套件前不先斬後奏；不用客戶照片做原型或首頁；不編造見證或數字；不照抄特定產品的設計素材。

## 紅線與部署

- 推送、部署、碰正式資料、套用 D1 migration：每次都要使用者明確同意。
- 部署鏈、migration 採用紀錄、D1 免費額度、Cloudflare 帳號 B 登入方式：見 `AGENTS.md` 開頭導覽。帳號 A 與其 DNS 不動。
- 不提交 `.env`、金鑰、Cookie、下載連結、客戶影像；自動刪除維持 OFF／dry-run；R2 維持私有。
- 目前正式站版本：見 `docs/releases/production-prior-deployment.json`（寫本檔時 sourceSha 601bc36）。`docs/HANDOFF.md` 沒有記 2026-12-20 的兩個功能提交（上傳速度與提示音、照片優先瀑布流、觸控長按檔名），以 `git log` 為準。

## 本機預覽

```powershell
pnpm --filter @kino-pic/web build:target-ui
```

```powershell
$env:KINO_REVIEW_PORT=4188; node apps/worker/tools/studio-review-server.mjs
```

開 `http://127.0.0.1:4188/__review/login`（假資料，需 `apps/worker/.local/` 存在）。

## 相簿與燈箱原型核對（2026-12-26，本機）

- 使用者提供的「Kino Pick 相簿原型.html」與「Kino Pick 首頁原型.html」經 SHA-256 比對，分別與 `prototypes/album-pages.html`、`prototypes/home-directions.html` 一致。此輪以相簿原型為準；沒有重做首頁。
- 攝影師手機相簿的篩選、排序與檢視控制同列，較窄螢幕可橫向捲動；窄版以既有選單保留分享入口。燈箱改為頂部資訊、中央照片、底部操作，資訊／留言／版本採桌機右側及手機底部面板；保留既有操作與手機縮圖列入口。客戶燈箱增加瀏覽器返回處理。
- 本機合成資料、Chromium 桌機與手機窄版檢查篩選、排序、燈箱面板、縮放、切圖與返回；以 320／390／1440px 量到首張照片頂端距離（扣除僅供驗收的預覽橫幅）分別 138／150／149px。並排截圖在 `.local/compare-*.png`，左側原型、右側本機；合成照片及資料不同。
- 並排比對仍有明顯落差，不能視為完整還原：版本面板仍使用既有折疊式功能，非原型的版本卡片；燈箱部分圖示、操作位置、留言標記及手機評等排列與原型不同。客戶頁與攝影師頁的資料和操作權限不同，不能拿合成資料畫面視為完整功能驗收。首頁及其他管理頁本輪未重做。
- 本輪 TypeScript、Worker dry-run 與本機瀏覽器操作檢查；未重跑完整 Cloudflare 測試、未使用實體手機、未驗正式 Owner／Guest，未推送、部署或套用 migration。dry-run 的 Wrangler 嘗試寫入使用者設定目錄日誌遭 EPERM，程序仍以 0 結束。
- 重複整合測試時，曾有一次攝影師燈箱切圖後瀏覽器返回，燈箱未於 5 秒內關閉；再跑一次通過。原因尚未確認，不能宣稱返回操作穩定，後續須重現並修復。`prettier --check` 對交接文件提出格式警告；CSS 檢查通過。

## 燈箱與相簿對照原型（2026-12-26，本機續作）

- 重新閱讀 `docs/DESIGN_HANDBOOK.md` 與使用者確認的 `prototypes/album-pages.html`。相簿分類標籤、卡片狀態標記與滑鼠懸停／鍵盤焦點檔名呈現依原型調整；沿用原照片長按行為。相簿清單目前沒有逐張星等與色標資料，不顯示虛構數值。
- Owner／Guest 燈箱加入原型的資訊／留言／版本分類列、手機底部抽屜和可關閉按鈕；推薦與置頂移至底部，縮放與下載移至照片上方附近。Owner 使用真實相簿摘要顯示留言數；版本分類以既有 API 顯示 V 編號與目前版本，Guest 版本清單遵守現有邀請與版本授權。版本上傳畫面不再向使用者顯示內部修訂號及 UUID。
- 原先「切圖後返回」偶發失敗實際發生在返回後重新開啟再點關閉：客戶註記背景復原短暫令關閉按鈕 disabled，使瀏覽器捨棄點擊。現在記住關閉要求，直到 pending 守門解除才執行；直接照片網址關閉也會保留 albumId。最終版切圖→返回→重開→關閉本機連續 30 次通過；修正初版曾跑 150 次，最後 ref/state 補強後以 30 次驗證為準。未驗長時間 pending 與實體觸控。
- 仍未完成：原型中照片上的編號標記可連到留言；現有註記可沒有 commentId，Guest／Owner 註記分屬不同授權範圍，普通看圖和註記使用不同縮放畫布，尚未接上同一座標投影與留言關聯，不能虛構標記或打破客戶隔離。版本卡點擊目前只展開資訊與小圖，不會切換中央大圖；比對、確認與交付仍使用既有入口，與原型版面不完全一致。手機 44px 觸控範圍使評等與色標換列，也與原型不同。
- 驗證：本機合成資料 Chromium 320／390／1440px 驗收資訊、留言、版本、縮放、切圖、返回及關閉；首張照片扣除本機驗收橫幅為 98／152／149px（320px 該次未顯示提交提示；另一輪含提示為 140px）。`tests/album-tabs-focused.mjs`、TypeScript、前端建置與 Worker dry-run 通過。桌機／390px 並排圖 `.local/compare-*.png` 左側原型、右側本機；照片及版本資料不同，不可視為完全一致。未跑完整 Cloudflare 套件、未測實體手機或正式 Owner／Guest；未推送、部署、套用 migration 或觸碰 A／正式資料。

## 2026-12-27：使用原型圖片核對手機燈箱（本機）

- 以原型 HTML 的 canvas 繪圖函式輸出 28 張示範圖，放在 `.local/prototype-fixture`；隔離預覽以 `KINO_REVIEW_PROTOTYPE_IMAGES=1` 使用這批圖，不更改原型及正式資料。圖片經本機預覽處理與 JPEG 編碼；畫面中的評等、色標、留言及版本數仍是各自測試狀態，不假稱相同。
- 攝影師燈箱採用原型的星形 SVG、色點及選取雙環，移除原共用樣式造成的藍色矩形框；推薦按鈕、頂欄下載／資訊／關閉、縮放與側邊箭頭向原型靠攏。頂欄資訊曾被縮放按鈕遮住，調整容器與定位後已實際點擊驗證。Guest 頂欄修正白色按鈕，並移除照片中央的重複張數。
- 原型星等及色標按鈕為 30／32px 寬、44px 高，為符合原型單列採用同尺寸；與設計手冊建議的 44×44px 有差距，未宣稱觸控規範已滿足，待實體手機評估。照片留言編號及版本卡切換中央大圖仍未接通，見上一節；Guest 評分和收藏控制也仍有原型落差。
- 本機 Chromium 在 320／390／1440px 實測色點選取環與按鈕中心重合、hover 背景不出現矩形框、資訊、下載畫質與縮放可點；桌機與手機 Owner／Guest 的切圖、返回、關閉和分類流程通過。`pnpm exec tsc --noEmit`、前端建置與 `git diff --check` 通過。`.local/compare-*-390.png` 與 `*-1440.png` 為同一批原型圖的並排結果，左原型、右本機；本機頂部多出驗收橫幅。未跑完整 Cloudflare 套件、未驗實體手機，沒有部署或碰正式資料。

## 2026-12-27：留言編號、版本預覽與手機觸控（本機）

- 照片上的編號僅顯示已關聯、未解決且使用者有權讀取的留言／註記；Guest 核對同一 guest、照片與版本，Owner 另外要求留言和註記兩側選定同一分享連結與同一攝影師身分。點編號可開啟並聚焦該則留言；點、方框與筆畫位置按圖片實際 contain 範圍投影，縮放時同步。只使用已載入的分頁，不新增逐圖 D1 請求。
- Guest 建立標記時可選擇連結自己在同照片、同版本的既有留言，仍可不連結；沿用原命令及復原紀錄。未連結、已解決或不在已載入分頁的註記不會冒充留言編號。Owner 目前仍須在既有留言／客戶註記面板選同一分享連結；攝影師自己的共用意見尚未接成編號標記。
- Owner／Guest 版本卡可唯讀預覽已授權版本，使用該版本的 preview URL 與 versionId；不改目前版本，歷史預覽期間停用下載並隱藏目前版本留言標記，離開版本分類或切圖後回到目前版。修正手機版本抽屜打開時換張箭頭被遮擋。置頂圖釘改為原型細線造型。
- 觸控裝置／手機的星等與色標分為兩列，每顆為互不重疊的 44×44px，圖示仍為原型大小；桌機維持原型單列。這是有意識的手機版原型差異。
- 隔離 4202 合成資料以真 Guest API 建立關聯留言及註記，驗證標記點擊與縮放投影、另一分享連結不可見；另經實際 Guest 介面建立關聯並由 Owner 選定同一分享連結後查看。Owner／Guest 多版本測試驗證中央圖 URL/versionId、下載隱藏、返回目前版及手機展開抽屜時切圖；合成資料的 head 最後恢復 V1，測試造成的 revision／audit 保留。320／390px 模擬觸控各 40 次四角命中及 10 次邊緣實際點擊通過。留言標記單元 5 項、TypeScript、前端建置及 Owner／Guest 本機操作通過。
- 原型同圖並排：`.local/compare-guest-marker-390.png`、`.local/compare-guest-marker-1440.png`、`.local/compare-owner-lightbox-390.png`；本機預覽橫幅、合成資料狀態與原型不同。未執行完整 Cloudflare 套件、未測實體手機、未測正式 Owner／Guest；未部署、推送、套用 migration 或碰正式資料。
- 續補客戶燈箱：「選取這張」改成原型的「選這張／已選」按鈕，已選狀態用黃色與勾號；原核取控制與已送出／權限限制保留。訪客評分及收藏控制在手機／觸控模式也擴大至至少 44px。390／320px 本機實際選取再取消、確認按鈕文字／顏色、評分區尺寸與留言連結流程通過；未做實體手機測試。Guest 收藏／清除評分的呈現仍與原型有差異。

## 2026-12-27：訪客燈箱操作與手機單列（本機）

- 訪客燈箱的「選這張／已選」文字已置中；390px 評分、心形收藏、選取按鈕依原型排列，收藏只留圖示。再按同一顆星會清除評分，不顯示獨立清除按鈕；滑鼠及鍵盤可操作，pending 時仍攔截重複寫入，未開權限則不顯示。已選及已送出停用狀態沿用現有資料及權限。
- 使用者指定攝影師手機的五星與五色等比例同列。320／390px 實際不重疊命中區為 28.39×44／35.39×44px；視覺符合單列要求，但寬度低於手冊建議的 44px，未驗實體手機。訪客 390px 五星為 30×44px 以便與收藏、選取同列；320px 則保留 44×44px 並自動換列。這是單列與觸控目標寬度的明確取捨。
- 對照失真的原因：此前只移動部分功能並沿用舊 controls 的 wrapper、核取方塊、清除鈕與全域 CSS，沒有先按原型逐狀態核對容器和視覺；又在不同照片與權限／評等狀態下截圖，把功能通過誤當版面一致。此輪使用原型同源示範圖，等待訪客回饋載入後才截圖，同時檢查未選／已選、重按清除、圖示收藏和權限狀態。仍有驗收橫幅與資料狀態差異。
- 本機 Chromium Guest 回饋測試涵蓋滑鼠、鍵盤重按同星清除、pending 防重送、權限拒絕及收藏；320／390 選取與留言連結、攝影師觸控邊緣命中、桌機和手機操作均通過。並排 `.local/compare-guest-lightbox-390.png`、`.local/compare-owner-lightbox-390.png`。未驗實體手機、完整 Cloudflare 套件或正式站；沒有部署、推送或修改正式資料。
- 後續微調：訪客「選這張」已修正舊樣式造成的靠左及 4px 圓角，實測置中及 10px 圓角；攝影師也可重按同一顆星清除評等。`apps/worker/tests/guest-feedback-browser.mjs` 的舊燈箱定位已更新，保留原權限／復原／審計斷言，格式與語法通過；完整 `pnpm test:cloudflare` 此輪未執行。最終前端建置、TypeScript、本機 Guest 滑鼠與鍵盤重按／權限／pending 測試及 Owner 同星清除均通過。

## 2026-12-27 AARONDOT 接續驗收（13:00 台北）

- 本輪沿用 Claude 已定案的 C+、藍調時刻及相簿原型；以人因工程先判斷使用情境、主要任務、視覺層級、操作成本、誤觸、回饋、手機觸控與鍵盤，再做視覺及功能全流程核對，不以 CSS 外觀或測試通過替代驗收。Aaron 指示使用原型繪製照片，不能使用客戶資料。
- 首頁原本已有部分 C+ hero，但桌面/手機並排核對發現：手機三步驟先於進入相簿表單、正式程式缺少完整互動示範、登入按鈕和標題有落差。現已修正視覺與 DOM 順序、白底登入按鈕、標題層級，加入原型同源 17 張大圖與 60 張密集圖（WebP，約 995 KB），可切換密度、點選、模擬送出、超過 30 張時只在送出時提示，不呼叫任何送出 API，也不混入真實照片。
- 首頁只接受同站完整分享連結，而且檢查憑證 fragment、禁止 query/URL 帳密及不完整連結。序號／名稱＋密碼的正式後端、短密碼及失敗次數限制牽涉手冊 11.1 的另行核准項，尚未做；保留完整連結入口，不能以假畫面冒充功能。
- 首頁獨立 Vite 編譯成功，Chromium 320/390/1440px 驗證每寬 17/60 張圖片全解碼、表單先於步驟、選取、送出/超額提示、密度切換、拒絕站外連結、不橫向溢出，均通過；使用本機真實 /api/v1/me 401 回應搭配獨立靜態建置，不是正式站驗收。截圖 .local/aarondot-home-after-{320,390,1440}.png；原型對照 .local/aarondot-home-prototype-{390,1440}.png；測試腳本 .local/aarondot-home-accept.mjs。WebP 靜態 URL 透過 home-demo-assets.ts 正確交給 Vite。
- 訪客版本比較改為新版版本分頁的實際入口，修正比較關閉後鍵盤焦點回到重新掛載的入口，必要時先回版本分頁；保留原 ACL/撤銷檢查。第一輪完整 Cloudflare 本機測試 177 項通過（包含先前失敗的版本比較/鍵盤/撤銷），下一個舊測試停在未開啟留言面板的隱藏 summary；已將相關訪客/攝影師測試依新版分頁入口調整，不放寬權限或資料斷言。第二輪測試進行中：.local/review-cloudflare-aarondot-2.log；它是在最後首頁小修和資產 URL 更正前開始，需再建置最終版本。第一輪 log .local/review-cloudflare-aarondot-20261227.log；tsc --noEmit -p apps/web/tsconfig.json 首輪通過。
- 後續：第二輪若有中斷先查實際錯誤並修正；重跑完整 suite 與最終型別、首頁及相簿/燈箱/其他管理頁逐頁真實視覺/操作驗收，另查失效連結五種狀態。桌機縮圖列建議預設可見、可手動收起，手機預設收起、明顯切換；這是討論中的 UX 建議，尚未改動。未用實體 iPhone，未推送 GitHub、未部署 Cloudflare、未改正式資料或執行 migration。

### 13:08–13:15 追加：改版前後實測、Ponytail

- Aaron 指定驗收必須確實優於改前，且採 Ponytail 最小完整改動原則（不增加套件、不重複功能／CSS、不刪權限與安全驗證）。縮圖列已實作桌機固定矮列預設開、可收起，手機預設收起、明確按鈕，雙平台獨立保留展開選擇。使用同一測試相簿 1440×900：舊 hover 收/展主圖區 713/666px、縮圖 23/70px；新固定展開 674px、收起736px、縮圖62px。390×844 預設主圖636px不變，舊按鈕開啟僅露17px、新完整56px（主圖580px）。截圖與量測 .local/aarondot-rail-measure.mjs、aarondot-rail-before/after-*.png。未聲稱實體手機通過。
- 第2輪完整測試同樣177項通過，失敗進展至原先 hover 縮圖測試；第3輪177項通過，縮圖操作已走過，接著在手機 Guest 註記按鈕未啟用。實際本機用授權測試相簿重現原因：繪圖點 (68,395) 的 elementFromPoint 是「照片詳細分類」面板，舊版 Guest 網格、絕對位置底部抽屜、margin-bottom 互重疊，並非只測試寫錯。已刪除 guest-gallery-view.css 舊的獨立網格尾段及 guest-studio.css 重複的尺寸規則，將手機細節面板改成共享的非遮蔽 grid row，照片／操作面板分開；待重新實測手機繪圖並重跑完整 suite。
- 工作空間、專案、分享連結、活動、設定、帳號共6頁已以 1440／390px 各拍攝一次，均無橫向溢出；仍有重複上方登出/管理工作台、手機多一條品牌列、活動命名不一致和麵包屑冗餘，尚未修改。局部修正優先，不做整套架構重寫。無正式資料變更、push 或 deploy。

### 後續實測／簡化

- 手繪遮擋修正後在 375px 的授權本機 Guest 相簿重測：畫布 x=0，寬375、圖片實際高250.08，圖片 y134.08–384.16，工具區 y422.25–812，重疊0；點到圖片區的正確元素，儲存啟用，實際 POST 註記回傳 HTTP 200。截圖 .local/aarondot-drawing-before.png（更新後）及 aarondot-drawing-click.png。頁面不是正式資料。
- 管理端六頁除去頂欄「管理工作台」和重複登出、只在左側帳號區保留登出；手機預設不顯示整條品牌／側欄，44px 選單打開後帳號與登出正確可達。統一「活動紀錄」、移除部分重複英文眉標。六頁 1440/390px 再次截圖、無橫向溢出；手機選單開啟／收合與登出入口均通過，桌機只有一個登出；未執行正式登出或寫資料。 .local/aarondot-admin-before-_.png / aarondot-admin-after-_.png。
- Ponytail 清理：移除舊 Guest 特定網格／尺寸及 hover 折疊/mask，縮圖共享 hook；首頁 77 筆手寫資產對照表改為 Vite 原生動態 URL（獨立 build 76 個 WebP＋1 內聯、完整 17/60×3 寬度解碼驗證再次通過），無新增套件。以 PostCSS 解析六個改動 CSS，同 selector/作用域重複 declaration 只剩兩個既有工具容器 display；不做全站無關大重構。
- 第4輪完整本機測試 .local/review-cloudflare-aarondot-4.log 正在進行；最終 TypeScript 通過，git diff --check 無 whitespace 錯誤（既有 CRLF 提示）。本輪仍不得推送、部署、資料庫變更。若測試中斷請查看 log 第一個實際問題，不假冒已驗收。

### 13:26 追加：獨立 Astra High 審查

- Aaron 指定 High 子代理；GPT-6.3 Astra High 本機及不連本機的雲端啟動全部遭帳號限制，Aaron 同意 GPT-6.2 Astra High，兩個獨立唯讀審查均已完成。結論：首頁相簿 ID 須和正式路由同樣要求 UUID；Owner 燈箱隱藏縮圖需排出 Tab 焦點陷阱；首頁 17/60 示範集各自保留勾選；手機註記必須等 UI 確認且重開仍存在。前3項已修改與補測，首頁/分享連結單元測試 5/5 通過，註記 UI 持久驗證腳本執行中。桌機預設主圖比舊未 hover 少39px，但比舊展開多8px；收起多23px，不能說預設全面變大。
- 第4輪在 101 項後遇歷史已封存 V2 上傳 ledger 隨機選為 revocation 衝突測試樣本，D1 依既有合法的 live-photo 前置判斷返回 NOT_FOUND 而不是 REQUEST_ID_CONFLICT。已從四個原 ledger 明確選 live session 及非 V2 reservation/workflow 樣本（測試其原本目標），保留正反向碰撞與無效 session OWNER_REQUIRED，不修改任何正式權限或 SQL migration。第5輪 .local/review-cloudflare-aarondot-5.log 已越過此檢查，持續中（開始時還未納入最後 Astra UX 三項修復，結束後需要最終 build/test）。
- 本機三尺寸完整視覺操作驗收 .local/aarondot-accept-final-design-3.log 已回傳 firstPhotoTop 320=140、390=152、1440=149px（扣僅用於驗收的40px banner），均在手冊手機180、桌機160內。前兩次失敗為驗收 banner 攔截點擊/隱藏後仍保留40px body 偏移；沒有用移除產品 UI 來湊數。對照圖保存在 .local/aarondot-final-*。六個改動 CSS 完全相同 scope/selector 的重複 declarations 已由 PostCSS 檢查0（刪兩處既有重複 display），未新增套件。型別與全套最後實際結果待確認。

### 13:27 最後更新

- 手機 Guest 註記完整實際流程通過：POST HTTP 200，等待狀態確實清除，關閉並重新開啟同一張照片後，標記仍存在；.local/aarondot-drawing-persistence.mjs 與 .local/aarondot-drawing-saved-ui.png。
- 第5輪 177項通過，已越過第4輪的 ledger 隨機選取問題；手機縮圖測試量測到點擊前636px、後584px，初始量測沒有等待 grid track 排入主圖及完整在視窗內的新縮圖；改成先驗 rail 在 dialog 內和 stage 確實縮收，再驗 hover/點擊不改變穩定高度。第6輪 .local/review-cloudflare-aarondot-6.log 已啟動，包含最後 Astra 修正及全套正式本機測試；不要重複啟動。最新 typecheck 應待最後小改再跑。實體 iPhone 未驗、正式站未改。

### 13:55 手機縮圖列測試追蹤

- 第6輪 177項通過後，手機縮圖列精確高度比較仍失敗（584 vs 636）。另以本機真實訪客相簿重新做 1280→375px、收合/展開、點目前縮圖後移至標頭的診斷：展開初始主圖596px、操作列從64px重排到68px後主圖592px，縮圖列56px；實際點擊前後穩定主圖592px、操作列68px，沒有跳動。留 `.local/aarondot-rail-diagnose.log`，僅本機測試資料。
- 在既有 guest-annotations-browser.mjs 確切高度斷言之前，等待字型及至少兩個重複相同尺寸的取樣；不更改斷言、不改生產 UI、不鬆綁安全測試。第7輪完整測試 `.local/review-cloudflare-aarondot-7.log` 已啟動，待最終結果。未推 GitHub，未部署 Cloudflare。

### 14:08 第7輪實際結果

- 第7輪 177 項通過。375px 測試已越過縮圖點擊／hover 高度精確檢查及其後圈選、裁切邊界測試，在第1563行版本操作才中斷。手機打開留言抽屜後，底部「照片操作」已隱藏；新UI的可見「照片詳細分類」含「版本」按鈕，舊測試查找隱藏的底部按鈕而逾時。將共同 `openLightboxPanel` helper 使用實際可見操作列或詳細面板切換，不改生產 UI，不移除版本比較、註記／權限斷言。第8輪 `.local/review-cloudflare-aarondot-8.log` 已啟動。仍未提交、推送或部署。

### 14:19 第8輪結果與真正的復原入口缺陷

- 第8輪再次 177項通過並越過前輪版本比較，375px 測試已走到第2498行標註復原記錄腐損／sessionStorage不可讀。新 UI 在標註 pending 時禁用所有分類，導致沒有辦法打開「留言」抽屜看復原警示。這是產品功能退化，不應改測試。Guest 新增窄範圍 isLightboxPanelBlocked：pending 只准從其他分類／關閉狀態進入留言面板（復原），禁止收起、版本切換、跳照片、寫入或覆蓋記錄；原 journal/權限約束完全不動。原 storage corruption 證據測試保留，追加驗證「收起詳細」「版本」仍 disabled。兩個變更檔案 Prettier 已整理、網頁 TSC 0，diff check 無空白錯誤。第9輪 `.local/review-cloudflare-aarondot-9.log` 已啟動，非全過。沒有提交、推送、部署或接觸正式資料。

### 14:36 第9輪結果、Owner 入口重現

- 第9輪 179項通過；完整 Guest 375px 跨邀請註記／權限／座標／復原、Owner唯讀查看均 PASS。Owner authoring 第二次重新開照片時留言按鈕點不到。另以本機 Owner 375×812 連續8次真實開相簿點留言，7/8成功；按鈕 x170/237 不固定；用固定區位 CSS 實驗，x143固定但16次仍有3次點擊丟失。指標事件診斷顯示 pointerdown/up 真正命中留言按鈕、當下 disabled=true 且無待確認寫入警示，隨後解鎖。並非只把舊測試改鬆。見 `.local/aarondot-owner-reopen-diagnose.log`、`.local/aarondot-owner-stable-slots-test.log`、`.local/aarondot-owner-pending-diagnose.log`。
- Owner 將 feedbackPending 與 nonFeedbackPending 拆開：僅有留言／註記復原 pending 才允許進入留言，不許關閉、跳照片、切版本；其他交付／版本／推薦／置頂 pending 完全保留。不改權限或寫入邏輯。手機 Owner 底部4格固定（置頂、留言、版本、縮圖），攝影師評星／色標在其上方，避免資源載入時按鈕左右移動；桌機與 Guest 不改。第10輪 `.local/review-cloudflare-aarondot-10.log` 啟動，另須重測 Owner點擊、手機版主圖與無橫向溢出。未推送或部署。
- 第10輪新編譯本機預覽，375px Owner 連續16次真實重開點留言，16/16成功、16次 x143 y778 完全一致（修前7/8成功且x170/237跳動）。證據 .local/aarondot-owner-production-slot-test.log。第10輪完整測試尚待結果。

### 14:47 第10輪實際結果

- 第10輪 195 項通過，Owner 375px 真實標註 authoring 完整權限／座標／復原確實通過。最新版 320／390／1440 視覺與交互測試亦成功（`.local/aarondot-accept-final-design-4.log`：首圖140／152／149px）。下一個失敗是 Guest 留言未知請求復原：重載時本來保留 photoId 的深連結並自動打開同張燈箱，舊測試又點被燈箱蓋住的相簿縮圖。修改 openCommentPanel：有 photoId 就先等待單一已開啟燈箱、精確確認原照片名稱，再走版本對照及完整復原；其他情況仍點相簿縮圖。既有未授權時關閉燈箱、清空文字、metadata only、exact replay、重試數與內容一致的檢查不變。第11輪 `.local/review-cloudflare-aarondot-11.log` 啟動；未推送或部署。

### 15:03 第11輪實際結果

- 第11輪 251 項通過（比第10輪多56），Guest 留言權限、批次、未知請求及 exact recovery 均已越過並通過。下一個失敗 Guest tag Grid/Lightbox 375px 測試：新版「標籤」置於「資訊」頁，舊 test helper 直接點已隱藏的 summary。`openGuestTagTool` 先實際點 header 資訊（未開時），斷言 data-lightbox-panel=info，再展開原「標籤」和跑原新增/讀回/容量/權限檢查。未改生產 UI 或權限。第12輪 `.local/review-cloudflare-aarondot-12.log` 已啟動。無 GitHub push/Cloudflare deployment。

### 15:14 第12輪中止點

- 第12輪 251 項通過，Guest tag 的手機資訊頁入口、實際新增/讀取等已越過。容量測試 seed 19個標籤後 reload，舊測試仍點相簿背後縮圖（photoId 深連結已復原燈箱），行592 timeout。改在 photoId 精確相同時確認已開燈箱 accessible name，否則才走縮圖；19/20 容量、身份切換重試、原事件計數、安全斷言均未移除。第13輪 `.local/review-cloudflare-aarondot-13.log` 已啟動；未改生產 UI 或權限，未推送部署。

### 15:28 第13輪結果

- 292 項通過（+41），Guest tag 375px Grid/Lightbox、容量與 identity/replay 全流程通過。下個 Owner 375px 版本紀錄瀏覽已顯示照片版本管理與24版本，但測試仍找舊標題「版本紀錄」及展開卡片舊 h2「第N版」。依目前新版實際可見UI，把兩處標題改「所有版本」、尋找精確 Vn 表列按鈕和父卡片、實際點擊展開並驗 aria-expanded、保留預覽圖/目前版標記/切換確認、Escape取消、CAS、重試一致、權限、分頁、縮圖等原斷言。衝突情境同樣先開可見版本面板及指定 V1 再確認，未改生產 UI。第14輪 `.local/review-cloudflare-aarondot-14.log` 已啟動。未推送、部署或變更正式資料。

### 15:43 第14輪中止與第15輪

- 第14輪仍292項；新版「所有版本」標題已通過，載入更多版本時使用了已帶 panel scope 的錯誤相對 `filter({has: heading})` selector（實測載入時已讀到該舊版本，之後才修改，故第14輪仍用舊 selector）。現已直接用精確 Vn 按鈕的父 LI `heading.locator('..')`，本機新版真實 Owner 375px 驗證 V1 區塊唯一、可見、LI、aria-expanded=true，`.local/aarondot-version-card-test.log`。第15輪 `.local/review-cloudflare-aarondot-15.log` 已啟動，保持所有原功能／安全斷言不變。沒有 push、正式部署或資料遷移。

### 16:00 第15輪實際結果

- 325 項通過（+33），Owner 375px 版本瀏覽、分頁、切換、重試與權限測試已越過；下一個中止點為 matching-filename-index-browser.mjs:389。原測試直接點「全部相簿」，新版為麵包屑的「切換相簿」下拉選單，未開選單故按鈕不在可見/可操作範圍。沿用已驗 ui-browser.mjs 實際流程開選單、驗導覽可見、再點原按鈕；保留 URL、索引、隔離與安全原斷言。Prettier / diff check 通過。第16輪 `.local/review-cloudflare-aarondot-16.log` 啟動。仍未推送、部署或遷移正式資料。

### 16:15 第16輪結果

- 364 項通過（+39）。上輪檔名索引瀏覽器流程、超過1,000版本的大量索引、375px逐頁選擇、exact replay、安全隔離均實際通過。matching-rules-browser.mjs:1367 按「檢查目標」中止：Playwright 實際命中仍開啟的索引面板 dl（新窄版浮動更多選單 z60 而上傳視窗 z45）。真實可操作性缺陷，不應改測試。上傳視窗維持原有視窗/進度/取消機制，只將 z-index 45→70（高於浮動選單60，低於燈箱1000；native modal 仍在 top layer），保留原測試完整點擊、API及安全斷言。第17輪 `.local/review-cloudflare-aarondot-17.log` 啟動；未提交推送、部署、正式資料遷移。

### 16:33 第17輪全通過，最後靜態門檻

- 第17輪本機 Cloudflare 378/378 全通過（實際 workerd、D1、R2、Chromium；非正式 OAuth/遠端資源），包括上傳遮擋完整測試、歷史權限／匯出。最後 Typecheck 0；Unit 1112 passed／4 skipped（既有 skip）。全 repo 格式僅 handoff 文檔未排版；lint 五項 React effect 同步 setState（Owner/Guest 版本預覽、Guest 註記連結、相簿摘要、Guest 版本載入）。已作等價最小修正：僅 scope 不符直接清 preview，無 draft 清 linked comment，摘要在 request scope 變動時清過時結果，版本 GET 用 Promise 回應後更新狀態且 abort 不再更新，載入更多在點擊時設 loading。五檔獨立 ESLint 已通過，未鬆綁權限、API或原驗收斷言。格式全文整理後再次全 repo 格式、lint、type、unit，並啟動第18輪完整測試以驗最終候選；先前378不冒充本次。未推送、部署或遷移正式資料。

### 16:56 最終驗收完成（仍待正式發佈裁示）

- 最終候選第18輪 `pnpm test:cloudflare` 378/378 PASS（exit 0，`.local/review-cloudflare-aarondot-18.log`），確實含五處 React lint 修正後的版本。全 repo `pnpm format:check`、`pnpm lint`、`pnpm typecheck`、`pnpm test:unit` 均 exit 0；1112 unit passed、4 既有 skipped（154 檔通過、3 跳過）。`.local/review-aarondot-final-static-2.log` 實證。現有 320/390/1440 視覺/操作與 375px 燈箱整合檢查通過；尚未使用真實 iPhone、正式 OAuth 或遠端資源進行驗收。
- 下一階段：若 Aaron 同意，先用 Codex 專用 `/review` 對此 worktree 的全部改動審查，依具體問題最小修正及重驗。此處不推送、不提交、不遷移、不部署；正式上線、任何 schema 採用，以及遠端真實 OAuth/資料驗收另經明確裁示。Cloudflare 程式回滾不會復原 D1/R2 資料；不得把本機 PASS 稱為正式站 PASS。
- 實體 iPhone 最短驗收建議（只使用測試用合成相簿，禁止用真客戶資料；待核准可存取的私密測試入口，尚無對外 URL）：① Safari 開合成相簿，選擇同一張 V1 圖，開留言/標註並送出；② 重新整理，核對留言與畫面標記仍在，切 V2 再切回 V1，確認不錯位或串圖；③ 拍攝者端開同一張同版本，看見正確留言及標註；④ 檢查縮圖展開/收合與按鈕不跳動、主圖不被面板遮住。記明真機/版本/測試結果；不對正式資料做任何寫入。

### 17:36 Codex 專用審查（Aaron 已核准）

- 正式 Codex CLI 0.177.3 `codex review --uncommitted`（非一般子代理審查）exit 0，回傳 1 項 P2：Guest 燈箱瀏覽器返回後按前進，URL 有 `photoId` 但因原 `popstate` 只在燈箱開啟時監聽、初始 ID 已清除，無法復原照片。專用審查紀錄 `.local/codex-specialized-review-uncommitted.log`。
- 已在 `guest-selection.tsx` 持續監聽 `popstate`，只依現有已授權相簿照片還原目標、關閉時保留既有焦點行為；待寫入註記時仍阻止離開，回復當前照片 URL。`guest-feedback-browser.mjs` 加入真瀏覽器返回／前進、URL、燈箱與焦點斷言，未取消舊驗收；兩檔 Prettier 與 ESLint 已通過。完整檢查重新執行中，暫不借用第18輪 PASS。另對 `origin/main` 基準執行 Codex CLI 專用 review（含已提交改版；`.local/codex-specialized-review-base.log`），尚無結論。未推送、部署、遷移資料。

### 17:37 基準分支專用審查與完整複驗

- `codex review --base origin/main` 第一次 exit 0，1 項 P1：88 個新檔未被 Git 追蹤，乾淨 checkout 缺 Worker summary 等新匯入與首頁素材而不能建置。不是已部署程式錯誤。核對全部未追蹤項逐檔為 9 個程式／測試檔、77 張原型示範 WebP 與 2 個 manifest；只精確 `git add` 這 88 個已核名新檔，既有 54 個修改仍未 stage，未 `git add -A`、未 commit、未 push。`git ls-files --others --exclude-standard` 0；暫存及未暫存 diff check 皆通過。
- 以完整基準差異再次執行正式 `codex review --base origin/main`（`.local/codex-specialized-review-base-2.log`），第19輪全量本機 Cloudflare 驗證（`.local/review-cloudflare-aarondot-19.log`）已啟動；完整靜態/單元測試 `.local/review-aarondot-codex-static.log` 尚在執行。等待實際結果，不以開始等同通過，無正式部署或資料遷移。

### 17:43 基準第二次專用審查：分頁狀態修正

- `.local/codex-specialized-review-base-2.log` exit 0，未再回報前一輪未追蹤檔案或歷史問題；新 P2：相簿自動分頁後已顯示的照片仍只讀第1頁評星、收藏、標籤，後續失敗可能永久缺狀態。改 `guest-selection` 以所有已載入照片為狀態範圍；Feedback/Tags provider 對同相簿、相同訪客、前綴追加的頁面沿用上次已成功讀取狀態，重新確認權限，只讀新增／未成功照片（Feedback 同時核版本 ID），不改後端 API、不做全量重複查詢；原 reconciliation 與失效保護保留。
- Guest feedback fixture 49 張，在第三頁 503 時驗證第二頁評星/收藏仍可用、重試載完、每張初始讀取僅一次；tags 驗已載入照片的讀取覆蓋與無重複。各修改檔 Prettier、ESLint、diff check 已通過。`codex review --base origin/main` 再複審 `.local/codex-specialized-review-base-3.log` 已啟動；第19輪仍為前一候選，等完畢才能跑新候選第20輪；勿借用舊結果。未提交、推送、部署或遷移。

### 17:52 Codex 專用最終複審無新缺陷

- 正式 `codex review --base origin/main` 基準第3次 `.local/codex-specialized-review-base-3.log` 已 exit 0，結論 `No actionable defects were identified in the reviewed changes.`；總計專用審查四次（未提交1次、基準3次），找到並處理 1 P1（新檔未追蹤）與 2 P2（燈箱瀏覽器歷史、分頁回饋狀態）。尚未以最新候選完成整合測試。
- 第19輪前一候選已通過358項仍執行；第20輪 `.local/review-cloudflare-aarondot-20.log` 已排入本機等待前一輪成功後才自動開始，避免同時寫建置產物。完整靜態/單元測試 `.local/review-aarondot-codex-static-2.log` 已啟動。必須以第20輪以及本輪靜態成果完成驗收；無 commit、push、Cloudflare部署與正式資料遷移。

### 18:05 最終複驗續行（測試 fixture 數量修正）

- 第19輪 378/378、exit 0；含第一項 P2 返回/前進修正，但未含最後分頁 hydration 改動。最後候選靜態 `.local/review-aarondot-codex-static-2.log` `FORMAT=0 LINT=0 TYPECHECK=0 UNIT=0`，1112 通過、4 既有跳過。
- 第20輪 296 項通過，Guest tags 375px 及 API 隔離測試通過；Guest feedback browser 在第一個情境初始張數斷言中止：fixture 已擴充至 49 張，但 helper 仍以舊 `Math.max(25, countRow.n)` 回傳 25。實際 UI 確認 49。最小修正以資料列數＋實際插入數 `Number(countRow.n) + extraCount` 避免硬編碼重複；無產品程式碼改動、無減少斷言。此測試檔 Prettier、ESLint 與 diff check 全過。第21輪全量 `.local/review-cloudflare-aarondot-21.log` 已啟動，繼續驗證新增的第三頁故障案例，不記通過直到實際完成。仍未推送、部署或遷移資料。

### 18:17 分頁失敗與實際能力請求數

- 第21輪296項通過，前兩個獨立權限情境已越過。第三個雙權限情境實際成功模擬第三頁 503、第二頁48張中指定卡評星/收藏皆可用、重試後49張。中止於 `capabilitiesReads` 預期3、實際2（React 可將前兩頁合併為一次 hydration）；不是產品故障。改測每一實際 hydration 必須對應一次 access，次數介於1至實際頁數（故障案例至少2），仍精確斷言每次最多24、每個有權限的已顯示照片 ID 全數覆蓋且不重複；disabled 能力仍0讀取評分/收藏。僅測試 `.mjs` 改動，產品程式未變，Prettier、ESLint、diff check 通過。第22輪 `.local/review-cloudflare-aarondot-22.log` 啟動，等待全量驗收；不部署。

### 18:25 分頁回歸測試等待正確事件

- 第22輪296項通過，在第3個權限情境重試後照片數49已到齊，但初始 ratingBatches 讀到2（預期3），第3頁 DOM 已出現，不代表非同步 feedback 已完成。改測試先輪詢實際評星/收藏讀取 ID 數至完整49，最後一張的可用控制也要實際驗證；再跑原精確 batch 數、每張 ID 無重複、權限檢查，不降低期望。重新整理情境同樣要等所有照片與精確新增 batch 數。僅測試時序修改，產品碼未變，Prettier、ESLint、diff check 通過。第23輪 `.local/review-cloudflare-aarondot-23.log` 啟動，若仍不完整即是真缺陷待查，不以重試時間掩蓋。未提交、推送或部署。

### 18:44 專用審查與最新版本機驗收完成

- Codex CLI 0.177.3 正式 `review` 四次（未提交1次、基準3次）：共 1 P1（88 個新檔未追蹤）與 2 P2（瀏覽器前進恢復 Guest 燈箱、相簿分頁失敗回饋狀態缺漏）已處理。最終基準 `.local/codex-specialized-review-base-3.log` 結論 `No actionable defects were identified in the reviewed changes.`，exit 0。後續只修測試 fixture、實際權限/資料覆蓋斷言與非同步量測時點；產品碼未再變動。
- 第23輪 `.local/review-cloudflare-aarondot-23.log` 最終 378/378 本機整合測試通過，`CLOUDFLARE_EXIT=0`。49 張合成相簿第三頁故障、第二頁評星/收藏、重試、精確逐張讀取無重複、燈箱歷史、三種權限及既有安全隔離全部通過。完整靜態 `.local/review-aarondot-codex-static-2.log`：FORMAT=0 LINT=0 TYPECHECK=0 UNIT=0，1112 項通過、4 既有跳過；最後修改的測試檔另經 Prettier、ESLint、diff check 通過。
- 現有分支 `redesign-batch-1`，HEAD `f2452dd`，88 個新增檔精確暫存、55 個既有修改尚未暫存、未追蹤 0；沒有 commit、push、正式部署、資料遷移。先前原始 Codex 工作區與這份交接完整保留，接手先讀本檔與 git status。正式站、真 Google OAuth、實體 iPhone 並未驗收；正式部署需明確核准並遵守原有發布守門。這是最新版**本機**驗收完成，不代表正式站上線。

### 18:48 發佈改版分支

- 使用者核准將已驗收候選提交並推送 redesign-batch-1 至 GitHub。正式部署僅在 main 分支成功檢查後才會自動觸發，這次只推改版分支，不推 main、不合併、不部署、不遷移正式資料。交付包含完整程式、示範素材、測試與交接。

## 2026-12-27 23:09 第二輪 UI 修正（本機，未推送／未部署）

- 工作區仍是 `.local/redesign-batch-1`，分支 `redesign-batch-2`，以已部署 `origin/main` 的 `8556445` 為起點；原始根 checkout 不動。使用者要求直接依 Claude 原型與手冊，不堆疊工程說明；常態畫面只顯示必要資訊與操作，進階及高風險操作保留但按需展開。版本縮圖保留。第二輪尚未取得發布核准。
- 評等、色標、推薦與取消：用合成相簿模擬 900ms 網路延遲，桌機及手機正常操作皆在 100ms 內回饋；實際伺服器確認仍約 1.4–1.5 秒，不宣稱後端加速。同一 PUT 不再重複讀 capabilities/me/album policy/metadata。409 回復原值、503 以原 payload 重試、重新開啟後資料一致、減少動態效果驗證通過。證據 `.local/batch2-feedback-*.log`。
- 原型分類間距 4px、44px 高、360ms 移動選中底板；桌機／手機實量。資訊、留言、版本去除正常狀態長篇說明；檔案資訊及 EXIF 預設展開，檔名與尺寸優先，未提供拍攝時間以 — 顯示。留言保留邀請／版本範圍、攝影師意見與註記按需展開。版本縮圖與目前版本標記保留，確認與交付表單只在使用者開啟時展開，四個原型比較模式圖示、切換動畫實作；攝影師比較畫布位置仍需對照原型，不能宣稱完全一致。`.local/batch2-info-panel.log`、`.local/batch2-panel-final-visual.log`。
- 登入、訪客密碼／失效連結／錯誤入口整理；工作空間、專案、分享連結、歷史、設定、帳號及訪客歷史完成介面初修。六個管理頁 1440／390／320px 共 18 個畫面無橫向溢出，桌機登出及手機選單操作通過（`.local/batch2-admin-visual.log`）。訪客歷史／各特殊對話框仍需逐項複驗。
- 23:05 使用者指定放大層級僅原本 ↔ 300%；同一 PhotoZoom 元件兩段切換、工具列 ± 同步。23:06 要求換圖 UI 不重新載入：移除以 photo/version key 重掛整個 PhotoZoom，照片專屬縮放／下載選單重設但工具列與燈箱本體保留。Owner 1440、Guest 390 各實測 100→300→100 兩輪、實際寬度 3 倍、±；換圖時 dialog、toolbar、tabs、stage 同一 DOM、分類與縮圖列不變、同一 document，均通過 `.local/batch2-lightbox-switch.log`；URL history 同文件更新不是重載。縮放單元兩項通過。23:08 指定檔案資訊優先展開，兩端 390px 實測直接顯示。
- 第一輪靜態檢查 FORMAT/LINT/TYPECHECK/UNIT=0（1112 passed、4 既有 skip），之後新增的縮放單元 2/2、最新 typecheck=0（尚未包含最後檔案資訊順序微調），最新 diff check 通過。整合測試第一輪在封存相簿 reload 後專案標題未找到中止，不記通過。第二輪增加明確 URL／專案標題檢查以定位故障，`.local/batch2-cloudflare-r2.log` 執行中（session10271）。完成後再以最新候選完整跑一次靜態與整合、檢查已調整的版本確認及其他流程。保留所有舊有嚴格斷言，不因測試失敗跳過安全檢查。
- 目前程式碼仍未 commit/push/deploy；原正式網站 unchanged。不得遷移或更改正式資料。原型與手冊尚未精確對齊的頁面繼續驗收，使用者確認第二輪發布後才進行正式上線。

### 23:12 燈箱拖曳及最後一輪驗收

- 使用者要求放大後可拖曳移動照片檢視。桌機滑鼠及手寫筆使用原生 scroll 位移與 pointer capture，僅實際拖曳超過 4px 才攔下點圖縮放；手機保留原生雙向滑動、既有長按下載及標註互動。真本機合成相簿 Owner 1440px 滑鼠與 Guest 390px CDP 觸控實測，X／Y 均移動 >20px，放手仍 300%，兩級縮放與換片不重新掛載確認再次通過（`.local/batch2-pan-check.log`）。
- 第二輪整合 `.local/batch2-cloudflare-r2.log` 自 23:05:53 停在 same-origin React UI，無 browser 子程序、長時間無新增輸出，23:11 僅停止該獨立本機測試 PID，未停止兩個預覽或碰正式站；非通過。最後候選重新執行全部靜態與單元 `.local/batch2-final-static.log`，及完整整合 `.local/batch2-cloudflare-final.log`（session 33442）。如失敗以實際錯誤定位，不降低驗收標準。仍未推送部署。

### 23:38 第二輪版控與真實雙版本驗收

- 23:12 最後一次完整靜態：FORMAT=0、TYPECHECK=0、UNIT=0（1112 pass／4 skip）；LINT=1 只因 PhotoZoom 在 layout effect 內同步 setState。改為照片 key 改變時 guard render 重設局部 state，layout effect 只重設 DOM scroll/ref；scoped lint 0，重新實測 desktop/mobile 縮放、拖曳、換片皆通過。
- 整合 r3 通過 281，版本上傳 lost completion reload 時自動展開保存工作，而舊腳本仍點已禁用的「上傳新版本」。測試改為恢復路徑要求 aria-expanded=true、原恢復表單可見，既有同 ID／同 payload 等檢查不降低。r4 完成該情境、共 292 項後發現關閉版本上傳能力時仍出現新按鈕。已修正由既有 VersionUploadPanel 能力檢查回報 availability，不另發 API；關閉/不可用不顯示上傳按鈕，保留狀態理由，pending journal 自動展開。測試 disabled 要求零上傳入口，保留原始權限與恢復斷言。
- 真實雙版本測試發現 owner 第一個比較模式啟動後舊 CSS 隱藏新版比較容器，畫面全黑（`.local/batch2-compare-debug-owner-1440-slider.png`）；改把比較畫布 portal 到固定主照片區，原型右欄模式、版本清單、舊版權限及操作保留。已實測 Owner 1440px 三模式，拖曳畫布 814×610，390px 371×278，並排／重疊正常；原型主照片區位置達成。新增 durable browser assertion: owner canvas 在主照片 stage 且分類仍可見。Guest 原本沒有比對因為合成 fixture V2 尚未發佈到 head，API 回單一版本，不能繞 ACL；只在 127.0.0.1 隔離驗收相簿正常設 V2 head，API 回兩版本，Guest 1440／390 三種模式均可操作；Guest 比較為既有獨立比較畫面而非 Owner 的同區右欄，不冒稱兩者一模一樣。`.local/batch2-compare-history-r2.log`、`.local/batch2-compare-history-r5.log`、`.local/batch2-compare-history-mobile.log`。訪客歷史 320／390／1440px 無橫向溢出（新測試訪客空狀態，完整活動資料仍由整合測試核驗）。
- 最新候選重新跑完整靜態 `.local/batch2-r5-static.log` 及 `.local/batch2-cloudflare-r5.log`（session7072）。原型比較版面已實看、仍未 commit/push/deploy，不改正式資料。若後續整合失敗，定位到具體錯誤並修正，勿拿局部驗證當全量通過。不要因先前發布授權而部署第二輪。

### 23:58 整合 r5 實際版面問題與修復

- r5 FORMAT/LINT/TYPECHECK/UNIT 全 0，1112 通過／4 既有 skip；整合在第 43 項 375px Owner 真實私密圖庫切圖時，主圖已正確切到 ready-second.png，但原檔名標題可見性失敗。重現：窄版頂欄只有 52px、檔名寬度 0px；早期 sidebar 的 grid selector specificity 較高，意外蓋過新版。將舊側欄 grid 與舊畫布 grid 限於非 redesign，保留共同尺寸設定；未更改測試斷言。
- 本機 375px 實量改後頂欄 375×56、檔名 124px 可讀、按鈕 44px；Owner 1440 與 Guest 390 的 300% 雙軸拖曳、兩級縮放與 DOM 不重掛載再次通過（`.local/batch2-r6-pan.log`），兩端 390 三模式比較及訪客歷史 320／390／1440 再次通過（`.local/batch2-r6-compare.log`）。
- 最終候選重跑 `.local/batch2-r6-static.log` 和 `.local/batch2-cloudflare-r6.log`（session84049）。正式站未動，未 push/deploy；第二輪上線需 Aaron 明確同意。

### 2026-12-28 00:13 第二輪完整本機驗收通過

- R6 FORMAT=0、LINT=0、TYPECHECK=0、UNIT=0（1112 passed／4 既有 skip），`pnpm test:cloudflare` 378/378 local checks passed、CLOUDFLARE_EXIT=0；本機 OAuth 模擬／遠端資源未宣稱正式通過。原 375px 私密圖庫檔名／鍵盤切圖斷言保留並通過。前述手動瀏覽器實測亦通過；正式站仍是第一輪，未推送／合併／部署，請 Aaron 核准第二輪發布後才執行原有發布守門流程。未更動正式資料。

### 2026-12-28 07:42 release CI follow-up

- PR #4 checks run 52187986282 passed format/lint/typecheck/unit/integration but the local Cloudflare suite selected arbitrary historical upload rows in the invite issuance cross-ledger conflict check. V2 upload guards require live targets before conflict checks. Select non-version upload fixtures deterministically for the two upload ledgers, retain the same strict 409 and REQUEST_ID_CONFLICT assertions across all five ledgers, and label any future failure with its table. No runtime/schema/security changes. Re-run all CI checks before merge/deploy.

### 2026-12-28 08:10 final CI feedback interaction

- PR CI 52189724322 passed the fixed invite conflict check and full Cloudflare suite, but standalone album Owner feedback native/Chromium failed. Reproduced locally: a successful posted photographer comment was not visible because the disclosure closed when pending became false. Keep explicit open state, retain the pending close guard and automatically open for recovery, preserve manual collapse. Worker dry-run build and standalone native D1/R2 + Chromium checks passed after this fix. Re-run release CI. No schema changes.

## 2026-12-28 第三輪：短網址、導覽一致性（本機，尚未發布）

- 正式站第二輪 PR #4 已合併，但 main CI 52195846787 擋住版本上傳中斷復原入口；修復另在 redesign-batch-2-recovery 測試。此第三輪不等於正式上線。
- 原型 prototypes/album-pages.html、home-directions.html，規範 DESIGN_HANDBOOK.md。攝影師共用 232px 中性灰導覽、單一目前項目、帳號/登出底部，行動裝置側滑選單不擠壓內容。工作空間、專案、相簿、分享連結、活動、設定、帳號：本機 1440/390/320px 共 21 組操作及畫面無水平溢出；桌面關閉按鈕誤現巨大 X 已修並複測。證據 `.local/whole-ui-audit.log` 及分頁截圖。
- /a/六位、/p/六位、/s/六位、/s/p/六位為正式新路徑設計，共享 ACL/UUID，不把短碼當憑證；256-bit 分享憑證改 base64url 43 字元、仍在 fragment。0077 D1 插入穩定短碼映射，保留原資料，禁止更改/刪除/替換映射；正式採用前須獨立核准及正式 migration evidence。未動 production D1/R2。
- 既有本機資料：owner/guest 直接載入、切換照片保持同一燈箱、關閉回相簿、重新整理及未登入拒絕通過 `.local/short-url-accept.log`；雙相簿 invite 僅列實際授權相簿，單相簿不顯示多餘導覽、未授權與未登入拒絕，`.local/guest-album-index-accept.log`。相簿列表封面、歷史及共享審查回鏈的最後修正需重複驗收；不將初驗當完整驗收。
- 早先單元 1114、整合 61 項通過；另增短碼 migration 測試。完整最新 lint/format/types/unit/Cloudflare 尚待跑完；未推送、未合併、未部署。新導覽照片/相簿短網址需取得本人確認正式 migration 再發布。

### 2026-12-28 09:56 本機完整驗收

- 第二輪正式發布：PR #5 合併 SHA 5809e82，主分支 CI 52202776662、Cloudflare B 正式部署 52205529355 與 postdeploy 收據全部通過，正式首頁 HTTP 200、health 正常。正式測試相簿目前登入已過期，未宣稱已實測正式相簿。第三輪未包含在這次發布。
- 第三輪 R6 Cloudflare 378/378 通過（實際本機 D1/R2/Chromium，未測遠端 OAuth 或正式資料），單元 1115、整合 61、scoped 格式/lint/typecheck 與實際短網址／客戶多相簿 ACL／320、390、1440px 固定導覽及通知面板皆通過。短碼 alias 與 album DTO 一致；邀請測試證實 256-bit bearer 的編碼、原始 token hash 與防洩漏。
- 完整測試的舊 UUID query、舊訪客標題與舊 hex fragment 斷言已改成精確驗證新版路徑／授權資料／編碼，不移除原有功能或安全測試。稽核資料仍保持原樣。0077 尚未採用至 production D1，正式 migration 需 Aaron 本人獨立核准；不推送、合併或部署第三輪前先做最新版本複驗。
