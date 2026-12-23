/**
 * 書き込みの注記から英単語を拾う — 単語帳へ送るための純粋な層。
 * -----------------------------------------------------------------------------
 * 変化形をまとめるのは辞典側の仕事なので、ここでは書かれた形のまま拾う。
 * 見出し語との結び付けも持たない（送った先で引く）。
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
