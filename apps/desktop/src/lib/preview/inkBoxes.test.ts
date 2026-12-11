// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { collectParagraphBoxes } from './inkBoxes';

describe('collectParagraphBoxes', () => {
  function place(el: Element, left: number, top: number, width: number, height: number): void {
    el.getBoundingClientRect = () =>
      ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top }) as DOMRect;
  }

  function page(html: string): HTMLElement {
    const fit = document.createElement('div');
    fit.innerHTML = html;
    place(fit, 100, 50, 640, 900);
    return fit;
  }

  it('段落の箱を組み幅を 1 とした値で集め、直前の見出しの id を付ける', () => {
    const fit = page('<p>前書き</p><h2 id="dai-1-shou">第1章</h2><p>本文です。</p>');
    const [lead, heading, body] = Array.from(fit.children);
    place(lead!, 100, 50, 640, 32);
    place(heading!, 100, 114, 640, 48);
    place(body!, 164, 178, 320, 64);
    const [boxes] = collectParagraphBoxes([fit]);
    expect(boxes).toEqual([
      { text: '前書き', left: 0, top: 0, width: 1, height: 0.05 },
      { heading: 'dai-1-shou', text: '第1章', left: 0, top: 0.1, width: 1, height: 0.075 },
      { heading: 'dai-1-shou', text: '本文です。', left: 0.1, top: 0.2, width: 0.5, height: 0.1 },
    ]);
  });

  it('見出しは次のページへ引き継ぐ', () => {
    const one = page('<h2 id="a">A</h2>');
    const two = page('<p>続き</p>');
    expect(collectParagraphBoxes([one, two])[1]![0]!.heading).toBe('a');
  });

  it('中に段落を持つ箇条書きは、内側の段落だけを数える', () => {
    const fit = page('<ul><li><p>項目</p></li></ul>');
    expect(collectParagraphBoxes([fit])[0]!.map((b) => b.text)).toEqual(['項目']);
  });

  it('文字の無い段落は数えない', () => {
    const fit = page('<p>  </p><p>ある</p>');
    expect(collectParagraphBoxes([fit])[0]!.map((b) => b.text)).toEqual(['ある']);
  });
});
