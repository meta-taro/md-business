// 公開サイト（docs/）の全ページを実際のブラウザで開き、axe で読みやすさの違反を数える。
//
// lp-a11y.test.mjs は HTML と CSS の書き方を縛るが、色の重なりや実際の配置は描いてみないと分からない。
// 違反が 1 件でもあれば終了コード 1 で止める。
//
// 使い方: node scripts/lp-axe.mjs
// Chrome の場所は CHROME_PATH で渡す（無ければ OS ごとの既定の場所を探す）。

import { createServer } from 'node:http';
import { readFile, readdir, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, extname, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import puppeteer from 'puppeteer-core';

const DOCS = fileURLToPath(new URL('../docs/', import.meta.url));
const PREFIX = '/md-business/';
const WIDTHS = { mobile: 375, desktop: 1350 };
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
};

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

async function indexPages(dir = DOCS) {
  const out = [];
  for (const name of await readdir(dir)) {
    const p = join(dir, name);
    if ((await stat(p)).isDirectory()) out.push(...(await indexPages(p)));
    else if (name === 'index.html') out.push(relative(DOCS, p).split(sep).join('/').replace(/index\.html$/, ''));
  }
  return out;
}

// GitHub Pages と同じく /md-business/ の下に docs/ を置いて配る。
function serve() {
  const server = createServer(async (req, res) => {
    let path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    if (!path.startsWith(PREFIX)) return res.writeHead(404).end();
    path = path.slice(PREFIX.length);
    if (path === '' || path.endsWith('/')) path += 'index.html';
    const file = join(DOCS, path);
    if (!file.startsWith(DOCS)) return res.writeHead(404).end();
    try {
      const body = await readFile(file);
      res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

const axeSource = await readFile(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const server = await serve();
const base = `http://127.0.0.1:${server.address().port}${PREFIX}`;
const browser = await puppeteer.launch({ executablePath: findChrome(), headless: true, args: ['--no-sandbox'] });

let total = 0;
try {
  for (const path of await indexPages()) {
    for (const [device, width] of Object.entries(WIDTHS)) {
      const page = await browser.newPage();
      await page.setViewport({ width, height: 900 });
      // 解析のタグは外へ出ない。待つと networkidle に届かないので止めておく。
      await page.setRequestInterception(true);
      page.on('request', (r) => (r.url().startsWith(base) ? r.continue() : r.abort()));
      await page.goto(base + path, { waitUntil: 'load' });
      await page.addScriptTag({ content: axeSource });
      const { violations } = await page.evaluate((tags) => window.axe.run(document, { runOnly: tags }), TAGS);
      for (const v of violations) {
        for (const node of v.nodes) {
          total++;
          console.log(`${path || '(top)'} [${device}] ${v.impact} ${v.id}: ${node.target.join(' ')}`);
        }
      }
      await page.close();
    }
  }
} finally {
  await browser.close();
  server.close();
}

console.log(total === 0 ? 'axe: 違反なし' : `axe: 違反 ${total} 件`);
process.exitCode = total === 0 ? 0 : 1;
