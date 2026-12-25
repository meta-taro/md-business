// 公開サイト（docs/）の読みやすさの検査。
//
// 色や動きの指定は CSS なので、崩してもページは何事もなく表示される。
// 読めない色・止まらない動き・見えないフォーカスは、見る人によっては使えないことと同じなので、ここで縛る。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const DOCS = fileURLToPath(new URL('../docs/', import.meta.url));
const css = readFileSync(join(DOCS, 'assets/style.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

const vars = Object.fromEntries([...css.matchAll(/(--[\w-]+)\s*:\s*(#[0-9a-fA-F]{6})\s*;/g)].map((m) => [m[1], m[2]]));
const resolve = (v) => v.replace(/var\((--[\w-]+)\)/g, (_, name) => vars[name] ?? '');

const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1].trim(), body: m[2] }));

const luminance = (hex) => {
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
// 白を alpha の濃さで地の色へ重ねた色。
const whiteOver = (bg, alpha) =>
  '#' +
  [1, 3, 5]
    .map((i) => Math.round(255 * alpha + parseInt(bg.slice(i, i + 2), 16) * (1 - alpha)).toString(16).padStart(2, '0'))
    .join('');

// 入口の見出し部の地（グラデーションの両端）。字はどちらの端に載っても読めなければならない。
const heroStops = () => {
  const hero = rules.find((r) => r.selector === 'header.hero');
  const bg = resolve(/background:\s*([^;]+);/.exec(hero.body)[1]);
  return bg.match(/#[0-9a-fA-F]{6}/g);
};

test('見出し部の地は 2 色のグラデーション', () => {
  assert.equal(heroStops().length, 2);
});

test('見出し部の白い字は、薄くしたものも含めて地の両端で 4.5:1 以上', () => {
  const stops = heroStops();
  const faded = rules
    .filter((r) => r.selector.startsWith('.hero') && /opacity:/.test(r.body))
    .map((r) => ({ selector: r.selector, alpha: Number(/opacity:\s*([\d.]+)/.exec(r.body)[1]) }));
  assert.ok(faded.length > 0);
  for (const stop of stops) {
    assert.ok(contrast('#ffffff', stop) >= 4.5, `white on ${stop}`);
    for (const { selector, alpha } of faded) {
      const ratio = contrast(whiteOver(stop, alpha), stop);
      assert.ok(ratio >= 4.5, `${selector} (opacity ${alpha}) on ${stop}: ${ratio.toFixed(2)}`);
    }
  }
});

test('見出し部のコードの地の上でも白い字が 4.5:1 以上', () => {
  const rule = rules.find((r) => r.selector === '.hero code');
  const alpha = Number(/rgba\(255,\s*255,\s*255,\s*([\d.]+)\)/.exec(rule.body)[1]);
  for (const stop of heroStops()) {
    const ratio = contrast('#ffffff', whiteOver(stop, alpha));
    assert.ok(ratio >= 4.5, `.hero code on ${stop}: ${ratio.toFixed(2)}`);
  }
});

test('本文の弱い字は、地の色のどれに載っても 4.5:1 以上', () => {
  for (const bg of ['--bg', '--bg-soft']) {
    for (const text of ['--ink', '--muted', '--brand-dark']) {
      assert.ok(contrast(vars[text], vars[bg]) >= 4.5, `${text} on ${bg}`);
    }
  }
});

test('動きを減らす設定では、遷移と動きを止める', () => {
  const block = /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';
  assert.match(block, /transition-duration:\s*1ms\s*!important/);
  assert.match(block, /animation-duration:\s*1ms\s*!important/);
  assert.match(block, /scroll-behavior:\s*auto\s*!important/);
});

test('キー操作のフォーカスに輪郭が付く', () => {
  const rule = rules.find((r) => r.selector === ':focus-visible');
  assert.ok(rule, ':focus-visible の規則が無い');
  assert.match(rule.body, /outline:\s*\d+px solid/);
  // 見出し部の濃い地の上では、本文と同じ輪郭の色だと見えなくなる。
  const hero = rules.find((r) => r.selector === '.hero :focus-visible');
  assert.ok(hero, '.hero :focus-visible の規則が無い');
  assert.match(hero.body, /outline-color:\s*#fff/);
});

function htmlPages(dir = DOCS) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...htmlPages(p));
    else if (name.endsWith('.html')) out.push(p);
  }
  return out;
}

test('どのページも言語を名乗り、画像には代わりの文がある', () => {
  const pages = htmlPages().filter((p) => /<html/i.test(readFileSync(p, 'utf8')));
  assert.ok(pages.length > 0);
  for (const page of pages) {
    const html = readFileSync(page, 'utf8');
    const name = relative(DOCS, page);
    assert.match(html, /<html[^>]*\slang="[a-z-]+"/i, `${name}: lang が無い`);
    for (const img of html.match(/<img\b[^>]*>/gi) ?? []) {
      assert.match(img, /\salt="/, `${name}: alt の無い画像 ${img.slice(0, 80)}`);
    }
  }
});

// 以下はキーボードと読み上げで辿れるかの検査。対象は各ページの本体（index.html）だけ。
const indexPages = htmlPages()
  .filter((p) => p.endsWith('index.html'))
  .map((p) => {
    const html = readFileSync(p, 'utf8');
    return { name: relative(DOCS, p), html, body: html.slice(html.indexOf('<body')) };
  });

for (const { name, html, body } of indexPages) {
  test(`${name}: 最初に Tab で届くのは本文へ飛ぶリンクで、飛び先がある`, () => {
    const first = /<(a|button|input|select|textarea)\b[^>]*>/.exec(body)?.[0] ?? '';
    const target = /href="#([^"]+)"/.exec(first)?.[1];
    assert.match(first, /class="skip"/, `最初の操作が本文へ飛ぶリンクでない: ${first}`);
    assert.match(html, new RegExp(`<main[^>]* id="${target}"`), `飛び先 #${target} が main に無い`);
  });

  test(`${name}: 横に流れる整形済みテキストにキーボードで届く`, () => {
    for (const pre of html.match(/<pre\b[^>]*>/g) ?? []) {
      assert.match(pre, /tabindex="0"/, `tabindex の無い pre: ${pre}`);
    }
  });

  test(`${name}: 見出しは h1 が 1 つで、段を飛ばさない`, () => {
    const levels = [...body.matchAll(/<h([1-6])\b/g)].map((m) => Number(m[1]));
    assert.equal(levels.filter((l) => l === 1).length, 1);
    levels.reduce((prev, l) => {
      assert.ok(l <= prev + 1, `h${prev} の次に h${l}`);
      return l;
    });
  });
}

test('本文へ飛ぶリンクは、ふだん隠れていてフォーカスで見える', () => {
  const skip = rules.find((r) => r.selector === '.skip');
  const focused = rules.find((r) => r.selector === '.skip:focus');
  assert.match(skip?.body ?? '', /position:\s*absolute/);
  assert.match(focused?.body ?? '', /(top|left|transform):/);
});

test('見出しの中のリンクは、色だけでなく下線でも見分けられる', () => {
  // 周りの文字と同じ太さで並ぶので、下線を消すと色の差しか残らない。
  const rule = rules.find((r) => r.selector === '.pair h3 a');
  assert.doesNotMatch(rule?.body ?? '', /text-decoration:\s*none/);
});

test('リンクの文字だけで行き先が分かる（「詳しく」「Details」だけにしない）', () => {
  // 読み上げではリンクだけを一覧で辿ることがあり、前後の文が聞こえない。
  for (const { name, body } of indexPages) {
    for (const [, text] of body.matchAll(/<a\b[^>]*>([^<]*)<\/a>/g)) {
      assert.doesNotMatch(text.trim(), /^(詳しく|こちら|ここ|details|more|here|click here)$/i, `${name}: ${text}`);
    }
  }
});

test('幅 320px でも表の中身が折り返し、ページを横に流さない', () => {
  const cell = rules.find((r) => r.selector === 'th, td');
  assert.match(cell?.body ?? '', /overflow-wrap:\s*anywhere/);
});

test('キーの表記は、狭い画面では語の切れ目で折り返せる', () => {
  // 「Shift + ↑ ↓ ← →」を 1 行に固めると、幅 320px で表がページを横に押し広げる。
  for (const { name, html } of indexPages) {
    if (!/kbd\s*\{[^}]*white-space:\s*nowrap/.test(html)) continue;
    assert.match(html, /@media\s*\(max-width:[^)]+\)\s*\{\s*kbd\s*\{\s*white-space:\s*normal/, name);
  }
});

test('言語の切り替えリンクは、色だけでなく下線でも見分けられる', () => {
  // 「English · 日本語」の並びで、今のページと行き先の差が色だけになる。
  for (const { name, html } of indexPages) {
    assert.doesNotMatch(html, /\.langbar a\s*\{[^}]*text-decoration:\s*none/, name);
  }
});
