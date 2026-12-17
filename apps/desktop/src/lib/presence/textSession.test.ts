import { describe, expect, it } from 'vitest';
import { createTextSession, type TextSession } from './textSession';

/** 机の代わり。送った荷を溜め、flush で相手全員へ配る（自分には返さない）。 */
function desk() {
  const members: { session: TextSession; outbox: string[] }[] = [];
  return {
    join(initial: string, limit?: number) {
      const outbox: string[] = [];
      const session = createTextSession(initial, (payload) => outbox.push(payload), { limit });
      members.push({ session, outbox });
      return { session, outbox };
    },
    flush() {
      // 配った荷への返事（追いつきの答え）も配りきるまで回す。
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

describe('createTextSession', () => {
  it('開いた本文が写しの最初の中身になる', () => {
    const d = desk();
    const { session } = d.join('# 見積書\n');
    expect(session.text.toString()).toBe('# 見積書\n');
  });

  it('開いたときは本文を送らず、追いつきの頼みだけを送る', () => {
    const d = desk();
    const { outbox } = d.join('# 見積書\n');
    expect(outbox).toHaveLength(1);
    expect(JSON.parse(outbox[0] as string).t).toBe('s');
  });

  it('同じ本文を開いた 2 人の書き換えが、両方に揃う', () => {
    const d = desk();
    const a = d.join('1 行目\n');
    const b = d.join('1 行目\n');
    d.flush();

    a.session.text.insert(0, 'A が足した行\n');
    b.session.text.insert(b.session.text.length, 'B が足した行\n');
    d.flush();

    expect(a.session.text.toString()).toBe('A が足した行\n1 行目\nB が足した行\n');
    expect(b.session.text.toString()).toBe(a.session.text.toString());
  });

  it('後から開いた人は、先に書かれた分に追いつく', () => {
    const d = desk();
    const a = d.join('1 行目\n');
    d.flush();
    a.session.text.insert(a.session.text.length, '開く前に書いた 2 行目\n');
    d.flush();

    const b = d.join('1 行目\n');
    d.flush();
    expect(b.session.text.toString()).toBe('1 行目\n開く前に書いた 2 行目\n');
  });

  it('大きな書き換えも、荷を上限に収めて届ける', () => {
    const d = desk();
    const a = d.join('', 200);
    const b = d.join('', 200);
    d.flush();

    a.session.text.insert(0, 'あ'.repeat(500));
    for (const payload of a.outbox) expect(new TextEncoder().encode(payload).length).toBeLessThanOrEqual(200);
    d.flush();
    expect(b.session.text.toString()).toBe('あ'.repeat(500));
  });

  it('相手から届いた書き換えは送り返さない', () => {
    const d = desk();
    const a = d.join('x');
    const b = d.join('x');
    d.flush();
    a.session.text.insert(1, 'y');
    const payloads = a.outbox.splice(0);
    for (const payload of payloads) b.session.receive(payload);
    expect(b.outbox).toEqual([]);
  });

  it('相手の書き換えが当たったら知らせる。自分の書き換えでは知らせない', () => {
    const d = desk();
    const a = d.join('x');
    const b = d.join('x');
    d.flush();
    let heard = 0;
    b.session.onRemote(() => {
      heard += 1;
    });
    b.session.text.insert(0, '自分');
    expect(heard).toBe(0);
    a.session.text.insert(0, '相手');
    d.flush();
    expect(heard).toBeGreaterThan(0);
  });

  it('形の合わない荷は黙って捨てる', () => {
    const d = desk();
    const { session, outbox } = d.join('x');
    outbox.splice(0);
    session.receive('not json');
    session.receive('{"t":"begin","id":"ink"}');
    session.receive('{"t":"u","id":"x","i":0,"n":1,"d":"%%"}');
    expect(session.text.toString()).toBe('x');
    expect(outbox).toEqual([]);
  });

  it('閉じた後は送りも受けもしない', () => {
    const d = desk();
    const a = d.join('x');
    const b = d.join('x');
    d.flush();
    a.session.dispose();
    a.session.text.insert(0, '閉じた後');
    expect(a.outbox).toEqual([]);
    b.session.text.insert(0, 'b');
    d.flush();
    expect(a.session.text.toString()).toBe('閉じた後x');
  });
});
