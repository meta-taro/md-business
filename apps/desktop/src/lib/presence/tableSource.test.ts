import { describe, expect, it } from 'vitest';
import { sourceAfterRemote, sourceWithTable, tableOfSource } from './tableSource';
import { createTableSession } from './tableSession';

const ID1 = 'r000000000001';
const ID2 = 'r000000000002';
const head = ['#! md-business:test-spec-tsv/v1', '# タイトル: 例', '#@ rowid _id', '項目\t結果\t_id'];
const file = (...rows: string[]) => [...head, ...rows].join('\n') + '\n';
const withIds = file(`ログイン\t\t${ID1}`, `検索\t\t${ID2}`);

describe('tableSource', () => {
  it('行 ID を持つシートから、列と行を取り出す（ID 列は列に入れない）', () => {
    expect(tableOfSource(withIds)).toEqual({
      columns: ['項目', '結果'],
      table: { rowIds: [ID1, ID2], rows: [['ログイン', ''], ['検索', '']] },
    });
  });

  it('行 ID を持たないシートは分け合わない（開くたびに ID が変わり、相手と行が合わない）', () => {
    expect(tableOfSource(['#! md-business:test-spec-tsv/v1', '項目\t結果', 'ログイン\t'].join('\n'))).toBeNull();
  });

  it('届いた表で行だけを差し替え、メタ行・宣言・末尾の改行は残す', () => {
    const next = sourceWithTable(withIds, { rowIds: [ID2, ID1], rows: [['検索', 'NG'], ['ログイン', 'OK']] });
    expect(next).toBe(file(`検索\tNG\t${ID2}`, `ログイン\tOK\t${ID1}`));
  });

  it('中身が同じなら元の文字列をそのまま返す', () => {
    expect(sourceWithTable(withIds, tableOfSource(withIds)!.table)).toBe(withIds);
  });

  it('相手の直しを本文へ戻すとき、手元でまだ送っていない直しも残して相手へ送る', () => {
    const start = tableOfSource(withIds)!;
    const sentA: string[] = [];
    const sentB: string[] = [];
    const a = createTableSession(start.columns, start.table, (p) => sentA.push(p));
    const b = createTableSession(start.columns, start.table, (p) => sentB.push(p));
    // 相手（b）が 2 行目を直して送る。
    b.edit({ rowIds: [ID1, ID2], rows: [['ログイン', ''], ['検索', 'NG']] });
    // 手元（a）は 1 行目を直したが、まだ写しへ入れていない（本文だけが先に変わっている）。
    const local = file(`ログイン	OK	${ID1}`, `検索		${ID2}`);
    for (const p of sentB) a.receive(p);
    const merged = sourceAfterRemote(local, start.columns, a);
    expect(merged).toBe(file(`ログイン	OK	${ID1}`, `検索	NG	${ID2}`));
    // 手元の直しは相手へも届く。
    for (const p of sentA) b.receive(p);
    expect(b.read().rows).toEqual([['ログイン', 'OK'], ['検索', 'NG']]);
  });

  it('列の形が替わった本文には、写しを戻さない', () => {
    const start = tableOfSource(withIds)!;
    const a = createTableSession(start.columns, start.table, () => undefined);
    expect(sourceAfterRemote(withIds, ['項目'], a)).toBe(withIds);
  });
});
