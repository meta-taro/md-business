/**
 * エディタ（CodeMirror）と同時編集の写し（Y.Text）を両向きに揃える。
 *
 * - エディタで変わった分は、同じ位置の書き換えとして写しへ当てる。
 * - 写しが相手の書き換えで変わったら、その差分だけをエディタへ当てる。
 *
 * 自分が写しへ当てた分は写しからまた知らせが来るので、印（origin）で見分けて捨てる。
 * 相手の分をエディタへ当てた取引にも印（annotation）を付け、写しへ戻さない。
 * どちらかが抜けると、1 文字打つたびに 2 人の間で同じ書き換えが回り続ける。
 *
 * 付ける時点でエディタと写しの中身は同じであること（違うなら先に揃える）。
 */

import { Annotation, type ChangeSpec, type Extension } from '@codemirror/state';
import { ViewPlugin, type EditorView, type ViewUpdate } from '@codemirror/view';
import type * as Y from 'yjs';

/** 写しから来た書き換えに付ける印。これの付いた取引は写しへ戻さない。 */
const fromText = Annotation.define<boolean>();

export function yTextSync(text: Y.Text): Extension {
  return ViewPlugin.define((view: EditorView) => {
    // 自分が写しへ当てた分を見分ける印。席ごとに別の値にする。
    const origin = {};

    const observer = (event: Y.YTextEvent, transaction: Y.Transaction): void => {
      if (transaction.origin === origin) return;
      const changes: ChangeSpec[] = [];
      let pos = 0;
      for (const op of event.delta) {
        if (op.retain !== undefined) {
          pos += op.retain;
        } else if (op.delete !== undefined) {
          changes.push({ from: pos, to: pos + op.delete });
          pos += op.delete;
        } else if (typeof op.insert === 'string') {
          // 差し込みは元の位置を進めない（位置はどれも書き換え前の文書で数える）。
          changes.push({ from: pos, insert: op.insert });
        }
      }
      if (changes.length === 0) return;
      view.dispatch({ changes, annotations: fromText.of(true) });
    };
    text.observe(observer);

    return {
      update(update: ViewUpdate): void {
        if (!update.docChanged) return;
        const doc = text.doc;
        if (doc === null) return;
        doc.transact(() => {
          for (const tr of update.transactions) {
            if (!tr.docChanged || tr.annotation(fromText)) continue;
            // 前から順に当てるので、手前で増減した分だけ後ろの位置をずらす。
            let shift = 0;
            tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
              const at = fromA + shift;
              if (toA > fromA) text.delete(at, toA - fromA);
              if (inserted.length > 0) text.insert(at, inserted.toString());
              shift += inserted.length - (toA - fromA);
            });
          }
        }, origin);
      },
      destroy(): void {
        text.unobserve(observer);
      },
    };
  });
}
