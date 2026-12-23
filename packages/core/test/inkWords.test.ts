import { describe, expect, it } from 'vitest';
import { inkNoteWords, type InkStroke } from '../src/index.js';

function stroke(note?: string): InkStroke {
  return { id: 's', anchor: { text: 'p' }, paths: ['M 0 0 L 1 1'], ...(note === undefined ? {} : { note }) };
}

describe('inkNoteWords', () => {
  it('注記の英単語を、出てきた順に拾う', () => {
    expect(inkNoteWords([stroke('ここは take over の意味'), stroke('see also: handover')])).toEqual([
      'take',
      'over',
      'see',
      'also',
      'handover',
    ]);
  });

  it('同じ語は大文字小文字をまたいで 1 つにし、最初に書かれた形を残す', () => {
    expect(inkNoteWords([stroke('Run run RUN'), stroke('run')])).toEqual(['Run']);
  });

  it('語の中のアポストロフィとハイフンは語の一部として残す', () => {
    expect(inkNoteWords([stroke("don't well-known 'quoted'")])).toEqual(["don't", 'well-known', 'quoted']);
  });

  it('1 文字・数字・日本語だけの注記からは拾わない', () => {
    expect(inkNoteWords([stroke('a I 2026 第3章'), stroke('メモ')])).toEqual([]);
  });

  it('注記の無い線は飛ばす', () => {
    expect(inkNoteWords([stroke(), stroke('word')])).toEqual(['word']);
  });

  it('全角の英字は拾わない（単語帳へ送る形を半角に限る）', () => {
    expect(inkNoteWords([stroke('ｗｏｒｄ word')])).toEqual(['word']);
  });
});
