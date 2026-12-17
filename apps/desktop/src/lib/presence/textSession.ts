/**
 * 同時に書いている Markdown 1 つ分の写しを持ち、机の荷を送り受けする（DOM 非依存）。
 *
 * 開いたときは本文を写しの最初の中身にして、相手へは「足りない分をください」だけを送る。
 * 本文そのものは送らない。同じファイルを開いた相手は同じ本文を持っているので、
 * 送ると荷が膨らむだけで、違っていれば追いつきの答えで揃う。
 *
 * 写しの書き換えはエディタ側が text へ当てる。ここはそれを荷に割って送り、
 * 届いた荷を揃えて写しへ当てるだけ。相手から来た分は送り返さない（2 人の間で回り続ける）。
 */

import * as Y from 'yjs';
import {
  answerSync,
  createTextAssembler,
  MAX_TEXT_PAYLOAD_BYTES,
  requestSync,
  seedText,
  splitTextUpdate,
  TEXT_KEY,
} from './textShare';

/** 相手から届いた書き換えに付ける印。これの付いた書き換えは送らない。 */
export const REMOTE_ORIGIN = Symbol('remote');

export interface TextSessionOptions {
  /** 荷 1 つの上限（バイト）。文書名と部屋の長さで決まる（deskLine の inkPayloadBudget）。 */
  limit?: number;
}

export interface TextSession {
  readonly doc: Y.Doc;
  readonly text: Y.Text;
  /** 相手から届いた荷を 1 つ渡す。書き換えでも追いつきの頼みでもないものは捨てる。 */
  receive(payload: string): void;
  /** 相手の書き換えが写しに当たったら知らせる。戻り値でやめる。 */
  onRemote(listener: () => void): () => void;
  dispose(): void;
}

export function createTextSession(
  initial: string,
  send: (payload: string) => void,
  options: TextSessionOptions = {}
): TextSession {
  const limit = options.limit ?? MAX_TEXT_PAYLOAD_BYTES;
  const doc = new Y.Doc();
  const text = doc.getText(TEXT_KEY);
  const assembler = createTextAssembler();
  const listeners = new Set<() => void>();
  // 荷の id は書き手の番号＋通し番号。相手の待ち合わせで別の書き換えと混ざらないように。
  const prefix = doc.clientID.toString(36);
  let seq = 0;
  let disposed = false;

  const nextId = (): string => `${prefix}-${(seq++).toString(36)}`;
  const sendAll = (payloads: readonly string[]): void => {
    for (const payload of payloads) send(payload);
  };

  // 最初の中身は送らない（相手も同じ本文から始める）。送る係を付ける前に入れる。
  seedText(doc, initial);

  const onUpdate = (update: Uint8Array, origin: unknown): void => {
    if (disposed || origin === REMOTE_ORIGIN) return;
    sendAll(splitTextUpdate(update, nextId(), limit));
  };
  doc.on('update', onUpdate);

  send(requestSync(doc, limit));

  function receive(payload: string): void {
    if (disposed) return;
    if (isSyncRequest(payload)) {
      sendAll(answerSync(doc, payload, nextId(), limit));
      return;
    }
    const update = assembler.push(payload);
    if (update === null) return;
    try {
      Y.applyUpdate(doc, update, REMOTE_ORIGIN);
    } catch {
      // 揃っても読めない更新は当てない。写しは前のまま残る。
      return;
    }
    for (const listener of listeners) listener();
  }

  return {
    doc,
    text,
    receive,
    onRemote(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose() {
      disposed = true;
      doc.off('update', onUpdate);
      listeners.clear();
    },
  };
}

/** 追いつきの頼みか。中身の検査は answerSync が持つので、ここは種類だけ見る。 */
function isSyncRequest(payload: string): boolean {
  try {
    const value: unknown = JSON.parse(payload);
    return typeof value === 'object' && value !== null && (value as Record<string, unknown>)['t'] === 's';
  } catch {
    return false;
  }
}
