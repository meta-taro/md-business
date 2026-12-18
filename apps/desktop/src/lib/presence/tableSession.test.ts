import { describe, expect, it } from 'vitest';
import { createTableSession, type TableSession } from './tableSession';
import type { SharedRows } from './tableShare';

const COLUMNS = ['項目', '結果'];

const table = (rows: [string, string, string][]): SharedRows => ({
  rowIds: rows.map((r) => r[0]),
  rows: rows.map((r) => [r[1], r[2]]),
});

const base = table([
  ['r000000000001', 'ログイン', ''],
  ['r000000000002', '検索', ''],
]);

/** 机の代わり。送った荷を溜め、flush で相手全員へ配る（自分には返さない）。 */
function desk() {
  const members: { session: TableSession; outbox: string[] }[] = [];
  return {
    join(initial: SharedRows, columns: readonly string[] = COLUMNS) {
      const outbox: string[] = [];
      const session = createTableSession(columns, initial, (payload) => outbox.push(payload));
      members.push({ session, outbox });
      return { session, outbox };
    },
    flush() {
      for (let round = 0; round < 10; round += 1) {
        let moved = false;
        for (const from of members) {
          const payloads = from.outbox.splice(0);
          for (const payload of payloads) {
            moved = true;
            for (const to of members) if (to !== from) to.session.receive(payload);
          }
        }
        if (!moved) return;
      }
    },
  };
}

describe('createTableSession', () => {
  it('開いた表が写しの最初の中身になり、開いたときは追いつきの頼みだけを送る', () => {
    const d = desk();
    const { session, outbox } = d.join(base);
    expect(session.read()).toEqual(base);
    expect(outbox).toHaveLength(1);
    expect(JSON.parse(outbox[0] as string).t).toBe('s');
  });

  it('2 人が別々のセルを直したら、両方に揃う', () => {
    const d = desk();
    const a = d.join(base);
    const b = d.join(base);
    d.flush();
    a.session.read();
    b.session.read();

    a.session.edit(table([
      ['r000000000001', 'ログイン', 'OK'],
      ['r000000000002', '検索', ''],
    ]));
    b.session.edit(table([
      ['r000000000001', 'ログイン', ''],
      ['r000000000002', '検索', 'NG'],
    ]));
    d.flush();

    const want = table([
      ['r000000000001', 'ログイン', 'OK'],
      ['r000000000002', '検索', 'NG'],
    ]);
    expect(a.session.read()).toEqual(want);
    expect(b.session.read()).toEqual(want);
  });

  it('相手の書き換えを画面へ出す前に手元で直しても、相手のセルを古い値で消さない', () => {
    const d = desk();
    const a = d.join(base);
    const b = d.join(base);
    d.flush();
    a.session.read();
    b.session.read();

    a.session.edit(table([
      ['r000000000001', 'ログイン', 'OK'],
      ['r000000000002', '検索', ''],
    ]));
    d.flush();
    // b はまだ read していない（画面は古いまま）で、別のセルを直す。
    b.session.edit(table([
      ['r000000000001', 'ログイン', ''],
      ['r000000000002', '検索', 'NG'],
    ]));
    expect(b.session.read().rows).toEqual([
      ['ログイン', 'OK'],
      ['検索', 'NG'],
    ]);
  });

  it('後から開いた人は、先に直された分に追いつく', () => {
    const d = desk();
    const a = d.join(base);
    d.flush();
    a.session.read();
    a.session.edit(table([
      ['r000000000001', 'ログイン', 'OK'],
      ['r000000000002', '検索', ''],
    ]));
    d.flush();
    const b = d.join(base);
    d.flush();
    expect(b.session.read().rows[0]).toEqual(['ログイン', 'OK']);
  });

  it('相手の書き換えが当たったら知らせる。自分の書き換えでは知らせない', () => {
    const d = desk();
    const a = d.join(base);
    const b = d.join(base);
    d.flush();
    let heard = 0;
    b.session.onRemote(() => {
      heard += 1;
    });
    b.session.read();
    b.session.edit(table([
      ['r000000000001', 'b', ''],
      ['r000000000002', '検索', ''],
    ]));
    expect(heard).toBe(0);
    a.session.read();
    a.session.edit(table([
      ['r000000000001', 'ログイン', ''],
      ['r000000000002', 'a', ''],
    ]));
    d.flush();
    expect(heard).toBeGreaterThan(0);
  });

  it('列の形が違う相手の書き換えは、表に混ざらない', () => {
    const d = desk();
    const a = d.join(base);
    const b = d.join({ rowIds: base.rowIds, rows: [['ログイン', '', ''], ['検索', '', '']] }, ['項目', '結果', '備考']);
    d.flush();
    b.session.read();
    b.session.edit({ rowIds: base.rowIds, rows: [['ログイン', 'OK', 'メモ'], ['検索', '', '']] });
    d.flush();
    expect(a.session.read()).toEqual(base);
  });
});
