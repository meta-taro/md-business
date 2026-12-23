import { describe, expect, it } from 'vitest';
import { lemmaMarks } from '../src/index.js';

describe('lemmaMarks', () => {
  it('表にある語の位置と見出し語を、本文の順に返す', () => {
    const table = { ran: 'run', children: 'child' };
    expect(lemmaMarks('The children ran home.', table)).toEqual([
      { start: 4, end: 12, word: 'children', lemma: 'child' },
      { start: 13, end: 16, word: 'ran', lemma: 'run' },
    ]);
  });

  it('大文字小文字を問わずに引き、本文の綴りはそのまま返す', () => {
    expect(lemmaMarks('Ran. RAN.', { ran: 'run' })).toEqual([
      { start: 0, end: 3, word: 'Ran', lemma: 'run' },
      { start: 5, end: 8, word: 'RAN', lemma: 'run' },
    ]);
  });

  it('語の途中には印を付けない', () => {
    expect(lemmaMarks('rant errand', { ran: 'run' })).toEqual([]);
  });

  it('表に無い語・日本語は飛ばす', () => {
    expect(lemmaMarks('走った ran away', { ran: 'run' })).toEqual([
      { start: 4, end: 7, word: 'ran', lemma: 'run' },
    ]);
  });

  it('アポストロフィやハイフンを含む語も 1 語として引く', () => {
    expect(lemmaMarks("well-known isn't", { 'well-known': 'well-known', "isn't": 'be' })).toEqual([
      { start: 0, end: 10, word: 'well-known', lemma: 'well-known' },
      { start: 11, end: 16, word: "isn't", lemma: 'be' },
    ]);
  });

  it('表のキーが大文字でも引ける。見出し語が空の行は無視する', () => {
    expect(lemmaMarks('Went gone', { Went: 'go', gone: '' })).toEqual([
      { start: 0, end: 4, word: 'Went', lemma: 'go' },
    ]);
  });

  it('Object の組み込み名には反応しない', () => {
    expect(lemmaMarks('constructor toString', {})).toEqual([]);
  });
});
