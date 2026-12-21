import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeHub } from './fakeGateway';
import type { InkUpdate, PresenceGateway, PresenceUpdate } from './gateway';
import { createInkSender } from './inkShare';
import { createPagePresence } from './pagePresence';

const md = (line: number) => ({ kind: 'markdown', branch: 'main', line }) as const;
const A = 'github.com/o/r#a.md';
const B = 'github.com/o/r#b.md';
const R1 = 'R1AAAAAAAAAAAAAAAAAAAAAAAA';
const R2 = 'R2AAAAAAAAAAAAAAAAAAAAAAAA';

describe('createPagePresence', () => {
  let hub: ReturnType<typeof createFakeHub>;
  let heard: PresenceUpdate[];
  let other: PresenceGateway;
  let onGateway: (gateway: PresenceGateway | null) => void;
  const stop = vi.fn();
  const connect = (listener: (gateway: PresenceGateway | null) => void) => {
    onGateway = listener;
    return Promise.resolve(stop);
  };

  async function start() {
    const presence = createPagePresence(connect);
    await Promise.resolve();
    onGateway(hub.join('me'));
    return presence;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    hub = createFakeHub();
    hub.setRooms([
      { id: R1, name: '開発', members: 2 },
      { id: R2, name: null, members: 1 },
    ]);
    heard = [];
    other = hub.join('other');
    other.subscribe((u) => heard.push(u));
    stop.mockClear();
  });
  afterEach(() => vi.useRealTimers());

  it('部屋を選ぶまでは何も送らない', async () => {
    const presence = await start();
    presence.open(A);
    presence.moveTo(md(2));
    expect(presence.room()).toBeNull();
    expect(heard).toEqual([]);
    presence.dispose();
  });

  it('選んだ部屋へ今いる場所を送る（選ぶ前に動いた場所も送る）', async () => {
    const presence = await start();
    presence.open(A);
    presence.moveTo(md(2));
    presence.setRoom(R1);
    vi.advanceTimersByTime(300);
    presence.moveTo(md(3));
    expect(heard).toEqual([
      { who: 'me', document: A, place: md(2), room: R1 },
      { who: 'me', document: A, place: md(3), room: R1 },
    ]);
    presence.dispose();
  });

  it('文書を替えたら、前の文書を閉じたと送る', async () => {
    const presence = await start();
    presence.setRoom(R1);
    presence.open(A);
    presence.moveTo(md(1));
    presence.open(B);
    presence.moveTo(md(5));
    expect(heard.map((u) => [u.document, u.place])).toEqual([
      [A, md(1)],
      [A, null],
      [B, md(5)],
    ]);
    presence.dispose();
  });

  it('部屋を替えたら前の部屋で閉じ、新しい部屋へ今の場所を送る', async () => {
    const presence = await start();
    presence.setRoom(R1);
    presence.open(A);
    presence.moveTo(md(1));
    presence.setRoom(R2);
    expect(heard.map((u) => [u.room, u.place])).toEqual([
      [R1, md(1)],
      [R1, null],
      [R2, md(1)],
    ]);
    presence.setRoom(null);
    expect(heard.at(-1)).toEqual({ who: 'me', document: A, place: null, room: R2 });
    presence.moveTo(md(9));
    expect(heard).toHaveLength(4);
    presence.dispose();
  });

  it('名前を付けられない文書では何も送らない', async () => {
    const presence = await start();
    presence.setRoom(R1);
    presence.open(null);
    presence.moveTo(md(1));
    expect(heard).toEqual([]);
    presence.dispose();
  });

  it('送れない場所（null）は送らずに、前の場所を残す', async () => {
    const presence = await start();
    presence.setRoom(R1);
    presence.open(A);
    presence.moveTo(md(1));
    presence.moveTo(null);
    expect(heard).toHaveLength(1);
    presence.dispose();
  });

  it('同じ文書・選んだ部屋の相手だけを返し、変わったら知らせる', async () => {
    const presence = await start();
    const changed = vi.fn();
    presence.onChange(changed);
    presence.setRoom(R1);
    presence.open(A);
    other.send(A, md(4), R1);
    other.send(A, md(4), R2);
    expect(changed).toHaveBeenCalled();
    expect(presence.peers('main').map((p) => p.who)).toEqual(['other']);
    presence.dispose();
  });

  it('繋がったら部屋の一覧を聞き、届いた一覧を見せる', async () => {
    const presence = await start();
    expect(presence.rooms().map((r) => r.id)).toEqual([R1, R2]);
    presence.dispose();
  });

  it('選んでいた部屋が一覧から消えたら、共有をやめる', async () => {
    const presence = await start();
    presence.setRoom(R2);
    hub.setRooms([{ id: R1, name: '開発', members: 2 }]);
    expect(presence.room()).toBeNull();
    presence.dispose();
  });

  it('机に断られたら理由を見せ、部屋を選び直したら消す', async () => {
    const presence = await start();
    presence.setRoom(R1);
    hub.deny('me', 'その部屋に居ません');
    expect(presence.denied()).toBe('その部屋に居ません');
    presence.setRoom(R2);
    expect(presence.denied()).toBeNull();
    presence.dispose();
  });

  it('文書を開いていなければ相手は空', async () => {
    const presence = await start();
    presence.setRoom(R1);
    expect(presence.peers('main')).toEqual([]);
    presence.dispose();
  });

  describe('書き込み', () => {
    const stroke = (points: number[]) => ({ tool: 'pen', color: '#222222', width: 0.004, points }) as const;
    let inks: InkUpdate[];
    beforeEach(() => {
      inks = [];
      other.subscribeInk((u) => inks.push(u));
    });

    it('部屋を選ぶまでは送らず、選んだら今の部屋・文書へ送る', async () => {
      const presence = await start();
      presence.open(A);
      presence.ink.update('s1', 'p.1', stroke([0.1, 0.1]));
      expect(inks).toEqual([]);
      presence.setRoom(R1);
      presence.ink.update('s1', 'p.1', stroke([0.1, 0.1, 0.2, 0.2]));
      expect(inks.map((u) => [u.document, u.room])).toEqual([[A, R1]]);
      expect(JSON.parse(inks[0]!.payload)).toMatchObject({ t: 'begin', id: 's1', p: [0.1, 0.1, 0.2, 0.2] });
      presence.dispose();
    });

    it('同じ部屋・文書の相手の線だけを重ね、届いたら知らせる', async () => {
      const presence = await start();
      presence.open(A);
      presence.setRoom(R1);
      const changed = vi.fn();
      presence.onInk(changed);
      const theirs = createInkSender((payload) => other.sendInk(A, payload, R1));
      theirs.update('t1', 'p.1', stroke([0.5, 0.5]));
      createInkSender((payload) => other.sendInk(B, payload, R1)).update('t2', 'p.1', stroke([0.3, 0.3]));
      createInkSender((payload) => other.sendInk(A, payload, R2)).update('t3', 'p.1', stroke([0.4, 0.4]));
      expect(presence.peerStrokes('p.1')).toEqual([{ who: 'other', stroke: stroke([0.5, 0.5]) }]);
      expect(presence.peerStrokes('p.2')).toEqual([]);
      expect(changed).toHaveBeenCalledTimes(1);
      presence.dispose();
    });

    it('文書や部屋を替えたら、自分の線を消すよう知らせて、相手の線を捨てる', async () => {
      const presence = await start();
      presence.open(A);
      presence.setRoom(R1);
      presence.ink.update('s1', 'p.1', stroke([0.1, 0.1]));
      createInkSender((payload) => other.sendInk(A, payload, R1)).update('t1', 'p.1', stroke([0.5, 0.5]));
      presence.setRoom(R2);
      expect(JSON.parse(inks.at(-1)!.payload)).toEqual({ t: 'clear' });
      expect(inks.at(-1)!.room).toBe(R1);
      expect(presence.peerStrokes('p.1')).toEqual([]);
      // 新しい部屋では書き始めから送り直す
      presence.ink.update('s1', 'p.1', stroke([0.1, 0.1, 0.2, 0.2]));
      expect(JSON.parse(inks.at(-1)!.payload)).toMatchObject({ t: 'begin', id: 's1' });
      expect(inks.at(-1)!.room).toBe(R2);
      presence.dispose();
    });

    it('書いている途中の線は、机の 1 秒あたりの上限に収まる間隔で送る', async () => {
      const presence = await start();
      presence.open(A);
      presence.setRoom(R1);
      let points: number[] = [];
      for (let ms = 0; ms < 1000; ms += 16) {
        points = [...points, 0.1, 0.1];
        presence.ink.update('s1', 'p.1', stroke(points));
        vi.advanceTimersByTime(16);
      }
      expect(inks.length).toBeLessThanOrEqual(11);
      presence.ink.flush();
      const total = inks.reduce((n, u) => n + (JSON.parse(u.payload) as { p: number[] }).p.length, 0);
      expect(total).toBe(points.length);
      presence.dispose();
    });

    it('何も書いていなければ、替えても消す知らせを送らない', async () => {
      const presence = await start();
      presence.open(A);
      presence.setRoom(R1);
      presence.open(B);
      expect(inks).toEqual([]);
      presence.dispose();
    });

    it('相手が文書を閉じたら、その相手の線を捨てる', async () => {
      const presence = await start();
      presence.open(A);
      presence.setRoom(R1);
      createInkSender((payload) => other.sendInk(A, payload, R1)).update('t1', 'p.1', stroke([0.5, 0.5]));
      other.send(A, null, R1);
      expect(presence.peerStrokes('p.1')).toEqual([]);
      presence.dispose();
    });
  });

  it('片付けると線もやめる（繋がる前に片付けても後でやめる）', async () => {
    const presence = createPagePresence(connect);
    presence.dispose();
    await Promise.resolve();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  describe('Markdown の同時編集', () => {
    /** 同じ机に、もう 1 人分の画面を足す。 */
    async function second(name: string) {
      let give: (gateway: PresenceGateway | null) => void = () => {};
      const presence = createPagePresence((listener) => {
        give = listener;
        return Promise.resolve(() => {});
      });
      await Promise.resolve();
      give(hub.join(name));
      return presence;
    }

    it('同じ部屋・文書で写しを共有した 2 人の書き換えが揃う', async () => {
      const me = await start();
      const them = await second('them');
      for (const p of [me, them]) {
        p.open(A);
        p.setRoom(R1);
      }
      const mine = me.shareText('1 行目\n');
      const theirs = them.shareText('1 行目\n');
      expect(mine).not.toBeNull();
      expect(theirs).not.toBeNull();

      mine!.insert(mine!.length, '2 行目\n');
      expect(theirs!.toString()).toBe('1 行目\n2 行目\n');
      theirs!.insert(0, '先頭\n');
      expect(mine!.toString()).toBe('先頭\n1 行目\n2 行目\n');
      me.dispose();
      them.dispose();
    });

    // エディタは改行を \n に揃えて持つ。CRLF のまま写しに入れると、写しとエディタの差が
    // 「書き換え」としてエディタへ入り、何も打っていないのに未保存になる。
    it('CRLF の本文は \\n に揃えて写しに入れる', async () => {
      const me = await start();
      me.open(A);
      me.setRoom(R1);
      expect(me.shareText('1 行目\r\n2 行目\r3 行目\n')?.toString()).toBe('1 行目\n2 行目\n3 行目\n');
      me.dispose();
    });

    it('部屋を選んでいないと共有しない', async () => {
      const me = await start();
      me.open(A);
      expect(me.shareText('x')).toBeNull();
      expect(me.sharedText()).toBeNull();
      me.dispose();
    });

    it('文書か部屋を替えたら共有をやめ、知らせる', async () => {
      const me = await start();
      me.open(A);
      me.setRoom(R1);
      expect(me.shareText('x')).not.toBeNull();
      const changed = vi.fn();
      me.onChange(changed);
      me.open(B);
      expect(me.sharedText()).toBeNull();
      expect(changed).toHaveBeenCalled();

      expect(me.shareText('y')).not.toBeNull();
      me.setRoom(R2);
      expect(me.sharedText()).toBeNull();
      me.dispose();
    });

    it('別の文書の写しの荷は当てない', async () => {
      const me = await start();
      const them = await second('them');
      me.open(A);
      me.setRoom(R1);
      them.open(B);
      them.setRoom(R1);
      const mine = me.shareText('x')!;
      const theirs = them.shareText('x')!;
      theirs.insert(0, 'B の書き換え');
      expect(mine.toString()).toBe('x');
      me.dispose();
      them.dispose();
    });
  });
  describe('検証シートの表の同時編集', () => {
    async function second(name: string) {
      let give: (gateway: PresenceGateway | null) => void = () => {};
      const presence = createPagePresence((listener) => {
        give = listener;
        return Promise.resolve(() => {});
      });
      await Promise.resolve();
      give(hub.join(name));
      return presence;
    }
    const COLUMNS = ['項目', '結果'];
    const base = { rowIds: ['r000000000001', 'r000000000002'], rows: [['ログイン', ''], ['検索', '']] };

    it('同じ部屋・文書で表を共有した 2 人の、別々のセルの直しが揃う', async () => {
      const me = await start();
      const them = await second('them');
      for (const p of [me, them]) {
        p.open(A);
        p.setRoom(R1);
      }
      const mine = me.shareTable(COLUMNS, base)!;
      const theirs = them.shareTable(COLUMNS, base)!;
      mine.read();
      theirs.read();
      mine.edit({ rowIds: base.rowIds, rows: [['ログイン', 'OK'], ['検索', '']] });
      theirs.edit({ rowIds: base.rowIds, rows: [['ログイン', ''], ['検索', 'NG']] });
      const want = { rowIds: base.rowIds, rows: [['ログイン', 'OK'], ['検索', 'NG']] };
      expect(mine.read()).toEqual(want);
      expect(theirs.read()).toEqual(want);
      me.dispose();
      them.dispose();
    });

    it('部屋を選んでいないと共有せず、文書を替えたら共有をやめる', async () => {
      const me = await start();
      me.open(A);
      expect(me.shareTable(COLUMNS, base)).toBeNull();
      me.setRoom(R1);
      expect(me.shareTable(COLUMNS, base)).not.toBeNull();
      expect(me.sharedTable()).not.toBeNull();
      me.open(B);
      expect(me.sharedTable()).toBeNull();
      me.dispose();
    });

    it('列の形を替えて分け合い直すと、前の写しを手放して新しい形で始める', async () => {
      const me = await start();
      me.open(A);
      me.setRoom(R1);
      const first = me.shareTable(COLUMNS, base)!;
      expect(me.shareTable(COLUMNS, base)).toBe(first);
      const wider = me.shareTable(['項目', '結果', '備考'], { rowIds: ['r000000000001'], rows: [['a', '', '']] })!;
      expect(wider).not.toBe(first);
      expect(wider.read().rows).toEqual([['a', '', '']]);
      me.dispose();
    });
  });
});
