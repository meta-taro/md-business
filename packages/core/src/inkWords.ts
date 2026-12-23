/**
 * 辞典とのつなぎ — 注記から英単語を拾う口と、本文の語に見出し語の印を付ける口。
 * -----------------------------------------------------------------------------
 * 変化形をまとめるのは辞典側の仕事なので、ここでは英語の処理をしない。
 * 拾う側は書かれた形のまま返し、印を付ける側は辞典が渡した表を引くだけにする。
 */

import type { InkStroke } from './ink.js';

/** 半角英字で始まり英字で終わる 2 文字以上の語。語の中のアポストロフィとハイフンは語の一部。 */
const WORD = /[A-Za-z](?:[A-Za-z'-]*[A-Za-z])?/g;

/** 注記の英単語を出てきた順に返す。大文字小文字だけ違う語は 1 つにし、最初の形を残す。 */
export function inkNoteWords(strokes: readonly InkStroke[]): string[] {
  const seen = new Set<string>();
  const words: string[] = [];
  for (const stroke of strokes) {
    for (const word of stroke.note?.match(WORD) ?? []) {
      const key = word.toLowerCase();
      if (word.length < 2 || seen.has(key)) continue;
      seen.add(key);
      words.push(word);
    }
  }
  return words;
}

/** 読む画面で語に付ける印。`start`〜`end` は本文の文字位置（end は含まない）。 */
export interface LemmaMark {
  start: number;
  end: number;
  word: string;
  lemma: string;
}

/**
 * 辞典側から受け取った「語 → 見出し語」の表で、本文の語に印を付ける。
 * 表は変化形までまとめてある前提なので、ここでは英語の処理をせず、小文字にして引くだけ。
 */
export function lemmaMarks(text: string, table: Readonly<Record<string, string>>): LemmaMark[] {
  const lookup = new Map<string, string>();
  for (const [word, lemma] of Object.entries(table)) {
    if (lemma) lookup.set(word.toLowerCase(), lemma);
  }
  const marks: LemmaMark[] = [];
  for (const m of text.matchAll(WORD)) {
    const lemma = lookup.get(m[0].toLowerCase());
    if (lemma === undefined) continue;
    marks.push({ start: m.index, end: m.index + m[0].length, word: m[0], lemma });
  }
  return marks;
}
