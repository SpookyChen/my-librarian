# Librarian · 個人書本記錄器

部署於 GitHub Pages 的純前端 PWA 書本記錄器，支援手機相機條碼掃描、USB/藍牙 HID 掃碼槍、離線暫存、GitHub 私有倉庫跨裝置同步，以及 GitHub Actions + AI Agent 自動補件。

線上網址：[https://spookychen.github.io/my-librarian/](https://spookychen.github.io/my-librarian/)

## 功能特色

- **雙輸入掃碼**：
  - **手機鏡頭**：原生 `BarcodeDetector` + ZXing-C++ WASM（支援 iOS Safari）、雙幀確認防誤讀、手電筒、連掃模式（Batch Mode），並自動過濾日文書 `192` 價格條碼。
  - **USB / 藍牙掃碼槍**：全域監聽 `e.code`（避開中文輸入法吃字），不需點選輸入框即可隨時掃描。
- **三源即時查詢**：Google Books / OpenBD（日文書優先）/ Open Library 備援查詢，查不到時支援手填或手機現拍封面壓縮成 WebP。
- **跨裝置同步與離線 PWA**：
  - Local-first IndexedDB + 離線補抓佇列 + ZXing WASM 離線快取。
  - 透過 Fine-grained PAT 與私有 Data Repo（`SpookyChen/librarian-data`）雙向同步 `books.json` 與 `covers/*.webp`，內建手機一掃配對 QR Code。
- **背景自動補件（Phase 3）**：
  - 搭配 Data Repo 內的 GitHub Actions（誠品 API + 博客來 + OpenBD + Google Books + Open Library + `sharp` WebP 本地化）與 `AGENT_PLAYBOOK.md`（供 Claude Duet / Meta Muse 兜底疑難書目）。

## 本機開發

```bash
npm install
npm run dev
npm test
npm run build
```
