/**
 * テーマトークン（tokens.css）の書き方を守るためのテスト。
 *
 * CSS は型検査も svelte-check も素通りするため、値の作り方を間違えても
 * ビルドは通ってしまう。ここでは「実際に壊れた書き方」だけを機械的に止める。
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const read = (relative: string): string =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');

/** `:root` を含むセレクタのブロック本体を列挙する（ライト既定 / ダーク上書きの両方）。 */
function rootBlocks(css: string): { selector: string; body: string }[] {
  // コメントにも `:root` や `var(…)` の説明が書かれるので、先に落としてから走査する。
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const blocks: { selector: string; body: string }[] = [];
  // 宣言だけを持つ平坦なブロックを拾う（入れ子の at-rule は中の規則だけが引っ掛かる）。
  const pattern = /([^{}]+)\{([^{}]*)\}/g;
  let match = pattern.exec(stripped);
  while (match !== null) {
    const selector = match[1].trim();
    if (selector.includes(':root')) blocks.push({ selector, body: match[2] });
    match = pattern.exec(stripped);
  }
  return blocks;
}

/** 行ごとにインラインで入る custom property（`:root` からは見えない）。 */
const PER_ROW_PROPERTIES = ['--row-tint'];

describe('tokens.css', () => {
  const css = read('./tokens.css');

  it('ライトとダークの両方を定義している', () => {
    const selectors = rootBlocks(css).map((b) => b.selector);
    expect(selectors).toContain(':root');
    expect(selectors).toContain(":root[data-theme='dark']");
  });

  // var() は「宣言された要素」で解決される。行ごとにインラインで入る値を :root 側の
  // トークンから参照すると、:root では未設定なのでフォールバック（＝色なし）に確定し、
  // その結果が全行へ継承される。テーマを問わず行色が消えるので、書き方ごと禁じる。
  // 範囲選択の地に --accent-subtle を敷くと、ライトでもダークでも地の色とほぼ同じになり
  // 「どこを選んだか」が見えなくなる（一度そうなっていた）。選択専用の値を持つことと、
  // それが両テーマで宣言されていることを縛る。
  it('範囲選択の地を両テーマで持ち、--accent-subtle と同じ値にしない', () => {
    const value = (selector: string, property: string): string | undefined => {
      const body = rootBlocks(css)
        .filter((b) => b.selector === selector)
        .map((b) => b.body)
        .join('\n');
      return new RegExp(`${property}\s*:\s*([^;]+);`).exec(body)?.[1].trim();
    };
    for (const selector of [':root', ":root[data-theme='dark']"]) {
      const selection = value(selector, '--selection-bg');
      expect(selection, selector).toBeDefined();
      expect(selection, selector).not.toBe(value(selector, '--accent-subtle'));
    }
  });

  it.each(PER_ROW_PROPERTIES)('%s を :root のトークンから参照しない', (property) => {
    const offenders = rootBlocks(css)
      .filter((b) => b.body.includes(`var(${property}`))
      .map((b) => b.selector);
    expect(offenders).toEqual([]);
  });
});

describe('TsvGrid.svelte の行背景', () => {
  const svelte = read('../tsv/TsvGrid.svelte');

  // 行色の組み立ては --row-tint が実際に入る行側でしか成立しない。
  it('行側で --row-tint から組み立てる', () => {
    expect(svelte).toContain('var(--row-tint');
  });

  it('テーマ側で組み立て済みの色を受け取らない', () => {
    expect(svelte).not.toContain('--row-tint-bg');
  });
});

// 本文より弱い文字色も、読ませる文字に使っている。地の色のどれに載っても
// WCAG 2.1 AA（通常の文字で 4.5:1）を割らないことを縛る。
describe('文字色のコントラスト', () => {
  const css = read('./tokens.css');

  const tokensOf = (selector: string): Map<string, string> => {
    const body = rootBlocks(css)
      .filter((b) => b.selector === selector)
      .map((b) => b.body)
      .join('\n');
    const found = new Map<string, string>();
    for (const m of body.matchAll(/(--[\w-]+)\s*:\s*(#[0-9a-fA-F]{6})\s*;/g)) found.set(m[1], m[2]);
    return found;
  };

  const luminance = (hex: string): number => {
    const [r, g, b] = [1, 3, 5]
      .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };

  const contrast = (a: string, b: string): number => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };

  const TEXTS = ['--text-primary', '--text-secondary', '--text-tertiary'];
  const BACKGROUNDS = ['--bg-app', '--bg-subtle', '--bg-sunken', '--bg-elevated', '--bg-hover'];

  for (const selector of [':root', ":root[data-theme='dark']"]) {
    it(`${selector} の文字色は、どの地の色でも 4.5:1 以上`, () => {
      const tokens = { ...Object.fromEntries(tokensOf(':root')), ...Object.fromEntries(tokensOf(selector)) };
      for (const text of TEXTS) {
        for (const bg of BACKGROUNDS) {
          const ratio = contrast(tokens[text], tokens[bg]);
          expect(ratio, `${text} on ${bg}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    });

    it(`${selector} のアクセント色と状態色も 4.5:1 以上`, () => {
      const tokens = { ...Object.fromEntries(tokensOf(':root')), ...Object.fromEntries(tokensOf(selector)) };
      for (const bg of BACKGROUNDS) {
        expect(contrast(tokens['--accent'], tokens[bg]), `--accent on ${bg}`).toBeGreaterThanOrEqual(4.5);
      }
      for (const fill of ['--accent', '--accent-hover', '--accent-active']) {
        const ratio = contrast(tokens['--text-on-accent'], tokens[fill]);
        expect(ratio, `--text-on-accent on ${fill}`).toBeGreaterThanOrEqual(4.5);
      }
      for (const state of ['success', 'warning', 'danger', 'info']) {
        const ratio = contrast(tokens[`--${state}-fg`], tokens[`--${state}-bg`]);
        expect(ratio, `--${state}-fg on --${state}-bg`).toBeGreaterThanOrEqual(4.5);
      }
    });
  }

  it('アクセント色の地に載せる字は、テーマごとに決めた 1 つの色を使う', () => {
    const root = fileURLToPath(new URL('../../', import.meta.url));
    const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.svelte'));
    expect(files.length).toBeGreaterThan(0);
    const strays = files.filter((f) => /var\(--accent-(fg|contrast|on)\b/.test(readFileSync(join(root, f), 'utf8')));
    expect(strays).toEqual([]);
  });
});

describe('動きを減らす設定とフォーカス表示', () => {
  const css = read('./tokens.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const reduced = css.match(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/)?.[1] ?? '';

  // 部品ごとに 120ms などを直書きした動きがある。トークンを縮めるだけでは
  // それらが残るので、全要素の遷移と動きをまとめて止める。
  it('動きを減らす設定では、トークンを使わない遷移と動きも止める', () => {
    expect(reduced).toMatch(/transition-duration:\s*1ms\s*!important/);
    expect(reduced).toMatch(/animation-duration:\s*1ms\s*!important/);
    expect(reduced).toMatch(/animation-iteration-count:\s*1\s*!important/);
  });

  // 個別の見た目を持たない要素も、キーで移った先が見えるようにする。
  // :where() で詳細度を 0 にし、部品側の :focus-visible を上書きしない。
  it('キー操作のフォーカスに既定の輪郭を付け、部品側の指定を上書きしない', () => {
    const rule = css.match(/:where\(:focus-visible\)\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(rule).toMatch(/outline:\s*2px solid var\(--accent\)/);
  });
});
