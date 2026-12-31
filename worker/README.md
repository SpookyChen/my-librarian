# Librarian Cloudflare Worker Proxy

提供給 [my-librarian](https://spookychen.github.io/my-librarian/) 的低延遲即時書目代理，跑在 Cloudflare 邊緣節點（台灣／亞洲 PoP），解決瀏覽器 CORS 並即時查詢 **誠品 API、博客來、金石堂、OpenBD、Google Books、Open Library** 與代理封面圖。

## 部署步驟（免費額度：每日 100,000 次請求）

```bash
cd worker
npm install
npx wrangler login
npx wrangler deploy
```

部署完成會拿到一組網址，例如：
`https://librarian-proxy.<your-subdomain>.workers.dev`

### （建議）加上 API Key 防路人濫用

```bash
npx wrangler secret put API_KEY
```

輸入一組自訂密鑰後，把 **Worker URL** 與 **API Key** 填入 Librarian 網頁右上角的「雲端同步與查詢設定」，再掃 QR Code 就能同步給手機使用。
