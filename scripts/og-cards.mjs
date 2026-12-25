// 公開サイト（docs/）の各ページの SNS カード（1200×630）を描いて docs/og/ に書き出す。
//
// カードの絵はページごとに変える。同じ絵だと、共有されたときにどのページか見分けられない。
// 字はページの <title> から取るので、title を直したらこれを流し直す。
//
// 使い方: node scripts/og-cards.mjs
// Chrome の場所は CHROME_PATH で渡す（無ければ OS ごとの既定の場所を探す）。

import { readFileSync, readdirSync, statSync, mkdirSync, existsSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const DOCS = fileURLToPath(new URL('../docs/', import.meta.url));
const OUT = join(DOCS, 'og');

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
  ];
  const found = candidates.find((p) => p && existsSync(p));
  if (!found) throw new Error('Chrome が見つからない。CHROME_PATH で場所を渡す');
  return found;
}

function htmlPages(dir = DOCS) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...htmlPages(p));
    else if (name === 'index.html') out.push(p);
  }
  return out;
}

// ページの path（'' / 'ja/' / 'cases/spec-sheet-gap/'）からカードのファイル名を決める。
export function cardName(path) {
  if (path === '') return 'top.png';
  return `${path.replace(/\/$/, '').replaceAll('/', '-')}.png`;
}

const escape = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function cardHtml({ main, sub, lang, icon }) {
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><style>
  body { margin: 0; width: 1200px; height: 630px; box-sizing: border-box; padding: 72px 88px;
    display: flex; flex-direction: column; justify-content: space-between;
    background: linear-gradient(180deg, #1557b0 0%, #0f4a96 100%); color: #fff;
    font-family: "Segoe UI", "Hiragino Sans", "Yu Gothic UI", "Noto Sans JP", sans-serif; }
  .brand { display: flex; align-items: center; gap: 20px; font-size: 36px; font-weight: 600; }
  .brand img { width: 64px; height: 64px; border-radius: 12px; background: #fff; }
  h1 { margin: 0; font-size: ${main.length > 22 ? 60 : 76}px; line-height: 1.25; font-weight: 700; }
  p { margin: 0; font-size: 32px; opacity: 0.9; }
  </style></head><body>
  <div class="brand"><img src="${icon}" alt="">md-business</div>
  <h1>${escape(main)}</h1>
  <p>${escape(sub)}</p>
  </body></html>`;
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  const icon = `data:image/png;base64,${readFileSync(join(DOCS, 'assets/favicon-128.png')).toString('base64')}`;
  const browser = await puppeteer.launch({ executablePath: findChrome(), headless: true, args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1200, height: 630 });
    for (const file of htmlPages()) {
      const html = readFileSync(file, 'utf8');
      const path = relative(DOCS, file).split(sep).join('/').replace(/index\.html$/, '');
      const lang = /<html lang="([a-z]+)"/.exec(html)[1];
      const title = /<title>([^<]+)<\/title>/.exec(html)[1];
      const [head, ...rest] = title.split(' — ');
      // トップは「md-business — 名乗り」なので、名乗りを大きく出す。
      const card = head === 'md-business' ? { main: rest.join(' — '), sub: 'meta-taro.github.io/md-business' } : { main: head, sub: rest.join(' — ') };
      await page.setContent(cardHtml({ ...card, lang, icon }), { waitUntil: 'load' });
      await page.screenshot({ path: join(OUT, cardName(path)), type: 'png' });
      console.log(`${cardName(path)}  ${card.main}`);
    }
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
