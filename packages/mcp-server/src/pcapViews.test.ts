import { describe, expect, it } from 'vitest';
import { PCAP_VIEWS, parsePcapView, pcapViewArgs, type PcapView } from './pcapViews.js';

/** 観点の欄の並びどおりに 1 行を作る。 */
function line(view: PcapView, values: Record<string, string>): string {
  return PCAP_VIEWS[view].fields.map((f) => values[f.field] ?? '').join('\t');
}

describe('pcapViewArgs', () => {
  it('観点の条件で絞り、欄を TSV で出させる（名前解決はしない）', () => {
    const args = pcapViewArgs('dns', '/cap.pcap');
    expect(args.slice(0, 3)).toEqual(['-n', '-r', '/cap.pcap']);
    expect(args[args.indexOf('-Y') + 1]).toBe(`(${PCAP_VIEWS.dns.filter})`);
    expect(args).toContain('separator=/t');
    for (const f of PCAP_VIEWS.dns.fields) expect(args).toContain(f.field);
  });

  it('利用者のフィルタは括弧で包んで観点の条件と AND にする（|| で観点の外へ出られない）', () => {
    const args = pcapViewArgs('http', '/cap.pcap', 'ip.addr == 10.0.0.2 || 1');
    expect(args[args.indexOf('-Y') + 1]).toBe(`(${PCAP_VIEWS.http.filter}) && (ip.addr == 10.0.0.2 || 1)`);
  });

  it('空白だけのフィルタは付けない', () => {
    const args = pcapViewArgs('tls', '/cap.pcap', '   ');
    expect(args[args.indexOf('-Y') + 1]).toBe(`(${PCAP_VIEWS.tls.filter})`);
  });

  it('HTTP の観点は Authorization / Cookie の欄を取らない', () => {
    const fields = PCAP_VIEWS.http.fields.map((f) => f.field).join(' ');
    expect(fields).not.toMatch(/authorization|cookie/i);
  });
});

describe('parsePcapView', () => {
  it('時刻を ISO に、送り元と宛先を IPv4 / IPv6 のどちらからでも読む', () => {
    const out = [
      line('dns', { 'frame.time_epoch': '1765400000.250000', 'ip.src': '10.0.0.2', 'ip.dst': '10.0.0.53', 'dns.qry.name': 'example.com' }),
      line('dns', { 'frame.time_epoch': '1765400001', 'ipv6.src': 'fe80::1', 'ipv6.dst': 'fe80::53', 'dns.qry.name': 'example.org' }),
    ].join('\n');

    const r = parsePcapView('dns', out, 20);

    expect(r.rows[0]).toMatchObject({ time: '2025-12-10T20:53:20.250Z', src: '10.0.0.2', dst: '10.0.0.53', name: 'example.com' });
    expect(r.rows[1]).toMatchObject({ src: 'fe80::1', dst: 'fe80::53', name: 'example.org' });
  });

  it('空の欄は null にする（記号で埋めない）', () => {
    const r = parsePcapView('http', line('http', { 'ip.src': '10.0.0.2', 'ip.dst': '10.0.0.9', 'http.request.method': 'GET' }), 20);
    expect(r.rows[0]?.status).toBeNull();
    expect(r.rows[0]?.method).toBe('GET');
  });

  it('真偽の欄は版で 1 / True のどちらでも出るので、どちらも true に読む', () => {
    const out = [
      line('tcp', { 'ip.src': 'a', 'ip.dst': 'b', 'tcp.flags.reset': '1' }),
      line('tcp', { 'ip.src': 'a', 'ip.dst': 'b', 'tcp.flags.reset': 'True' }),
      line('tcp', { 'ip.src': 'a', 'ip.dst': 'b', 'tcp.flags.reset': 'False' }),
    ].join('\n');
    expect(parsePcapView('tcp', out, 20).rows.map((r) => r.reset)).toEqual([true, true, false]);
  });

  it('数の欄は数にする', () => {
    const r = parsePcapView('http', line('http', { 'ip.src': 'a', 'ip.dst': 'b', 'http.response.code': '500', 'http.time': '1.25' }), 20);
    expect(r.rows[0]).toMatchObject({ status: 500, elapsedSeconds: 1.25 });
  });

  it('上限を超えたら先頭から切り、切る前の件数と切ったことを返す', () => {
    const out = ['1', '2', '3'].map((n) => line('dns', { 'ip.src': n, 'ip.dst': 'x' })).join('\n');
    const r = parsePcapView('dns', out, 2);
    expect(r.rows.map((row) => row.src)).toEqual(['1', '2']);
    expect(r.count).toBe(3);
    expect(r.truncated).toBe(true);
  });

  it('空の出力は 0 件で、切っていない', () => {
    expect(parsePcapView('tls', '\n', 20)).toEqual({ rows: [], count: 0, truncated: false });
  });

  it('観点の名前は 4 つ（http / dns / tls / tcp）', () => {
    expect(Object.keys(PCAP_VIEWS).sort()).toEqual(['dns', 'http', 'tcp', 'tls']);
  });
});
