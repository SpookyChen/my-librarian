import { describe, expect, it } from 'vitest';
import {
  expandCoverCandidates,
  isAllowedCoverUrl,
  parseBooksComProductHtml,
  parseBooksComSearchHtml,
  parseEsliteResponse,
  parseKingstoneSearchHtml,
  parseTaazeSearchHtml,
  sniffImageContentType,
} from './parsers';
import worker from './index';

describe('worker parsers & security', () => {
  it('enforces strict cover host allowlist (blocks SSRF / arbitrary URLs)', () => {
    expect(isAllowedCoverUrl('https://im1.book.com.tw/image/getImage?i=test')).toBe(true);
    expect(isAllowedCoverUrl('https://s.eslite.com/upload/book.jpg')).toBe(true);
    expect(isAllowedCoverUrl('https://assets.kingstone.com.tw/prodassets/abc.jpg')).toBe(true);
    expect(isAllowedCoverUrl('https://media.taaze.tw/showLargeImage.html?sc=11100700943')).toBe(
      true,
    );
    expect(isAllowedCoverUrl('https://cdn.kingstone.com.tw/book/images/product/1.jpg')).toBe(true);
    expect(isAllowedCoverUrl('https://evil.example.com/phish.jpg')).toBe(false);
    expect(isAllowedCoverUrl('http://127.0.0.1:8080/secret')).toBe(false);
    expect(isAllowedCoverUrl('file:///etc/passwd')).toBe(false);
  });

  it('parses Eslite, Books.com.tw, and Kingstone cleanly', () => {
    const eslite = parseEsliteResponse(
      {
        hits: {
          hit: [
            {
              fields: {
                isbn: '9786267834329',
                name: '青瓷',
                author: ['有吉佐和子'],
                manufacturer: ['圓神出版社有限公司'],
                manufacturer_date: '08/01/2026 00:00:00',
              },
            },
          ],
        },
      },
      '9786267834329',
    );
    expect(eslite?.title).toBe('青瓷');
    expect(eslite?.publishedDate).toBe('2026-08-01');

    const books = parseBooksComSearchHtml(`
      <div class="table-td">
        <a href="//search.books.com.tw/redirect/move/key/9789573273790/area/mid_name/item/0010633653/page/1" title="在全世界迷路"></a>
        <p class="author">作者：<a rel="go_author" href="#">角田光代</a> 出版社：<a rel="mid_publish" href="#">遠流</a> 出版日期：2014/4/25</p>
      </div>
    `);
    expect(books?.title).toBe('在全世界迷路');
    expect(books?.authors).toEqual(['角田光代']);
    expect(books?.publisher).toBe('遠流');
    expect(books?.publishedDate).toBe('2014-04-25');
    expect(books?.coverUrl).toContain('0010633653.jpg');

    const booksProd = parseBooksComProductHtml(`
      <meta property="og:title" content="巴別塔學院｜博客來" />
      <meta property="og:image" content="//im1.book.com.tw/image/getImage?i=test.jpg" />
      <script type="application/ld+json">{"datePublished":"2023-07-27"}</script>
      <li>作者：<a href="#">匡靈秀</a></li>
      <li>出版社：<a href="#"><span>臉譜</span></a></li>
      <li>出版日期：2023/07/27</li>
    `);
    expect(booksProd?.title).toBe('巴別塔學院');
    expect(booksProd?.authors).toEqual(['匡靈秀']);
    expect(booksProd?.publisher).toBe('臉譜');
    expect(booksProd?.publishedDate).toBe('2023-07-27');

    const ks = parseKingstoneSearchHtml(`
      <li class="displayunit search-product">
        <img src="https://assets.kingstone.com.tw/prodassets/55562_2d247c0ecd2347772f9e1f42b4de02m.jpg" />
        <h3 class="pdnamebox"><a href="#">【電子書】沒人會回來救我們</a></h3>
        <div class="author">蒲芮米．穆罕莫德 &nbsp;著 獨步 &nbsp;出版</div>
      </li>
    `);
    expect(ks?.title).toBe('沒人會回來救我們');
    expect(ks?.authors).toEqual(['蒲芮米．穆罕莫德']);
    expect(ks?.publisher).toBe('獨步');
    expect(ks?.coverUrl).toBe(
      'https://assets.kingstone.com.tw/prodassets/55562_2d247c0ecd2347772f9e1f42b4de02m.jpg',
    );

    // Prefer physical card with cover over earlier eBook cards without cover
    const ksMulti = parseKingstoneSearchHtml(`
      <li class="displayunit search-product">
        <img src="https://assets.kingstone.com.tw/images/noimg_load.png" />
        <h3 class="pdnamebox"><a href="#">【電子書】長日將盡</a></h3>
      </li>
      <li class="displayunit search-product">
        <img src="https://assets.kingstone.com.tw/prodassets/55562_d4eba64b17fadf9bb012e16a2b4221m.webp" />
        <h3 class="pdnamebox"><a href="#">長日將盡【精裝珍藏版】</a></h3>
        <div class="author">石黑一雄 &nbsp;著 商周 &nbsp;出版</div>
      </li>
    `);
    expect(ksMulti?.title).toBe('長日將盡【精裝珍藏版】');
    expect(ksMulti?.coverUrl).toContain('55562_d4eba64b17fadf9bb012e16a2b4221m.webp');

    // Parse TAAZE out-of-print / used book results cleanly
    const taaze = parseTaazeSearchHtml(`
      <div class="media" data-TITLE_MAIN='在全世界迷路 (二手書)' data-PUBNM_MAIN='遠流出版事業股份有限公司'>
        <div data-bg_url='//media.taaze.tw/showLargeImage.html?sc=11100700943&width=172&height=230'></div>
        <div class='author'>作者：<a href='#'>角田光代</a></div>
        <div class='pubDate'>出版日期：2014-04-25 </div>
      </div>
    `);
    expect(taaze).toEqual({
      title: '在全世界迷路',
      authors: ['角田光代'],
      publisher: '遠流出版事業股份有限公司',
      publishedDate: '2014-04-25',
      coverUrl: 'https://media.taaze.tw/showLargeImage.html?sc=11100700943&width=400&height=540',
      source: 'taaze',
    });

    // Strips (電子書) suffix on TAAZE and prefers .jpg over .webp on Kingstone
    const taazeEbook = parseTaazeSearchHtml(
      `<div class="media" data-TITLE_MAIN='農大菌物語（07） (電子書)'></div>`,
    );
    expect(taazeEbook?.title).toBe('農大菌物語（07）');

    expect(
      expandCoverCandidates('https://assets.kingstone.com.tw/prodassets/43f03.webp'),
    ).toEqual([
      'https://assets.kingstone.com.tw/prodassets/43f03.jpg',
      'https://assets.kingstone.com.tw/prodassets/43f03.webp',
    ]);

    // Sniffs JPEG/PNG/WebP magic bytes and rejects XML error payloads
    expect(sniffImageContentType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]))).toBe(
      'image/jpeg',
    );
    expect(
      sniffImageContentType(new TextEncoder().encode('<?xml version="1.0"?><Error/>')),
    ).toBeNull();

    // Must ignore "no results" pages with bestseller cards
    const ksEmpty = parseKingstoneSearchHtml(`
      <section class="searchresultnofield resultno">找不到與<b>9789573273790</b>有關的結果</section>
      <h3 class="pdnamebox"><a href="#">區判：品味與美學的知識漫畫</a></h3>
    `);
    expect(ksEmpty).toBeNull();
  });

  it('handles CORS preflight and API_KEY protection', async () => {
    const preflight = await worker.fetch(
      new Request('https://worker.example.dev/lookup?isbn=9786267834329', { method: 'OPTIONS' }),
      {},
    );
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('Access-Control-Allow-Origin')).toBe('*');

    const unauth = await worker.fetch(new Request('https://worker.example.dev/health'), {
      API_KEY: 'secret-123',
    });
    expect(unauth.status).toBe(401);

    const auth = await worker.fetch(
      new Request('https://worker.example.dev/health', {
        headers: { 'X-Api-Key': 'secret-123' },
      }),
      { API_KEY: 'secret-123' },
    );
    expect(auth.status).toBe(200);
    const body = (await auth.json()) as { ok: boolean; protected: boolean };
    expect(body.ok).toBe(true);
    expect(body.protected).toBe(true);

    // Rejects non-book Japanese 192 price code with 400
    const badCode = await worker.fetch(
      new Request('https://worker.example.dev/lookup?isbn=1920055032004'),
      {},
    );
    expect(badCode.status).toBe(400);
  });
});
