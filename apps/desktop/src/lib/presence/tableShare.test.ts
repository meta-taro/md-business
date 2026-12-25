import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { applyTableEdit, readTable, seedTable, tableKey, type SharedRows } from './tableShare';

const COLUMNS = ['項目', '結果'] as const;
const KEY = tableKey(COLUMNS);

const table = (rows: [string, string, string][]): SharedRows => ({
  rowIds: rows.map((r) => r[0]),
  rows: rows.map((r) => [r[1], r[2]]),
});

/** 2 人分の写しを、同じ表から始めて互いの書き換えを交換できるようにする。 */
function pair(initial: SharedRows) {
  const a = new Y.Doc();
  const b = new Y.Doc();
  seedTable(a, KEY, COLUMNS, initial);
  seedTable(b, KEY, COLUMNS, initial);
  const exchange = () => {
    const toB = Y.encodeStateAsUpdate(a, Y.encodeStateVector(b));
    const toA = Y.encodeStateAsUpdate(b, Y.encodeStateVector(a));
    Y.applyUpdate(b, toB);
    Y.applyUpdate(a, toA);
  };
  return { a, b, exchange };
}

const base = table([
  ['r000000000001', 'ログイン', ''],
  ['r000000000002', '検索', ''],
  ['r000000000003', '保存', ''],
]);

describe('tableShare', () => {
  it('同じ表から始めた 2 人は、揃えても行が 2 重にならない', () => {
    const { a, b, exchange } = pair(base);
    exchange();
    expect(readTable(a, KEY, COLUMNS)).toEqual(base);
    expect(readTable(b, KEY, COLUMNS)).toEqual(base);
  });

  it('別々のセルを直したら、両方の値が残る', () => {
    const { a, b, exchange } = pair(base);
    applyTableEdit(a, KEY, COLUMNS, base, table([
      ['r000000000001', 'ログイン', 'OK'],
      ['r000000000002', '検索', ''],
      ['r000000000003', '保存', ''],
    ]));
    applyTableEdit(b, KEY, COLUMNS, base, table([
      ['r000000000001', 'ログイン', ''],
      ['r000000000002', '検索', ''],
      ['r000000000003', '保存', 'NG'],
    ]));
    exchange();
    const want = table([
      ['r000000000001', 'ログイン', 'OK'],
      ['r000000000002', '検索', ''],
      ['r000000000003', '保存', 'NG'],
    ]);
    expect(readTable(a, KEY, COLUMNS)).toEqual(want);
    expect(readTable(b, KEY, COLUMNS)).toEqual(want);
  });

  it('同じセルを 2 人が直したら、どちらか一方の値だけが残る（文字を混ぜない）', () => {
    const { a, b, exchange } = pair(base);
    const edit = (value: string) =>
      table([
        ['r000000000001', value, ''],
        ['r000000000002', '検索', ''],
        ['r000000000003', '保存', ''],
      ]);
    applyTableEdit(a, KEY, COLUMNS, base, edit('ログイン画面'));
    applyTableEdit(b, KEY, COLUMNS, base, edit('サインイン'));
    exchange();
    const cell = readTable(a, KEY, COLUMNS).rows[0]?.[0];
    expect(['ログイン画面', 'サインイン']).toContain(cell);
    expect(readTable(b, KEY, COLUMNS)).toEqual(readTable(a, KEY, COLUMNS));
  });

  it('行を消した側と同じ行を直した側がぶつかったら、行は消える', () => {
    const { a, b, exchange } = pair(base);
    applyTableEdit(a, KEY, COLUMNS, base, table([
      ['r000000000001', 'ログイン', ''],
      ['r000000000003', '保存', ''],
    ]));
    applyTableEdit(b, KEY, COLUMNS, base, table([
      ['r000000000001', 'ログイン', ''],
      ['r000000000002', '検索', 'OK'],
      ['r000000000003', '保存', ''],
    ]));
    exchange();
    const want = table([
      ['r000000000001', 'ログイン', ''],
      ['r000000000003', '保存', ''],
    ]);
    expect(readTable(a, KEY, COLUMNS)).toEqual(want);
    expect(readTable(b, KEY, COLUMNS)).toEqual(want);
  });

  it('2 人が別々の場所へ足した行は、どちらも足した場所に入る', () => {
    const { a, b, exchange } = pair(base);
    applyTableEdit(a, KEY, COLUMNS, base, table([
      ['r000000000001', 'ログイン', ''],
      ['r0000000000a1', 'A の行', ''],
      ['r000000000002', '検索', ''],
      ['r000000000003', '保存', ''],
    ]));
    applyTableEdit(b, KEY, COLUMNS, base, table([
      ['r000000000001', 'ログイン', ''],
      ['r000000000002', '検索', ''],
      ['r000000000003', '保存', ''],
      ['r0000000000b1', 'B の行', ''],
    ]));
    exchange();
    expect(readTable(a, KEY, COLUMNS).rowIds).toEqual([
      'r000000000001',
      'r0000000000a1',
      'r000000000002',
      'r000000000003',
      'r0000000000b1',
    ]);
    expect(readTable(b, KEY, COLUMNS)).toEqual(readTable(a, KEY, COLUMNS));
  });

  it('行を動かしたら、相手にも同じ並びで届き、セルの値は持ったまま動く', () => {
    const { a, b, exchange } = pair(base);
    const moved = table([
      ['r000000000003', '保存', ''],
      ['r000000000001', 'ログイン', ''],
      ['r000000000002', '検索', ''],
    ]);
    applyTableEdit(a, KEY, COLUMNS, base, moved);
    expect(readTable(a, KEY, COLUMNS)).toEqual(moved);
    exchange();
    expect(readTable(b, KEY, COLUMNS)).toEqual(moved);
  });

  it('2 人が同じ行を同時に動かしても、行は 1 つにまとまる', () => {
    const { a, b, exchange } = pair(base);
    applyTableEdit(a, KEY, COLUMNS, base, table([
      ['r000000000003', '保存', ''],
      ['r000000000001', 'ログイン', ''],
      ['r000000000002', '検索', ''],
    ]));
    applyTableEdit(b, KEY, COLUMNS, base, table([
      ['r000000000001', 'ログイン', ''],
      ['r000000000003', '保存', ''],
      ['r000000000002', '検索', ''],
    ]));
    exchange();
    const ids = readTable(a, KEY, COLUMNS).rowIds;
    expect([...ids].sort()).toEqual(['r000000000001', 'r000000000002', 'r000000000003']);
    expect(readTable(b, KEY, COLUMNS)).toEqual(readTable(a, KEY, COLUMNS));
  });

  it('変えていなければ写しを書き換えない', () => {
    const doc = new Y.Doc();
    seedTable(doc, KEY, COLUMNS, base);
    let updates = 0;
    doc.on('update', () => (updates += 1));
    applyTableEdit(doc, KEY, COLUMNS, base, base);
    expect(updates).toBe(0);
  });

  it('列の形が違う相手とは、写しの置き場が分かれて混ざらない', () => {
    expect(tableKey(['項目', '結果'])).not.toBe(tableKey(['項目', '結果', '備考']));
    expect(tableKey(['項目', '結果'])).toBe(tableKey(['項目', '結果']));
  });

  it('セルの足りない行は空で埋めて読む', () => {
    const doc = new Y.Doc();
    seedTable(doc, KEY, COLUMNS, { rowIds: ['r000000000001'], rows: [['ログイン']] });
    expect(readTable(doc, KEY, COLUMNS).rows).toEqual([['ログイン', '']]);
  });
});
