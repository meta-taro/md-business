/**
 * 拡張の画面（ポップアップ・ビューワー）の読みやすさの検査。
 *
 * CSS は型検査もビルドも素通りするので、読めない色・止まらない動き・見えないフォーカスを
 * 入れても気づけない。ここでは字と地の組み合わせを列挙して WCAG AA（4.5:1）で縛る。
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const read = (relative: string): string =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

const popup = read('../src/popup/popup.css');
const viewer = read('../src/viewer/viewer.css');

const varsOf = (css: string): Record<string, string> =>
  Object.fromEntries([...css.matchAll(/(--[\w-]+)\s*:\s*(#[0-9a-fA-F]{6})\s*;/g)].map((m) => [m[1], m[2]]));

/** セレクタがちょうど一致する規則の、指定した性質の値（var は解決する）。 */
const valueOf = (css: string, selector: string, property: string): string => {
  const vars = varsOf(css);
  for (const [, head = '', body = ''] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = head.split(',').map((s) => s.trim());
    if (!selectors.includes(selector)) continue;
    const found = new RegExp(`(?:^|;|\\s)${property}\\s*:\\s*([^;]+);`).exec(body);
    if (found?.[1]) return found[1].trim().replace(/var\((--[\w-]+)\)/g, (_, name: string) => vars[name] ?? '');
  }
  throw new Error(`${selector} { ${property} } が見つからない`);
};

const luminance = (hex: string): number => {
  const [r = 0, g = 0, b = 0] = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const contrast = (a: string, b: string): number => {
  const [la, lb] = [luminance(a), luminance(b)];
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};

describe('字と地のコントラスト', () => {
  // [字のセレクタ, 地のセレクタ]。地は字の要素の祖先か、ホバーなどで敷かれる色。
  const POPUP: [string, string][] = [
    ['.mdb-field__label', 'body'],
    ['.mdb-dropzone__hint', 'body'],
    ['.mdb-dropzone__hint', '.mdb-dropzone:hover'],
    ['.mdb-starter__label', 'body'],
  ];
  const VIEWER: [string, string][] = [
    ['.mdb-pane-head', '.mdb-pane-head'],
    ['.mdb-pane-head__hint', '.mdb-pane-head'],
    ['.mdb-pane-head__badge', '.mdb-pane-head__badge'],
    ['.mdb-modal__hint', '.mdb-modal__hint'],
    ['.mdb-toolbar__action', '.mdb-toolbar__action'],
  ];

  it.each(POPUP)('ポップアップ: %s を %s の地に載せて 4.5:1 以上', (text, bg) => {
    const ratio = contrast(valueOf(popup, text, 'color'), valueOf(popup, bg, 'background'));
    expect(ratio).toBeGreaterThanOrEqual(4.5);
  });

  it.each(VIEWER)('ビューワー: %s を %s の地に載せて 4.5:1 以上', (text, bg) => {
    const color = valueOf(viewer, text, 'color').replace(/^white$/, '#ffffff');
    const ratio = contrast(color, valueOf(viewer, bg, 'background'));
    expect(ratio).toBeGreaterThanOrEqual(4.5);
  });
});

describe.each([
  ['ポップアップ', popup],
  ['ビューワー', viewer],
])('%s の動きとフォーカス', (_, css) => {
  it('動きを減らす設定では、遷移と動きを止める', () => {
    const block = /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';
    expect(block).toMatch(/transition-duration:\s*1ms\s*!important/);
    expect(block).toMatch(/animation-duration:\s*1ms\s*!important/);
  });

  // 詳細度 0 の既定にして、部品側の :focus-visible を上書きしない。
  it('キー操作のフォーカスに既定の輪郭を付ける', () => {
    expect(css).toMatch(/:where\(:focus-visible\)\s*\{[^}]*outline:\s*2px solid/);
  });
});

it('ビューワーの暗い道具帯の上では、輪郭を白にする', () => {
  expect(viewer).toMatch(/\.mdb-toolbar :focus-visible\s*\{[^}]*outline-color:\s*#fff/);
});
