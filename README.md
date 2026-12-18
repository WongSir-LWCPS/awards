# 學生獲獎紀錄系統 — GitHub + Firebase 版本

本資料夾為樂華天主教小學「學生獲獎紀錄系統」的獨立網頁版本：前端託管於 GitHub Pages（或任何靜態網站），後端使用 Firebase（Google Auth + Firestore 資料庫）。

## 檔案說明

| 檔案 | 用途 |
|---|---|
| `index.html` | 正式使用的主網頁（已含儲存中指示條） |
| `app.js` | 主要程式邏輯（表單、記錄列表、學生/課外活動名單、統計、資料品質檢查、原生 `.xlsx` 匯出） |
| `style.css` | 樣式表（支援桌面、iPad 與手機 RWD） |
| `firebase-config.js` | Firebase 網頁應用程式設定 |
| `firebase-init.js` | Firebase 權限控制（封鎖 `s` 開頭學生帳號、管理員電郵白名單）及省配額打包讀寫層 |
| `firestore.rules` | Firestore 安全規則（須貼到 Firebase Console → Firestore Database → 規則 發佈） |
| `.gitignore` | 自動忽略 `seed-data.json` 與 `migrate.html`，避免敏感學生個資被推上公開倉庫 |

> **安全提醒**：`seed-data.json`（含全校學生個人資料與出生日期）與 `migrate.html` 為一次性本機搬移工具，**切勿推上公開的 GitHub Repository**。

## 權限與管理員機制

- **教師限定登入**：僅允許已驗證的 `@lwcps.edu.hk` 教師帳號登入；**系統在前端與 Firestore 安全規則均會自動封鎖學生帳號**（如 `s123456@lwcps.edu.hk`）。
- **免密碼管理員白名單**：
  - 核心管理員 `wywong@lwcps.edu.hk` 已設於 `firestore.rules`，登入後自動獲得管理員權限（無須輸入額外密碼）。
  - 核心管理員可在「設定與匯出」頁面的**「管理員電郵名單」**中，隨時新增或移除其他教師管理員電郵。

## 更新與部署步驟

1. **發佈安全規則**：
   到 Firebase Console →「Firestore Database」→「規則」分頁 → 貼上本資料夾最新版 `firestore.rules` 的完整內容 → 按「發佈」（或使用 Firebase CLI 部署）。
2. **推送前端檔案到 GitHub**：
   將 `index.html`、`app.js`、`style.css`、`firebase-init.js`、`firebase-config.js`（以及 `.gitignore`）推送至 GitHub（**確認沒有包含 `seed-data.json` 與 `migrate.html`**）。
3. **名單配額機制**：
   學生名單與課外活動名單均自動採用「按學年打包」格式（每學年僅 1 份文件）讀寫，節省逾 90% Firestore 讀取配額。
