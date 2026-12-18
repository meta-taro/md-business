/**
 * 検証シートの表を同時に直すときの写し（DOM 非依存）。
 *
 * 表からの書き換えは本文全体の差し替えとして届くので、Markdown と同じく文字の写しに当てると、
 * 2 人が別の行を直しただけで行が混ざる。そこで表は行とセルの形のまま写しに持つ。
 *   - 行の並び: 行 ID の配列
 *   - 行ごとのセル: 行 ID ごとの「列名 → 値」
 * 同じセルを 2 人が直したら、どちらか一方の値だけが残る（文字を混ぜない）。
 * 行を消した側と、その行を直した側がぶつかったら、行は消える。
 */

import * as Y from 'yjs';
import { seedClientId } from './textShare';

/** 写しに載せる表。行 ID と、列の並びに合わせたセルの値。 */
export interface SharedRows {
  rowIds: readonly string[];
  rows: readonly (readonly string[])[];
}

/**
 * 写しの置き場の名前。列の形ごとに分ける。
 * 列の形が違う相手と同じ置き場を使うと、列名の合わないセルが黙って空になる。
 */
export function tableKey(columns: readonly string[]): string {
  return `table:${JSON.stringify(columns)}`;
}

const orderOf = (doc: Y.Doc, key: string): Y.Array<string> => doc.getArray<string>(`${key}/order`);
const cellsOf = (doc: Y.Doc, key: string): Y.Map<Y.Map<string>> => doc.getMap<Y.Map<string>>(`${key}/rows`);

function fillRow(row: Y.Map<string>, columns: readonly string[], cells: readonly string[]): void {
  columns.forEach((column, i) => row.set(column, cells[i] ?? ''));
}

/**
 * ファイルから読んだ表を、写しの最初の状態として入れる。
 * Markdown と同じく書き手の番号を中身から決め、同じ表を開いた 2 人の写しが揃えても 2 重にならないようにする。
 */
export function seedTable(doc: Y.Doc, key: string, columns: readonly string[], table: SharedRows): void {
  const seed = new Y.Doc();
  seed.clientID = seedClientId(JSON.stringify([key, table.rowIds, table.rows]));
  seed.transact(() => {
    const cells = cellsOf(seed, key);
    table.rowIds.forEach((id, i) => {
      const row = new Y.Map<string>();
      cells.set(id, row);
      fillRow(row, columns, table.rows[i] ?? []);
    });
    orderOf(seed, key).insert(0, [...table.rowIds]);
  });
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(seed));
  seed.destroy();
}

/**
 * 写しから表を組み直す。
 * 2 人が同じ行を同時に動かすと並びに同じ ID が 2 つ入るので、先に出た方だけを取る。
 * 消された行の ID が並びに残っていても、セルが無ければ出さない。
 */
export function readTable(doc: Y.Doc, key: string, columns: readonly string[]): SharedRows {
  const cells = cellsOf(doc, key);
  const seen = new Set<string>();
  const rowIds: string[] = [];
  const rows: string[][] = [];
  for (const id of orderOf(doc, key).toArray()) {
    if (seen.has(id)) continue;
    const row = cells.get(id);
    if (!row) continue;
    seen.add(id);
    rowIds.push(id);
    rows.push(columns.map((column) => row.get(column) ?? ''));
  }
  return { rowIds, rows };
}

/**
 * 並べ替えで動かさずに済む行。新しい並びのうち、写しでの位置が増えていく最長の並び（LIS）。
 * これ以外を抜いて差し直せば、動かす行の数が一番少なくなる。
 */
function rowsToKeep(current: readonly string[], next: readonly string[]): Set<string> {
  const position = new Map<string, number>();
  current.forEach((id, i) => {
    if (!position.has(id)) position.set(id, i);
  });
  const ids = next.filter((id) => position.has(id));
  // tails[k] = 長さ k+1 の増加列の末尾になれる ids の添字。prev で列をたどり直す。
  const tails: number[] = [];
  const prev: number[] = new Array<number>(ids.length).fill(-1);
  ids.forEach((id, i) => {
    const p = position.get(id) as number;
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((position.get(ids[tails[mid] as number] as string) as number) < p) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[i] = tails[lo - 1] as number;
    tails[lo] = i;
  });
  const keep = new Set<string>();
  for (let i = tails.length > 0 ? (tails[tails.length - 1] as number) : -1; i >= 0; i = prev[i] as number) {
    keep.add(ids[i] as string);
  }
  return keep;
}

const sameTable = (a: SharedRows, b: SharedRows): boolean =>
  a.rowIds.length === b.rowIds.length &&
  a.rowIds.every((id, i) => id === b.rowIds[i]) &&
  a.rows.every((cells, i) => {
    const other = b.rows[i] ?? [];
    return cells.length === other.length && cells.every((value, j) => value === other[j]);
  });

/**
 * 手元で表を直した分（前 → 後）を、写しへの書き換えにする。
 * セルは前と違う所だけ書く。前の値と比べるのは、相手が先に直したセルを、手元の古い値で上書きしないため。
 */
export function applyTableEdit(
  doc: Y.Doc,
  key: string,
  columns: readonly string[],
  before: SharedRows,
  after: SharedRows,
): void {
  if (sameTable(before, after)) return;
  const order = orderOf(doc, key);
  const cells = cellsOf(doc, key);
  const beforeCells = new Map(before.rowIds.map((id, i) => [id, before.rows[i] ?? []]));
  const afterIds = new Set(after.rowIds);

  doc.transact(() => {
    // セル。
    after.rowIds.forEach((id, i) => {
      const next = after.rows[i] ?? [];
      const row = cells.get(id);
      if (!row) {
        const fresh = new Y.Map<string>();
        cells.set(id, fresh);
        fillRow(fresh, columns, next);
        return;
      }
      const prev = beforeCells.get(id);
      columns.forEach((column, j) => {
        const value = next[j] ?? '';
        const was = prev ? (prev[j] ?? '') : row.get(column);
        if (value !== was) row.set(column, value);
      });
    });

    // 消した行。
    for (const id of before.rowIds) if (!afterIds.has(id)) cells.delete(id);

    // 並び。動かす行・消した行・重なった ID を抜き、足りない行を前の行の後ろへ差す。
    const current = order.toArray();
    const keep = rowsToKeep(current, after.rowIds);
    for (let i = current.length - 1; i >= 0; i -= 1) {
      const id = current[i] as string;
      const first = current.indexOf(id) === i;
      const drop = !first || (afterIds.has(id) && !keep.has(id)) || (!afterIds.has(id) && beforeCells.has(id));
      if (drop) order.delete(i, 1);
    }
    after.rowIds.forEach((id, i) => {
      if (keep.has(id)) return;
      const ids = order.toArray();
      const previous = i > 0 ? ids.indexOf(after.rowIds[i - 1] as string) : -1;
      order.insert(previous + 1, [id]);
    });
  });
}
