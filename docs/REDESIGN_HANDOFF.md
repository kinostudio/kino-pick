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

## 下一步（依序）

1. 查攝影師端偶發超時（測試遇第一個失敗就停；Playwright 函式庫的點擊沒有預設逾時，定位時可暫時加 `page.setDefaultTimeout`，查完改回）。
2. 改版第 5 步：攝影師相簿頁與其餘頁面（規格見手冊；攝影師頁是否也不分頁，一併處理）。
3. 全螢幕看圖畫面還沒照原型重排；照片上的留言數標記未做。
4. 客戶頁的「連結失效」說明頁（手冊第 9 節）。
5. 本機截圖給使用者看過，取得同意後才提交、推送、部署。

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
