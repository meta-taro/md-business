/**
 * 本文に残した書き込みの注記から英単語を拾い、単語帳（辞典側）へ渡す行にする。
 *
 * 渡し先は語の印を押したときと同じ `.md-business/lemma-picks.jsonl`。
 * 注記から拾った語は見出し語を持たないので `from: "note"` で見分ける（変化形をまとめるのは辞典側）。
 */
import { inkNoteWords, splitInk } from '@md-business/core';

export function noteWordPicks(source: string, docRelPath: string, at: string): string[] {
  const words = inkNoteWords(splitInk(source).strokes);
  return words.map((word) => JSON.stringify({ word, from: 'note', doc: docRelPath, at }));
}
