// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { attachLemmaMarks, LEMMA_CLASS } from './lemmaMarkLayer';

function root(html: string): HTMLElement {
  const el = document.createElement('article');
  el.innerHTML = html;
  return el;
}

describe('attachLemmaMarks', () => {
  it('表にある語を印で包み、見出し語を持たせる', () => {
    const el = root('<p>The children ran home.</p>');
    attachLemmaMarks(el, { ran: 'run', children: 'child' }, () => {});
    const marks = [...el.querySelectorAll(`.${LEMMA_CLASS}`)];
    expect(marks.map((m) => [m.textContent, (m as HTMLElement).dataset.lemma])).toEqual([
      ['children', 'child'],
      ['ran', 'run'],
    ]);
    expect(el.textContent).toBe('The children ran home.');
    expect((marks[1] as HTMLElement).title).toBe('run');
  });

  it('押すと見出し語と本文の綴りを返す', () => {
    const el = root('<p>Ran away</p>');
    const onPick = vi.fn();
    attachLemmaMarks(el, { ran: 'run' }, onPick);
    (el.querySelector(`.${LEMMA_CLASS}`) as HTMLElement).click();
    expect(onPick).toHaveBeenCalledWith({ lemma: 'run', word: 'Ran' });
  });

  it('コード・数式の中には印を付けない', () => {
    const el = root('<p>ran <code>ran</code></p><pre>ran</pre>');
    attachLemmaMarks(el, { ran: 'run' }, () => {});
    expect(el.querySelectorAll(`.${LEMMA_CLASS}`)).toHaveLength(1);
  });

  it('外すと元の DOM に戻る', () => {
    const html = '<p>The <em>children</em> ran home.</p>';
    const el = root(html);
    const layer = attachLemmaMarks(el, { ran: 'run', children: 'child' }, () => {});
    layer.detach();
    expect(el.innerHTML).toBe(html);
    expect(el.querySelector('p')?.childNodes).toHaveLength(3);
  });

  it('表が空なら何も触らない', () => {
    const html = '<p>ran</p>';
    const el = root(html);
    attachLemmaMarks(el, {}, () => {});
    expect(el.innerHTML).toBe(html);
  });

  it('キーで押せる（印はボタンとして読まれる）', () => {
    const el = root('<p>ran</p>');
    const onPick = vi.fn();
    attachLemmaMarks(el, { ran: 'run' }, onPick);
    const mark = el.querySelector(`.${LEMMA_CLASS}`) as HTMLElement;
    expect(mark.getAttribute('role')).toBe('button');
    expect(mark.tabIndex).toBe(0);
    mark.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(onPick).toHaveBeenCalledWith({ lemma: 'run', word: 'ran' });
  });
});
