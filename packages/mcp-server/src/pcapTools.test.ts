import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FileDocumentStore } from './fileStore.js';
import { FLOW_FIELDS } from './pcap.js';
import { readPcap, readPcapView, type PcapExec, type PcapExecResult } from './pcapTools.js';
import { PCAP_VIEWS } from './pcapViews.js';
import { MemoryDocumentStore } from './store.js';
import { installGuide } from './wireshark.js';

const CAPINFOS_OUT =
  'File name\tFile size (bytes)\tCapture duration (seconds)\tFirst packet time\tLast packet time\tNumber of packets\n' +
  'X\t2048\t1.500000\t1765400000.000000\t1765400001.500000\t3\n';

const PHS_OUT = `
===================================================================
Protocol Hierarchy Statistics
Filter:

eth                                      frames:3 bytes:1680
  ip                                     frames:3 bytes:1680
    tcp                                  frames:3 bytes:1680
===================================================================
`;

function row(values: Partial<Record<(typeof FLOW_FIELDS)[number], string>>): string {
  return FLOW_FIELDS.map((f) => values[f] ?? '').join('\t');
}

const FIELDS_OUT = [
  row({ 'frame.len': '100', 'ip.src': '10.0.0.2', 'ip.dst': '10.0.0.9', 'tcp.srcport': '50000', 'tcp.dstport': '443' }),
  row({ 'frame.len': '1500', 'ip.src': '10.0.0.9', 'ip.dst': '10.0.0.2', 'tcp.srcport': '443', 'tcp.dstport': '50000' }),
  row({ 'frame.len': '80', 'ip.src': '10.0.0.2', 'ip.dst': '10.0.0.3', 'tcp.srcport': '50001', 'tcp.dstport': '80' }),
].join('\n');

interface FakeOptions {
  version?: string;
  /** 指定した道具の解析だけを時間切れにする。 */
  timeoutOn?: 'capinfos' | 'tshark';
  /** 観点別の抽出（-Y が括弧で始まる呼び出し）に返す出力。 */
  viewOut?: string;
}

/** PATH に tshark / capinfos がある体で、引数を見て決まった出力を返す exec。 */
function fakeExec(options: FakeOptions = {}): { exec: PcapExec; calls: string[][] } {
  const version = options.version ?? '4.2.5';
  const calls: string[][] = [];
  const exec: PcapExec = async (file, args): Promise<PcapExecResult> => {
    calls.push([file, ...args]);
    if (args[0] === '-v') {
      const name = file === 'tshark' ? 'TShark' : 'Capinfos';
      return { ok: true, stdout: `${name} (Wireshark) ${version} (v${version}).\n`, stderr: '' };
    }
    if (options.timeoutOn === file) return { ok: false, stdout: '', stderr: '', timedOut: true };
    if (file === 'capinfos') return { ok: true, stdout: CAPINFOS_OUT, stderr: '' };
    if (args.includes('io,phs') || args.some((a) => a.startsWith('io,phs,'))) {
      return { ok: true, stdout: PHS_OUT, stderr: '' };
    }
    if (args[args.indexOf('-Y') + 1]?.startsWith('(') === true) {
      return { ok: true, stdout: options.viewOut ?? '', stderr: '' };
    }
    return { ok: true, stdout: FIELDS_OUT, stderr: '' };
  };
  return { exec, calls };
}

const PCAP_BYTES = Buffer.from([0xd4, 0xc3, 0xb2, 0xa1, 0x02, 0x00, 0x04, 0x00]);

describe('readPcap', () => {
  let root: string;
  let store: FileDocumentStore;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'mdbiz-pcap-'));
    await writeFile(join(root, 'cap.pcap'), PCAP_BYTES);
    store = new FileDocumentStore(root);
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('件数・プロトコル別・会話別をまとめ、中身の SHA-256 を添える', async () => {
    const { exec } = fakeExec();

    const r = await readPcap(store, { path: 'cap.pcap' }, { platform: 'linux', exec });

    if (!r.ok) throw new Error(r.error);
    expect(r.path).toBe('cap.pcap');
    expect(r.sha256).toBe(createHash('sha256').update(PCAP_BYTES).digest('hex'));
    expect(r.capture.packets).toBe(3);
    expect(r.protocols.map((p) => p.protocol)).toEqual(['eth', 'ip', 'tcp']);
    expect(r.flows.conversations[0]).toMatchObject({ a: '10.0.0.2:50000', b: '10.0.0.9:443', packets: 2 });
    expect(r.tshark).toEqual({ version: '4.2.5', verified: true });
    expect(r.filter).toBeNull();
  });

  it('HTTPS の本文は読めないことを必ず添える', async () => {
    const r = await readPcap(store, { path: 'cap.pcap' }, { platform: 'linux', exec: fakeExec().exec });

    if (!r.ok) throw new Error(r.error);
    expect(r.notes.join('\n')).toContain('HTTPS');
  });

  it('手元の絶対パスは返さない', async () => {
    const r = await readPcap(store, { path: 'cap.pcap' }, { platform: 'linux', exec: fakeExec().exec });

    expect(JSON.stringify(r)).not.toContain(root);
  });

  it('引数は配列のまま渡し、フィルタを両方の解析に通す', async () => {
    const { exec, calls } = fakeExec();

    const r = await readPcap(store, { path: 'cap.pcap', filter: 'tcp.port == 443' }, { platform: 'linux', exec });

    if (!r.ok) throw new Error(r.error);
    expect(r.filter).toBe('tcp.port == 443');
    const tshark = calls.filter((c) => c[0] === 'tshark' && c[1] !== '-v');
    expect(tshark).toHaveLength(2);
    expect(tshark[0]).toContain('io,phs,tcp.port == 443');
    expect(tshark[1]).toContain('-Y');
    expect(tshark[1]).toContain('tcp.port == 443');
  });

  it('tshark が無ければ解析せずに入れ方を返す', async () => {
    const calls: string[][] = [];
    const exec: PcapExec = async (file, args) => {
      calls.push([file, ...args]);
      return { ok: false, stdout: '', stderr: `spawn ${file} ENOENT` };
    };

    const r = await readPcap(store, { path: 'cap.pcap' }, { platform: 'darwin', exec });

    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toBe(installGuide('darwin'));
    expect(calls.every((c) => c[1] === '-v')).toBe(true);
  });

  it('確かめていない版でも止めずに読み、未検証と添える', async () => {
    const r = await readPcap(store, { path: 'cap.pcap' }, { platform: 'linux', exec: fakeExec({ version: '5.0.0' }).exec });

    if (!r.ok) throw new Error(r.error);
    expect(r.tshark.verified).toBe(false);
    expect(r.notes.join('\n')).toContain('5.0.0');
  });

  it('時間切れなら範囲を絞るよう返す', async () => {
    const r = await readPcap(store, { path: 'cap.pcap' }, { platform: 'linux', exec: fakeExec({ timeoutOn: 'tshark' }).exec });

    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain('filter');
  });

  it('上限で切ったら切ったと返す', async () => {
    const r = await readPcap(store, { path: 'cap.pcap', limit: 1 }, { platform: 'linux', exec: fakeExec().exec });

    if (!r.ok) throw new Error(r.error);
    expect(r.flows.conversations).toHaveLength(1);
    expect(r.flows.truncated).toBe(true);
  });

  it('戻り値には伏せ字をかける', async () => {
    const r = await readPcap(
      store,
      { path: 'cap.pcap', filter: 'smtp.req.parameter contains "someone@example.com"' },
      { platform: 'linux', exec: fakeExec().exec },
    );

    if (!r.ok) throw new Error(r.error);
    expect(JSON.stringify(r)).not.toContain('someone@example.com');
    expect(r.masked.email).toBeGreaterThan(0);
  });

  it('capinfos が読めない形を返したら、解析できないと返す', async () => {
    const { exec: base } = fakeExec();
    const exec: PcapExec = async (file, args) =>
      file === 'capinfos' && args[0] !== '-v'
        ? { ok: false, stdout: '', stderr: "capinfos: The file isn't a capture file" }
        : base(file, args);

    const r = await readPcap(store, { path: 'cap.pcap' }, { platform: 'linux', exec });

    expect(r.ok).toBe(false);
  });

  it('無いファイル・ワークスペースの外は拒む', async () => {
    const { exec } = fakeExec();

    expect((await readPcap(store, { path: 'none.pcap' }, { platform: 'linux', exec })).ok).toBe(false);
    expect((await readPcap(store, { path: '../x.pcap' }, { platform: 'linux', exec })).ok).toBe(false);
  });

  it('limit は 1 以上の整数に限る', async () => {
    const r = await readPcap(store, { path: 'cap.pcap', limit: 0 }, { platform: 'linux', exec: fakeExec().exec });

    expect(r.ok).toBe(false);
  });

  it('ファイルの実体を持たない接続では扱えないと返す', async () => {
    const memory = new MemoryDocumentStore({ 'cap.pcap': 'x' });

    const r = await readPcap(memory, { path: 'cap.pcap' }, { platform: 'linux', exec: fakeExec().exec });

    expect(r.ok).toBe(false);
  });
});

function httpLine(values: Record<string, string>): string {
  return PCAP_VIEWS.http.fields.map((f) => values[f.field] ?? '').join('\t');
}

const HTTP_OUT = [
  httpLine({
    'frame.time_epoch': '1765400000',
    'ip.src': '10.0.0.2',
    'ip.dst': '10.0.0.9',
    'http.request.method': 'GET',
    'http.host': 'api.example.com',
    'http.request.uri': '/v1/items?access_token=abcdef123456',
  }),
  httpLine({ 'frame.time_epoch': '1765400001', 'ip.src': '10.0.0.9', 'ip.dst': '10.0.0.2', 'http.response.code': '500' }),
].join('\n');

describe('readPcapView', () => {
  let root: string;
  let store: FileDocumentStore;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'mdbiz-pcap-view-'));
    await writeFile(join(root, 'cap.pcap'), PCAP_BYTES);
    store = new FileDocumentStore(root);
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('観点の行と件数を返し、SHA-256 と観点の名前を添える', async () => {
    const { exec } = fakeExec({ viewOut: HTTP_OUT });

    const r = await readPcapView(store, { path: 'cap.pcap', view: 'http' }, { platform: 'linux', exec });

    if (!r.ok) throw new Error(r.error);
    expect(r.view).toBe('http');
    expect(r.sha256).toBe(createHash('sha256').update(PCAP_BYTES).digest('hex'));
    expect(r.count).toBe(2);
    expect(r.rows[0]).toMatchObject({ src: '10.0.0.2', method: 'GET', host: 'api.example.com' });
    expect(r.rows[1]).toMatchObject({ status: 500 });
  });

  it('概況の集計（プロトコル別・会話別）は走らせず、抽出 1 回で済ませる', async () => {
    const { exec, calls } = fakeExec({ viewOut: HTTP_OUT });

    await readPcapView(store, { path: 'cap.pcap', view: 'http', filter: 'ip.addr == 10.0.0.2' }, { platform: 'linux', exec });

    const tshark = calls.filter((c) => c[0] === 'tshark' && c[1] !== '-v');
    expect(tshark).toHaveLength(1);
    expect(tshark[0]).toContain(`(${PCAP_VIEWS.http.filter}) && (ip.addr == 10.0.0.2)`);
  });

  it('URL に載った token には伏せ字をかける', async () => {
    const r = await readPcapView(
      store,
      { path: 'cap.pcap', view: 'http' },
      { platform: 'linux', exec: fakeExec({ viewOut: HTTP_OUT }).exec },
    );

    if (!r.ok) throw new Error(r.error);
    expect(JSON.stringify(r)).not.toContain('abcdef123456');
    expect(r.masked.token).toBeGreaterThan(0);
  });

  it('HTTPS の本文は読めないことを添え、手元の絶対パスは返さない', async () => {
    const r = await readPcapView(store, { path: 'cap.pcap', view: 'tls' }, { platform: 'linux', exec: fakeExec().exec });

    if (!r.ok) throw new Error(r.error);
    expect(r.notes.join('\n')).toContain('HTTPS');
    expect(JSON.stringify(r)).not.toContain(root);
    expect(r.rows).toEqual([]);
  });

  it('知らない観点は拒む', async () => {
    const r = await readPcapView(
      store,
      { path: 'cap.pcap', view: 'smtp' as 'http' },
      { platform: 'linux', exec: fakeExec().exec },
    );

    expect(r.ok).toBe(false);
  });

  it('時間切れなら範囲を絞るよう返す', async () => {
    const r = await readPcapView(
      store,
      { path: 'cap.pcap', view: 'dns' },
      { platform: 'linux', exec: fakeExec({ timeoutOn: 'tshark' }).exec },
    );

    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain('filter');
  });

  it('上限で切ったら切ったと返す', async () => {
    const r = await readPcapView(
      store,
      { path: 'cap.pcap', view: 'http', limit: 1 },
      { platform: 'linux', exec: fakeExec({ viewOut: HTTP_OUT }).exec },
    );

    if (!r.ok) throw new Error(r.error);
    expect(r.rows).toHaveLength(1);
    expect(r.truncated).toBe(true);
  });

  it('tshark が無ければ入れ方を返す', async () => {
    const exec: PcapExec = async (file) => ({ ok: false, stdout: '', stderr: `spawn ${file} ENOENT` });

    const r = await readPcapView(store, { path: 'cap.pcap', view: 'dns' }, { platform: 'linux', exec });

    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toBe(installGuide('linux'));
  });
});
