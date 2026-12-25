import { describe, it, expect } from 'vitest';
import {
  detectWireshark,
  installGuide,
  parseWiresharkVersion,
  toWiresharkPlatform,
  wiresharkCandidates,
  type WiresharkExec,
} from './wireshark.js';

describe('parseWiresharkVersion', () => {
  it('tshark -v の 1 行目から版を取る', () => {
    expect(
      parseWiresharkVersion('TShark (Wireshark) 4.2.5 (v4.2.5-0-g4aa814ac25a1).\n\nCopyright 1998-2024\n'),
    ).toBe('4.2.5');
  });

  it('capinfos -v も同じ形で読める', () => {
    expect(parseWiresharkVersion('Capinfos (Wireshark) 3.6.2 (Git v3.6.2 packaged as 3.6.2-2)\n')).toBe(
      '3.6.2',
    );
  });

  it('版が読めなければ null', () => {
    expect(parseWiresharkVersion('')).toBeNull();
    expect(parseWiresharkVersion('command not found')).toBeNull();
  });
});

describe('wiresharkCandidates', () => {
  it('Windows は PATH の名前の次に既定の場所（空白を含むパス）を見る', () => {
    expect(wiresharkCandidates('tshark', 'win32')).toEqual([
      'tshark',
      'C:\\Program Files\\Wireshark\\tshark.exe',
    ]);
  });

  it('macOS はアプリの中の実行ファイルも見る', () => {
    expect(wiresharkCandidates('capinfos', 'darwin')).toEqual([
      'capinfos',
      '/Applications/Wireshark.app/Contents/MacOS/capinfos',
    ]);
  });

  it('Linux は PATH だけ', () => {
    expect(wiresharkCandidates('tshark', 'linux')).toEqual(['tshark']);
  });

  it('利用者が指定した場所を最初に見る', () => {
    expect(wiresharkCandidates('tshark', 'win32', 'D:\\tools\\Wireshark')).toEqual([
      'D:\\tools\\Wireshark\\tshark.exe',
      'tshark',
      'C:\\Program Files\\Wireshark\\tshark.exe',
    ]);
    expect(wiresharkCandidates('tshark', 'linux', '/opt/ws/bin')[0]).toBe('/opt/ws/bin/tshark');
  });
});

/** 渡したパスだけが「入っている」ことにする exec。 */
function fakeExec(installed: Record<string, string>): { exec: WiresharkExec; calls: string[][] } {
  const calls: string[][] = [];
  const exec: WiresharkExec = async (file, args) => {
    calls.push([file, ...args]);
    const out = installed[file];
    return out === undefined
      ? { ok: false, stdout: '', stderr: `spawn ${file} ENOENT` }
      : { ok: true, stdout: out, stderr: '' };
  };
  return { exec, calls };
}

describe('detectWireshark', () => {
  it('既定の場所にあれば、その場所と版を返す', async () => {
    const { exec, calls } = fakeExec({
      'C:\\Program Files\\Wireshark\\tshark.exe': 'TShark (Wireshark) 4.4.1 (v4.4.1).\n',
      'C:\\Program Files\\Wireshark\\capinfos.exe': 'Capinfos (Wireshark) 4.4.1 (v4.4.1)\n',
    });

    const r = await detectWireshark({ platform: 'win32', exec });

    expect(r.ok).toBe(true);
    expect(r.tshark).toEqual({ path: 'C:\\Program Files\\Wireshark\\tshark.exe', version: '4.4.1' });
    expect(r.capinfos).toEqual({ path: 'C:\\Program Files\\Wireshark\\capinfos.exe', version: '4.4.1' });
    expect(r.guide).toBeUndefined();
    // シェルを介さず、引数は配列で -v だけ
    expect(calls[0]).toEqual(['tshark', '-v']);
  });

  it('PATH で見つかれば既定の場所は見に行かない', async () => {
    const { exec, calls } = fakeExec({
      tshark: 'TShark (Wireshark) 4.2.5 (v4.2.5).\n',
      capinfos: 'Capinfos (Wireshark) 4.2.5 (v4.2.5)\n',
    });

    const r = await detectWireshark({ platform: 'linux', exec });

    expect(r.ok).toBe(true);
    expect(calls).toEqual([
      ['tshark', '-v'],
      ['capinfos', '-v'],
    ]);
  });

  it('入っていなければ落ちずに、その OS 向けの導入手順を返す', async () => {
    const { exec } = fakeExec({});

    const r = await detectWireshark({ platform: 'darwin', exec });

    expect(r.ok).toBe(false);
    expect(r.tshark).toBeNull();
    expect(r.capinfos).toBeNull();
    expect(r.guide).toBe(installGuide('darwin'));
  });

  it('動いても版が読めないものは見つかったことにしない', async () => {
    const { exec } = fakeExec({ tshark: 'something else\n', capinfos: 'something else\n' });

    const r = await detectWireshark({ platform: 'linux', exec });

    expect(r.ok).toBe(false);
    expect(r.tshark).toBeNull();
  });

  it('tshark だけあって capinfos が無い組み合わせも、無いほうを null で返す', async () => {
    const { exec } = fakeExec({ tshark: 'TShark (Wireshark) 4.2.5 (v4.2.5).\n' });

    const r = await detectWireshark({ platform: 'linux', exec });

    expect(r.ok).toBe(false);
    expect(r.tshark?.version).toBe('4.2.5');
    expect(r.capinfos).toBeNull();
    expect(r.guide).toBe(installGuide('linux'));
  });

  it('指定した場所を最初に試す', async () => {
    const { exec, calls } = fakeExec({
      '/opt/ws/bin/tshark': 'TShark (Wireshark) 4.0.0 (v4.0.0).\n',
      '/opt/ws/bin/capinfos': 'Capinfos (Wireshark) 4.0.0 (v4.0.0)\n',
    });

    const r = await detectWireshark({ platform: 'linux', exec, directory: '/opt/ws/bin' });

    expect(r.tshark?.path).toBe('/opt/ws/bin/tshark');
    expect(calls[0]).toEqual(['/opt/ws/bin/tshark', '-v']);
  });
});

describe('installGuide', () => {
  it('どの OS でも、同梱していないことと入れ方を書く', () => {
    for (const p of ['win32', 'darwin', 'linux'] as const) {
      const g = installGuide(p);
      expect(g).toContain('同梱していません');
      expect(g).toContain('tshark');
    }
    expect(installGuide('win32')).toContain('TShark');
    expect(installGuide('linux')).toContain('apt');
  });
});

describe('toWiresharkPlatform', () => {
  it('Windows と macOS 以外は Linux と同じ扱いにする', () => {
    expect(toWiresharkPlatform('win32')).toBe('win32');
    expect(toWiresharkPlatform('darwin')).toBe('darwin');
    expect(toWiresharkPlatform('freebsd')).toBe('linux');
  });
});
