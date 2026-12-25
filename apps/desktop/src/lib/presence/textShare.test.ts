import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  answerSync,
  createTextAssembler,
  decodeTextPayload,
  MAX_TEXT_PAYLOAD_BYTES,
  requestSync,
  seedText,
  splitTextUpdate,
} from './textShare';

const escapedLength = (text: string): number => new TextEncoder().encode(JSON.stringify(text)).length - 2;

/** 1 人分の文書。書き換えは荷に割って sent へ溜める（相手から来た分は送り返さない）。 */
function writer(name: string, limit = MAX_TEXT_PAYLOAD_BYTES) {
  const doc = new Y.Doc();
  const sent: string[] = [];
  let seq = 0;
  doc.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin === 'remote') return;
    sent.push(...splitTextUpdate(update, `${name}${seq++}`, limit));
  });
  const assembler = createTextAssembler();
  return {
    doc,
    text: doc.getText('body'),
    sent,
    receive(payloads: readonly string[]) {
      for (const payload of payloads) {
        const update = assembler.push(payload);
        if (update) Y.applyUpdate(doc, update, 'remote');
      }
    },
  };
}

describe('splitTextUpdate', () => {
  it('どの荷も上限に収まる', () => {
    const a = writer('a', 200);
    a.text.insert(0, 'あ'.repeat(400));
    expect(a.sent.length).toBeGreaterThan(1);
    for (const payload of a.sent) expect(escapedLength(payload)).toBeLessThanOrEqual(200);
  });

  it('小さな書き換えは 1 つの荷で済む', () => {
    const a = writer('a');
    a.text.insert(0, 'こんにちは');
    expect(a.sent).toHaveLength(1);
  });
});

describe('createTextAssembler', () => {
  it('割った荷が揃ったところで、元の書き換えに戻る', () => {
    const a = writer('a', 200);
    const b = writer('b', 200);
    a.text.insert(0, '長い本文'.repeat(100));
    b.receive(a.sent.slice(0, -1));
    expect(b.text.toString()).toBe('');
    b.receive(a.sent.slice(-1));
    expect(b.text.toString()).toBe('長い本文'.repeat(100));
  });

  it('途中の荷が欠けた書き換えは当てない', () => {
    const a = writer('a', 200);
    const b = writer('b', 200);
    a.text.insert(0, '長い本文'.repeat(100));
    b.receive([a.sent[0]!, ...a.sent.slice(2)]);
    expect(b.text.toString()).toBe('');
  });

  it('形の合わない荷は読まない', () => {
    const assembler = createTextAssembler();
    expect(assembler.push('not json')).toBeNull();
    expect(assembler.push('{"t":"u","id":"x","i":1,"n":1,"d":"AA=="}')).toBeNull();
    expect(assembler.push('{"t":"u","id":"x","i":0,"n":1,"d":"%%"}')).toBeNull();
  });
});

describe('decodeTextPayload', () => {
  it('割った荷の欄を読む', () => {
    expect(decodeTextPayload('{"t":"u","id":"a1","i":0,"n":2,"d":"AQI="}')).toEqual({
      t: 'u',
      id: 'a1',
      i: 0,
      n: 2,
      d: 'AQI=',
    });
  });

  it('番号が数の範囲を外れた荷は読まない', () => {
    expect(decodeTextPayload('{"t":"u","id":"a1","i":2,"n":2,"d":"AQI="}')).toBeNull();
    expect(decodeTextPayload('{"t":"u","id":"a1","i":0,"n":0,"d":"AQI="}')).toBeNull();
  });
});

describe('2 人が同時に書く', () => {
  it('同じ行の同じ位置に同時に書いても、両方の書いた分が残る', () => {
    const a = writer('a');
    const b = writer('b');
    a.text.insert(0, '# 見積書\n');
    b.receive(a.sent.splice(0));

    a.text.insert(6, '（案）');
    b.text.insert(6, '（第 2 版）');
    const fromA = a.sent.splice(0);
    const fromB = b.sent.splice(0);
    a.receive(fromB);
    b.receive(fromA);

    expect(a.text.toString()).toBe(b.text.toString());
    expect(a.text.toString()).toContain('（案）');
    expect(a.text.toString()).toContain('（第 2 版）');
  });

  it('別の行を同時に直しても、両方の直しが残る', () => {
    const a = writer('a');
    const b = writer('b');
    a.text.insert(0, '1 行目\n2 行目\n3 行目\n');
    b.receive(a.sent.splice(0));

    a.text.delete(0, 4);
    a.text.insert(0, 'いち');
    b.text.insert(b.text.toString().indexOf('3 行目'), '直した ');
    const fromA = a.sent.splice(0);
    const fromB = b.sent.splice(0);
    a.receive(fromB);
    b.receive(fromA);

    expect(a.text.toString()).toBe('いち\n2 行目\n直した 3 行目\n');
    expect(b.text.toString()).toBe(a.text.toString());
  });
});

describe('後から開いた人が追いつく', () => {
  it('同じ本文から始めた 2 人は、本文を 2 重にしない', () => {
    const a = writer('a');
    const b = writer('b');
    seedText(a.doc, '# 見積書\n');
    seedText(b.doc, '# 見積書\n');
    a.receive(b.sent.splice(0));
    b.receive(a.sent.splice(0));
    expect(a.text.toString()).toBe('# 見積書\n');
    expect(b.text.toString()).toBe('# 見積書\n');
  });

  it('追いつきの頼みに、相手に足りない分だけを返す', () => {
    const a = writer('a');
    seedText(a.doc, '1 行目\n');
    a.text.insert(a.text.length, '開いてから書いた 2 行目\n');
    a.sent.splice(0);

    const b = writer('b');
    seedText(b.doc, '1 行目\n');
    b.sent.splice(0);
    const request = requestSync(b.doc);
    expect(escapedLength(request)).toBeLessThanOrEqual(MAX_TEXT_PAYLOAD_BYTES);

    const reply = answerSync(a.doc, request, 'a-sync');
    expect(reply.length).toBeGreaterThan(0);
    b.receive(reply);
    expect(b.text.toString()).toBe('1 行目\n開いてから書いた 2 行目\n');
  });

  it('形の合わない頼みには何も返さない', () => {
    const a = writer('a');
    seedText(a.doc, 'x');
    expect(answerSync(a.doc, 'not json', 'a1')).toEqual([]);
    expect(answerSync(a.doc, '{"t":"s","sv":"%%"}', 'a1')).toEqual([]);
    expect(answerSync(a.doc, '{"t":"u","id":"x","i":0,"n":1,"d":"AA=="}', 'a1')).toEqual([]);
  });
});
