import { writeInk, type InkStroke } from '@md-business/core';
import { describe, expect, it } from 'vitest';
import { noteWordPicks } from './noteWordPicks';

const AT = '2026-12-24T00:00:00.000Z';

function stroke(id: string, note?: string): InkStroke {
  return { id, anchor: { text: 'p' }, paths: ['M 0 0 L 1 1'], ...(note === undefined ? {} : { note }) };
}

describe('noteWordPicks', () => {
  it('本文に残した書き込みの注記から、英単語を 1 語 1 行で返す', () => {
    const source = writeInk('# T\n\nbody\n', [stroke('a', 'take over'), stroke('b', 'Take と handover')]);
    expect(noteWordPicks(source, 'notes/a.md', AT).map((l) => JSON.parse(l))).toEqual([
      { word: 'take', from: 'note', doc: 'notes/a.md', at: AT },
      { word: 'over', from: 'note', doc: 'notes/a.md', at: AT },
      { word: 'handover', from: 'note', doc: 'notes/a.md', at: AT },
    ]);
  });

  it('書き込みや注記が無ければ空', () => {
    expect(noteWordPicks('# T\n\nbody\n', 'a.md', AT)).toEqual([]);
    expect(noteWordPicks(writeInk('body\n', [stroke('a')]), 'a.md', AT)).toEqual([]);
  });

  it('どの行も改行を含まない 1 行の JSON', () => {
    const source = writeInk('body\n', [stroke('a', 'line\nbreak')]);
    for (const line of noteWordPicks(source, 'a\nb.md', AT)) expect(line).not.toMatch(/[\r\n]/);
  });
});
