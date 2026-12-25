/**
 * 同時に直している検証シートの表 1 つ分の写し（DOM 非依存）。運び方は docSession が持つ。
 *
 * 表は行とセルの形のまま写しに持つ（tableShare）。列の形ごとに置き場が分かれるので、
 * 列の形が違う相手の書き換えは、届いても手元の表には出ない。
 */

import { createDocSession, type DocSession, type DocSessionOptions } from './docSession';
import { applyTableEdit, readTable, seedTable, tableKey, type SharedRows } from './tableShare';

export interface TableSession extends DocSession {
  /** 写しから表を組み直す。ここで返した表を、次の edit の「前」として覚える。 */
  read(): SharedRows;
  /**
   * 手元で直した後の表を渡す。前は最後に read（または edit）した表。
   * 相手の書き換えを画面に出す前に直しても、比べる相手が画面と同じなので、相手のセルを古い値で消さない。
   */
  edit(next: SharedRows): void;
}

export function createTableSession(
  columns: readonly string[],
  initial: SharedRows,
  send: (payload: string) => void,
  options: DocSessionOptions = {}
): TableSession {
  const key = tableKey(columns);
  const session = createDocSession((doc) => seedTable(doc, key, columns, initial), send, options);
  let shown: SharedRows = initial;

  return {
    ...session,
    read() {
      shown = readTable(session.doc, key, columns);
      return shown;
    },
    edit(next) {
      applyTableEdit(session.doc, key, columns, shown, next);
      shown = next;
    },
  };
}
