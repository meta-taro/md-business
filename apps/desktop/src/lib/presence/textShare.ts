/**
 * 同じ Markdown を同時に書くときの書き換えを、割符の机で相手へ流す荷に割る・届いた荷から書き換えに戻す（DOM 非依存）。
 *
 * 書き換えそのものは Yjs の更新（バイト列）で、2 人が同時に書いてもどちらの分も残る形に合わせるのは Yjs が持つ。
 * ここが持つのは運び方だけ。机の荷は 1 つ 1 KB までなので、更新を base64 にして割り、番号を振って送る。
 * 受け手は同じ id の荷が全部揃ったときだけ当てる。1 つでも欠けた更新は当てない（半端に当てると壊れる）。
 */

import * as Y from 'yjs';

/** 文書の本文を持つ Yjs の欄の名前。 */
export const TEXT_KEY = 'body';

/** 机が運ぶ荷の上限（バイト）。行全体の 1 KB から、外箱の欄の分を引いた値。 */
export const MAX_TEXT_PAYLOAD_BYTES = 900;
/** 1 つの更新を割ってよい数の上限。これを超える更新は受け取らない（相手が大きな貼り付けをしても膨らまない）。 */
const MAX_PARTS = 2000;
/** 揃うのを待つ更新の数の上限。超えたら古いものから捨てる（欠けた荷を待ち続けない）。 */
const MAX_PENDING = 32;
const MAX_ID_LENGTH = 64;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

export interface TextPart {
  t: 'u';
  /** 更新ごとの名前。同じ更新を割った荷は同じ id を持つ。 */
  id: string;
  /** 何番目の荷か（0 から）。 */
  i: number;
  /** 全部でいくつに割ったか。 */
  n: number;
  /** 更新の base64 の一部。 */
  d: string;
}

const byteLength = (text: string): number => new TextEncoder().encode(text).length;
/** 机の行の文字列欄に埋めたときの長さ（引用符や \ を逃がした後）。 */
const escapedLength = (text: string): number => byteLength(JSON.stringify(text)) - 2;

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(text: string): Uint8Array | null {
  if (!BASE64.test(text) || text.length % 4 !== 0) return null;
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_PARTS;

/** 荷を読む。形が合わなければ null。 */
export function decodeTextPayload(payload: string): TextPart | null {
  let value: unknown;
  try {
    value = JSON.parse(payload);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const { t, id, i, n, d } = value as Record<string, unknown>;
  if (t !== 'u') return null;
  if (typeof id !== 'string' || id === '' || id.length > MAX_ID_LENGTH) return null;
  if (!isCount(i) || !isCount(n) || n === 0 || i >= n) return null;
  if (typeof d !== 'string' || !BASE64.test(d)) return null;
  return { t, id, i, n, d };
}

/**
 * 更新を上限に収まる荷に割る。base64 は 4 文字ごとに切っても繋げれば元に戻るので、4 文字単位で割る。
 * 割る数を先に決めないと荷の頭（"n":…）の長さが決まらないので、頭は数の桁が最大のときで見積もる。
 */
export function splitTextUpdate(update: Uint8Array, id: string, limit = MAX_TEXT_PAYLOAD_BYTES): string[] {
  const data = toBase64(update);
  const widest = String(MAX_PARTS);
  const head = escapedLength(JSON.stringify({ t: 'u', id, i: Number(widest), n: Number(widest), d: '' }));
  const room = Math.floor((limit - head) / 4) * 4;
  if (room <= 0) return [];
  const count = Math.max(1, Math.ceil(data.length / room));
  if (count > MAX_PARTS) return [];
  const out: string[] = [];
  for (let i = 0; i < count; i += 1) {
    out.push(JSON.stringify({ t: 'u', id, i, n: count, d: data.slice(i * room, (i + 1) * room) }));
  }
  return out;
}

export interface TextAssembler {
  /** 荷を 1 つ受け取る。それで更新が揃えば、その更新を返す。 */
  push(payload: string): Uint8Array | null;
}

export function createTextAssembler(): TextAssembler {
  // 揃うのを待っている更新。Map は入れた順を保つので、先頭が一番古い。
  const pending = new Map<string, { n: number; parts: (string | undefined)[]; have: number }>();

  return {
    push(payload) {
      const part = decodeTextPayload(payload);
      if (!part) return null;
      let entry = pending.get(part.id);
      // 数の合わない荷は別の更新とみなし、待っていた分は捨てる。
      if (entry && entry.n !== part.n) {
        pending.delete(part.id);
        entry = undefined;
      }
      if (!entry) {
        entry = { n: part.n, parts: new Array<string | undefined>(part.n), have: 0 };
        pending.set(part.id, entry);
        while (pending.size > MAX_PENDING) pending.delete(pending.keys().next().value as string);
      }
      if (entry.parts[part.i] === undefined) {
        entry.parts[part.i] = part.d;
        entry.have += 1;
      }
      if (entry.have < entry.n) return null;
      pending.delete(part.id);
      return fromBase64(entry.parts.join(''));
    },
  };
}

/**
 * ファイルから読んだ本文を、文書の最初の状態として入れる。
 * 2 人が同じファイルを開くと、どちらも同じ本文から始める。それぞれが自分の名前で入れると、
 * 揃えたときに同じ本文が 2 つ並ぶ。そこで書き手の番号を本文から決め、同じ本文なら同じ書き換えになるようにする。
 * Yjs は番号と順番が同じ書き換えを 1 つとして扱うので、本文は 1 つのまま残る。
 */
export function seedText(doc: Y.Doc, text: string): void {
  const seed = new Y.Doc();
  seed.clientID = seedClientId(text);
  seed.getText(TEXT_KEY).insert(0, text);
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(seed));
  seed.destroy();
}

/** 本文から書き手の番号を決める（FNV-1a）。0 は避ける。 */
export function seedClientId(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash === 0 ? 1 : hash;
}

/**
 * 後から開いた人が、手元にある分を伝えて足りない分を頼む荷。
 * 手元にある分（state vector）が荷に収まらなければ空で送り、全部を返してもらう。
 */
export function requestSync(doc: Y.Doc, limit = MAX_TEXT_PAYLOAD_BYTES): string {
  const full = JSON.stringify({ t: 's', sv: toBase64(Y.encodeStateVector(doc)) });
  return escapedLength(full) <= limit ? full : JSON.stringify({ t: 's', sv: '' });
}

/** 追いつきの頼みに、相手に足りない分を荷に割って返す。頼みの形が合わなければ何も返さない。 */
export function answerSync(doc: Y.Doc, payload: string, id: string, limit = MAX_TEXT_PAYLOAD_BYTES): string[] {
  let value: unknown;
  try {
    value = JSON.parse(payload);
  } catch {
    return [];
  }
  if (typeof value !== 'object' || value === null) return [];
  const { t, sv } = value as Record<string, unknown>;
  if (t !== 's' || typeof sv !== 'string') return [];
  const vector = fromBase64(sv);
  if (!vector) return [];
  let diff: Uint8Array;
  try {
    diff = vector.length === 0 ? Y.encodeStateAsUpdate(doc) : Y.encodeStateAsUpdate(doc, vector);
  } catch {
    return [];
  }
  return splitTextUpdate(diff, id, limit);
}
