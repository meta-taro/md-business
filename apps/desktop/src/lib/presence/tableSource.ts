/**
 * 検証シートの本文と、分け合う表の写しのあいだの変換（DOM 非依存）。
 *
 * 写しに載せるのは行とセルだけ。メタ行・宣言・注記は手元の本文のものを残す
 * （列の形が同じ相手とだけ分け合うので、行を差し替えれば本文として成り立つ）。
 */
import {
  hasRowIdColumn,
  parseTsv,
  serializeTsv,
  withRowIds,
  withoutRowIds,
} from '@md-business/schema-test-spec-tsv';
import { preserveTrailingEol } from '../tsv/gridEol';
import type { TableSession } from './tableSession';
import type { SharedRows } from './tableShare';

export interface SourceTable {
  /** ID 列を除いた列名。写しの置き場はこの並びで分かれる。 */
  columns: string[];
  table: SharedRows;
}

/**
 * 本文から分け合う表を取り出す。行 ID の列を持たないシートは null。
 * ID 列の無いシートは読むたびに ID を振り直すので、相手とも前回の自分とも行が合わない。
 */
export function tableOfSource(source: string): SourceTable | null {
  const parsed = parseTsv(source);
  if (!hasRowIdColumn(parsed)) return null;
  const doc = withRowIds(parsed);
  return { columns: doc.columns.map((c) => c.name), table: { rowIds: doc.rowIds, rows: doc.rows } };
}

/** 本文の行を、写しから組み直した表で差し替える。 */
export function sourceWithTable(source: string, table: SharedRows): string {
  const doc = withRowIds(parseTsv(source));
  return preserveTrailingEol(
    serializeTsv(withoutRowIds({ ...doc, rowIds: table.rowIds, rows: table.rows.map((r) => [...r]) })),
    source,
  );
}

const sameColumns = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((name, i) => name === b[i]);

/**
 * 相手の書き換えが写しに入ったあと、本文をそれに合わせる。
 *
 * 本文には、まだ写しへ入れていない手元の直しがあることがある（入力の間引きを待っている間など）。
 * 先にそれを写しへ入れてから読み直す。逆にすると、写しの表で行を差し替えたときに手元の直しが消える。
 * 列の形が替わった本文は別の置き場の表なので、何もしない。
 */
export function sourceAfterRemote(
  source: string,
  columns: readonly string[],
  session: Pick<TableSession, 'edit' | 'read'>,
): string {
  const local = tableOfSource(source);
  if (local === null || !sameColumns(local.columns, columns)) return source;
  session.edit(local.table);
  return sourceWithTable(source, session.read());
}
