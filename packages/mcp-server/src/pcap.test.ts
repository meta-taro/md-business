import { describe, expect, it } from 'vitest';
import {
  CAPINFOS_ARGS,
  FLOW_FIELDS,
  flowFieldsArgs,
  isVerifiedWiresharkVersion,
  parseCapinfosTable,
  parseProtocolHierarchy,
  protocolHierarchyArgs,
  summarizeFlows,
} from './pcap.js';

describe('parseCapinfosTable', () => {
  it('表形式（-T -M -S）の見出しから件数・大きさ・期間を読む', () => {
    const stdout =
      'File name\tFile size (bytes)\tCapture duration (seconds)\tFirst packet time\tLast packet time\tNumber of packets\n' +
      '/work/cap/a.pcapng\t123456\t12.500000\t1765400000.000000\t1765400012.500000\t842\n';

    expect(parseCapinfosTable(stdout)).toEqual({
      packets: 842,
      fileBytes: 123456,
      durationSeconds: 12.5,
      firstPacket: '2025-12-10T20:53:20.000Z',
      lastPacket: '2025-12-10T20:53:32.500Z',
    });
  });

  it('古い版の見出し（Start time / End time）も読む', () => {
    const stdout =
      'File name\tNumber of packets\tFile size (bytes)\tCapture duration (seconds)\tStart time\tEnd time\n' +
      'a.pcap\t10\t2000\t1.000000\t1765400000.000000\t1765400001.000000\n';

    const r = parseCapinfosTable(stdout);

    expect(r?.packets).toBe(10);
    expect(r?.firstPacket).toBe('2025-12-10T20:53:20.000Z');
  });

  it('パケットが無く時刻が n/a なら時刻は null', () => {
    const stdout =
      'File name\tNumber of packets\tFile size (bytes)\tCapture duration (seconds)\tFirst packet time\tLast packet time\n' +
      'a.pcap\t0\t24\tn/a\tn/a\tn/a\n';

    expect(parseCapinfosTable(stdout)).toEqual({
      packets: 0,
      fileBytes: 24,
      durationSeconds: null,
      firstPacket: null,
      lastPacket: null,
    });
  });

  it('ファイル名（手元の絶対パス）は返さない', () => {
    const stdout = 'File name\tNumber of packets\n/home/someone/secret.pcap\t1\n';

    expect(JSON.stringify(parseCapinfosTable(stdout))).not.toContain('someone');
  });

  it('件数の列が読めなければ null（0 件と区別する）', () => {
    expect(parseCapinfosTable('')).toBeNull();
    expect(parseCapinfosTable('capinfos: The file "a.pcap" isn\'t a capture file\n')).toBeNull();
  });

  it('引数は表形式・生の数値・エポック秒を指定する', () => {
    expect(CAPINFOS_ARGS).toEqual(expect.arrayContaining(['-T', '-M', '-S', '-c']));
  });
});

const PHS = `
===================================================================
Protocol Hierarchy Statistics
Filter:

eth                                      frames:100 bytes:12345
  ip                                     frames:96 bytes:12000
    tcp                                  frames:80 bytes:10000
      tls                                frames:40 bytes:8000
    udp                                  frames:16 bytes:2000
      dns                                frames:16 bytes:2000
  arp                                    frames:4 bytes:345
===================================================================
`;

describe('parseProtocolHierarchy', () => {
  it('字下げの深さと frames / bytes を読む', () => {
    const r = parseProtocolHierarchy(PHS);

    expect(r).toEqual([
      { protocol: 'eth', depth: 0, frames: 100, bytes: 12345 },
      { protocol: 'ip', depth: 1, frames: 96, bytes: 12000 },
      { protocol: 'tcp', depth: 2, frames: 80, bytes: 10000 },
      { protocol: 'tls', depth: 3, frames: 40, bytes: 8000 },
      { protocol: 'udp', depth: 2, frames: 16, bytes: 2000 },
      { protocol: 'dns', depth: 3, frames: 16, bytes: 2000 },
      { protocol: 'arp', depth: 1, frames: 4, bytes: 345 },
    ]);
  });

  it('統計の表が無ければ空', () => {
    expect(parseProtocolHierarchy('')).toEqual([]);
  });
});

/** FLOW_FIELDS の順に 1 パケット分の行を組む。 */
function row(values: Partial<Record<(typeof FLOW_FIELDS)[number], string>>): string {
  return FLOW_FIELDS.map((f) => values[f] ?? '').join('\t');
}

describe('summarizeFlows', () => {
  const tsv = [
    row({ 'frame.len': '100', 'ip.src': '10.0.0.2', 'ip.dst': '93.184.216.34', 'tcp.srcport': '50000', 'tcp.dstport': '443' }),
    row({ 'frame.len': '1500', 'ip.src': '93.184.216.34', 'ip.dst': '10.0.0.2', 'tcp.srcport': '443', 'tcp.dstport': '50000' }),
    row({ 'frame.len': '80', 'ip.src': '10.0.0.2', 'ip.dst': '10.0.0.1', 'udp.srcport': '53001', 'udp.dstport': '53' }),
    row({ 'frame.len': '60', 'ipv6.src': 'fe80::1', 'ipv6.dst': 'ff02::1' }),
    row({ 'frame.len': '42' }),
  ].join('\n');

  it('往きと帰りを同じ会話にまとめ、バイトの多い順に並べる', () => {
    const r = summarizeFlows(tsv, 10);

    expect(r.conversations[0]).toEqual({
      transport: 'tcp',
      a: '10.0.0.2:50000',
      b: '93.184.216.34:443',
      packets: 2,
      bytes: 1600,
    });
    expect(r.conversations.map((c) => c.transport)).toEqual(['tcp', 'udp', 'ip']);
    expect(r.conversationCount).toBe(3);
  });

  it('エンドポイントは送りと受けの両方で数える', () => {
    const r = summarizeFlows(tsv, 10);

    expect(r.endpoints[0]).toEqual({ address: '10.0.0.2', packets: 3, bytes: 1680 });
    expect(r.endpointCount).toBe(5);
  });

  it('IP を持たないパケット（ARP など）は別に数える', () => {
    expect(summarizeFlows(tsv, 10).nonIpPackets).toBe(1);
  });

  it('上限を超えたら切り、切ったことを返す', () => {
    const r = summarizeFlows(tsv, 1);

    expect(r.conversations).toHaveLength(1);
    expect(r.endpoints).toHaveLength(1);
    expect(r.truncated).toBe(true);
    expect(summarizeFlows(tsv, 10).truncated).toBe(false);
  });

  it('空の出力は 0 件', () => {
    const r = summarizeFlows('', 10);

    expect(r).toEqual({
      endpoints: [],
      endpointCount: 0,
      conversations: [],
      conversationCount: 0,
      nonIpPackets: 0,
      truncated: false,
    });
  });
});

describe('isVerifiedWiresharkVersion', () => {
  it('3 系と 4 系を確かめた版とする', () => {
    expect(isVerifiedWiresharkVersion('3.6.2')).toBe(true);
    expect(isVerifiedWiresharkVersion('4.4.1')).toBe(true);
    expect(isVerifiedWiresharkVersion('2.6.10')).toBe(false);
    expect(isVerifiedWiresharkVersion('5.0.0')).toBe(false);
  });
});

describe('表示フィルタ', () => {
  it('省くと全パケットを数える', () => {
    expect(protocolHierarchyArgs('a.pcap')).toEqual(['-n', '-q', '-r', 'a.pcap', '-z', 'io,phs']);
    expect(flowFieldsArgs('a.pcap')).not.toContain('-Y');
  });

  it('プロトコル別は io,phs の後ろに、パケットごとは -Y で同じ条件を渡す', () => {
    expect(protocolHierarchyArgs('a.pcap', 'tcp.port == 443')).toContain('io,phs,tcp.port == 443');
    const args = flowFieldsArgs('a.pcap', 'tcp.port == 443');
    expect(args[args.indexOf('-Y') + 1]).toBe('tcp.port == 443');
  });

  it('空白だけのフィルタは付けない', () => {
    expect(protocolHierarchyArgs('a.pcap', '  ')).toContain('io,phs');
    expect(flowFieldsArgs('a.pcap', '  ')).not.toContain('-Y');
  });
});
