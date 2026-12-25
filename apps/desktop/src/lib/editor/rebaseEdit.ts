/**
 * 外（AI の書き込みなど）でファイルが書き換わったとき、手元の未保存の書き換えを残したまま
 * 外の書き換えだけを足す（DOM 非依存）。
 *
 * 同時編集の間は、相手の書き換えが届くたびに手元が未保存になる。そこで外の書き込みを
 * 「競合」として止めると、AI が書いた分がいつまでも相手へ届かない。外の書き換えも
 * 手元の書き換えも 1 区間にまとめ（{@link diffEdit}）、重ならなければ両方を残す。
 * 重なったら、どちらを残すかは決められないので null を返す（呼び出し側で競合として見せる）。
 */

import { diffEdit } from './textDiff';

/**
 * @param base 最後にディスクと揃っていた中身（外も手元も、ここから書き換えた）。
 * @param current 手元の今の中身。
 * @param theirs 外が書いた中身。
 * @returns 両方を足した中身。重なって決められなければ null。
 */
export function rebaseEdit(base: string, current: string, theirs: string): string | null {
  if (theirs === base || theirs === current) return current;
  const mine = diffEdit(base, current);
  const outer = diffEdit(base, theirs);
  if (mine === null || outer === null) return theirs;

  // 外の書き換えが手元より前（同じ位置への差し込みも含む）なら、位置は変わらない。
  if (outer.to <= mine.from) {
    return current.slice(0, outer.from) + outer.insert + current.slice(outer.to);
  }
  // 後ろなら、手元で増減した分だけずらす。
  if (outer.from >= mine.to) {
    const shift = mine.insert.length - (mine.to - mine.from);
    return current.slice(0, outer.from + shift) + outer.insert + current.slice(outer.to + shift);
  }
  return null;
}
