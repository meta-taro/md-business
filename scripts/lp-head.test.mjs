// 公開サイト（docs/）の各ページの head と、製品の名乗りの検査。
//
// head の中身は画面に出ないので、壊れても誰も気づかない。検索結果・SNS のカード・
// 日英の切り替えはここで決まるため、ページを足したり直したりしたときに崩れていないかを見る。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const DOCS = join(ROOT, 'docs');
const BASE = 'https://meta-taro.github.io/md-business/';

// 日英で対になっているページ（英語 → 日本語）。ほかのページは片方の言葉だけで書いている。
const PAIRS = { '': 'ja/', 'manual/': 'manual/ja/' };
const TOPS = ['', 'ja/'];

// 製品の名乗り。検索結果・カード・README・パッケージで別々の言い方をすると、
// 同じものだと分かってもらえない。
const TAGLINE = {
  en: 'business documents your AI agent can actually open',
  ja: 'AI が開ける業務文書',
};

function htmlPages(dir = DOCS) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...htmlPages(p));
    else if (name === 'index.html') out.push(p);
  }
  return out;
}

const pages = htmlPages().map((file) => {
  const path = relative(DOCS, file).split(sep).join('/').replace(/index\.html$/, '');
  const html = readFileSync(file, 'utf8');
  const head = html.slice(0, html.indexOf('</head>'));
  const lang = /<html lang="([a-z]+)"/.exec(html)[1];
  return { file, path, url: BASE + path, html, head, lang };
});

const attr = (head, re) => re.exec(head)?.[1];
const meta = (head, key) =>
  attr(head, new RegExp(`<meta (?:name|property)="${key.replace(/[.:]/g, '\\$&')}" content="([^"]*)"`));
const jsonLd = (head) =>
  [...head.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
const hreflangs = (head) =>
  Object.fromEntries([...head.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]+)">/g)].map((m) => [m[1], m[2]]));

function expectedAlternates(page) {
  for (const [en, ja] of Object.entries(PAIRS)) {
    if (page.path === en || page.path === ja) {
      return { en: BASE + en, ja: BASE + ja, 'x-default': BASE + en };
    }
  }
  return { [page.lang]: page.url, 'x-default': page.url };
}

for (const page of pages) {
  const name = page.path || '(top)';

  test(`${name}: canonical と og:url が自分の URL で一致する`, () => {
    assert.equal(attr(page.head, /<link rel="canonical" href="([^"]+)">/), page.url);
    assert.equal(meta(page.head, 'og:url'), page.url);
  });

  test(`${name}: 検索に載せ、大きな画像の掲載を許す`, () => {
    assert.equal(meta(page.head, 'robots'), 'index,follow,max-image-preview:large');
  });

  test(`${name}: head から sitemap と llms.txt を辿れる`, () => {
    assert.match(page.head, new RegExp(`<link rel="sitemap" type="application/xml" href="${BASE}sitemap\\.xml">`));
    assert.match(page.head, new RegExp(`<link rel="alternate" type="text/markdown" href="${BASE}llms\\.txt"`));
  });

  test(`${name}: hreflang は対のページと x-default を指す`, () => {
    assert.deepEqual(hreflangs(page.head), expectedAlternates(page));
  });

  test(`${name}: カードはページ専用の絵と、ページの言葉の説明を持つ`, () => {
    const image = meta(page.head, 'og:image');
    assert.ok(image?.startsWith(`${BASE}og/`), `og:image がページ専用でない: ${image}`);
    assert.ok(existsSync(join(DOCS, image.slice(BASE.length))), `絵が無い: ${image}`);
    assert.equal(meta(page.head, 'twitter:image'), image);
    assert.equal(meta(page.head, 'twitter:card'), 'summary_large_image');
    assert.ok(meta(page.head, 'og:title'));
    assert.ok(meta(page.head, 'og:description'));
    const alt = meta(page.head, 'og:image:alt');
    assert.ok(alt, 'og:image:alt が無い');
    if (page.lang === 'en') assert.doesNotMatch(alt, /[぀-ヿ一-鿿]/, '英語のページの alt に日本語がある');
    else assert.match(alt, /[぀-ヿ一-鿿]/, '日本語のページの alt が日本語でない');
  });

  test(`${name}: description は中身が分かる長さがある`, () => {
    const d = meta(page.head, 'description');
    assert.ok(d, 'description が無い');
    assert.ok(d.length >= (page.lang === 'en' ? 70 : 40), `短い (${d.length}): ${d}`);
  });

  if (!TOPS.includes(page.path)) {
    test(`${name}: パンくずを構造化データでも持ち、最後が自分を指す`, () => {
      const crumbs = jsonLd(page.head).find((b) => b['@type'] === 'BreadcrumbList');
      assert.ok(crumbs, 'BreadcrumbList が無い');
      const items = crumbs.itemListElement;
      assert.equal(items.at(-1).item, page.url);
      assert.ok(items.every((it, i) => it.position === i + 1));
    });
  }
}

test('カードの絵はページごとに違う', () => {
  const images = pages.map((p) => meta(p.head, 'og:image'));
  assert.equal(new Set(images).size, images.length);
});

test('sitemap はページごとに日英の対応を xhtml:link で載せ、head の hreflang と一致する', () => {
  const xml = readFileSync(join(DOCS, 'sitemap.xml'), 'utf8');
  assert.match(xml, /xmlns:xhtml="http:\/\/www\.w3\.org\/1999\/xhtml"/);
  const entries = [...xml.matchAll(/<url>([\s\S]*?)<\/url>/g)].map((m) => m[1]);
  for (const page of pages) {
    const entry = entries.find((e) => e.includes(`<loc>${page.url}</loc>`));
    assert.ok(entry, `sitemap に無い: ${page.url}`);
    const links = Object.fromEntries(
      [...entry.matchAll(/<xhtml:link rel="alternate" hreflang="([^"]+)" href="([^"]+)"\/>/g)].map((m) => [m[1], m[2]]),
    );
    assert.deepEqual(links, expectedAlternates(page), page.url);
  }
});

for (const [path, lang] of [['', 'en'], ['ja/', 'ja']]) {
  const page = pages.find((p) => p.path === path);
  const line = TAGLINE[lang];
  const has = (s) => s?.toLowerCase().includes(line.toLowerCase());

  test(`${lang} のトップは title・description・カード・構造化データで同じ名乗りを使う`, () => {
    for (const key of ['og:title', 'twitter:title', 'description', 'og:description', 'twitter:description']) {
      assert.ok(has(meta(page.head, key)), `${key} に名乗りが無い`);
    }
    assert.ok(has(attr(page.head, /<title>([^<]+)<\/title>/)), 'title に名乗りが無い');
    const app = jsonLd(page.head).find((b) => b['@type'] === 'SoftwareApplication');
    assert.ok(has(app.description), 'SoftwareApplication.description に名乗りが無い');
  });

  test(`${lang} のトップは WebSite を構造化データで持つ`, () => {
    const site = jsonLd(page.head).find((b) => b['@type'] === 'WebSite');
    assert.ok(site, 'WebSite が無い');
    assert.equal(site.name, 'md-business');
    assert.equal(site.url, BASE);
    assert.equal(site.inLanguage, lang);
  });

  test(`${lang} のトップの SoftwareApplication は無料の Offer を持つ`, () => {
    const app = jsonLd(page.head).find((b) => b['@type'] === 'SoftwareApplication');
    assert.equal(app.offers['@type'], 'Offer');
    assert.equal(app.offers.price, '0');
    assert.equal(app.isAccessibleForFree, true);
  });
}

test('README・llms.txt・パッケージの説明文も同じ名乗りで始まる', () => {
  const en = TAGLINE.en.toLowerCase();
  const firstQuote = (md) => /^> (?!\*\*|\[).+$/m.exec(md)?.[0].toLowerCase();
  assert.ok(firstQuote(readFileSync(join(ROOT, 'README.md'), 'utf8'))?.includes(en), 'README.md');
  assert.ok(readFileSync(join(ROOT, 'README.ja.md'), 'utf8').includes(`> ${TAGLINE.ja}`), 'README.ja.md');
  assert.ok(firstQuote(readFileSync(join(DOCS, 'llms.txt'), 'utf8'))?.includes(en), 'llms.txt');
  for (const pkg of ['package.json', 'apps/desktop/package.json']) {
    const { description } = JSON.parse(readFileSync(join(ROOT, pkg), 'utf8'));
    assert.ok(description.toLowerCase().includes(en), pkg);
  }
});

test('事例どうしは互いに辿れる', () => {
  const cases = pages.filter((p) => /^cases\/.+\//.test(p.path));
  assert.ok(cases.length >= 2);
  for (const a of cases) {
    for (const b of cases) {
      if (a === b) continue;
      const slug = b.path.split('/').at(-2);
      assert.match(a.html, new RegExp(`href="\\.\\./${slug}/"`), `${a.path} から ${b.path} へのリンクが無い`);
    }
  }
});
