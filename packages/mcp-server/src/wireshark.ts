/**
 * tshark / capinfos（Wireshark 同梱の CLI）を利用者の環境から探す。
 * -----------------------------------------------------------------------------
 * PCAP の解析は tshark に頼るしかないが、tshark は同梱しない（GPL-2.0 のため MIT の
 * インストーラへ入れられず、Windows では再配布の制限がある Npcap も要る）。
 * そこで入っているものを探して使い、無ければ落ちずに入れ方を返す。
 *
 * 探す順は「利用者が指定した場所 → PATH → OS ごとの既定の場所」。
 * 実行は引数配列のまま渡してシェルを介さない（既定の場所は空白を含む）。
 * 見つかったかは `-v` の 1 行目から版が読めたかで決める。動いても版が読めないものは
 * 別の実行ファイルの可能性があるので、見つかったことにしない。
 */
import { execFile } from 'node:child_process';
import path from 'node:path';

export type WiresharkTool = 'tshark' | 'capinfos';

/** 検出で区別する OS。process.platform のうち、ここで振る舞いが変わるもの以外は Linux と同じ扱い。 */
export type WiresharkPlatform = 'win32' | 'darwin' | 'linux';

export interface WiresharkExecResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

/** 子プロセスを起動する部分（テストで差し替えられるよう分けてある）。 */
export type WiresharkExec = (file: string, args: string[]) => Promise<WiresharkExecResult>;

export interface WiresharkFound {
  /** 実際に起動できた実行ファイル（PATH で見つかったときは名前のまま）。 */
  path: string;
  /** `-v` から読んだ版（例 4.2.5）。 */
  version: string;
}

export interface WiresharkDetection {
  /** tshark と capinfos の両方が見つかったか。 */
  ok: boolean;
  tshark: WiresharkFound | null;
  capinfos: WiresharkFound | null;
  /** どちらかが見つからないときの入れ方。 */
  guide?: string;
}

export interface DetectWiresharkOptions {
  platform: WiresharkPlatform;
  /** 利用者が指定した、実行ファイルの置いてあるフォルダ。 */
  directory?: string;
  exec?: WiresharkExec;
}

/** 版を聞くだけなので長くは待たない。 */
const TIMEOUT_MS = 10_000;

const DEFAULT_DIRECTORY: Partial<Record<WiresharkPlatform, string>> = {
  win32: 'C:\\Program Files\\Wireshark',
  darwin: '/Applications/Wireshark.app/Contents/MacOS',
};

const VERSION_LINE = /^\S+ \(Wireshark\) (\d+\.\d+\.\d+)/;

/** `tshark -v` / `capinfos -v` の 1 行目から版を取る。読めなければ null。 */
export function parseWiresharkVersion(stdout: string): string | null {
  const first = stdout.split(/\r?\n/, 1)[0] ?? '';
  return VERSION_LINE.exec(first.trim())?.[1] ?? null;
}

/** 実行ファイルのパスを OS の流儀で組む（テストが実行環境の OS に左右されないように）。 */
function executableIn(directory: string, tool: WiresharkTool, platform: WiresharkPlatform): string {
  return platform === 'win32' ? path.win32.join(directory, `${tool}.exe`) : path.posix.join(directory, tool);
}

/** 試す順に並べた候補。 */
export function wiresharkCandidates(
  tool: WiresharkTool,
  platform: WiresharkPlatform,
  directory?: string,
): string[] {
  const candidates: string[] = [];
  if (directory !== undefined && directory.trim() !== '') {
    candidates.push(executableIn(directory.trim(), tool, platform));
  }
  candidates.push(tool);
  const fallback = DEFAULT_DIRECTORY[platform];
  if (fallback !== undefined) candidates.push(executableIn(fallback, tool, platform));
  return candidates;
}

/** 見つからなかったときに返す入れ方。 */
export function installGuide(platform: WiresharkPlatform): string {
  const head =
    'PCAP を読むには tshark と capinfos（Wireshark に含まれる CLI）が要ります。' +
    'ライセンスの都合で md-business には同梱していません。';
  const tail = '入れた場所が上で見つからない場合は、実行ファイルのあるフォルダを指定してください。';
  switch (platform) {
    case 'win32':
      return `${head}\nhttps://www.wireshark.org/download.html から Windows 版を入れてください（部品の選択で「TShark」を外さない）。既定では C:\\Program Files\\Wireshark に入ります。\n${tail}`;
    case 'darwin':
      return `${head}\nhttps://www.wireshark.org/download.html の macOS 版を入れるか、Homebrew で brew install --cask wireshark を実行してください。\n${tail}`;
    case 'linux':
      return `${head}\nDebian / Ubuntu は sudo apt install tshark、Fedora は sudo dnf install wireshark-cli で入ります。\n${tail}`;
  }
}

const defaultExec: WiresharkExec = (file, args) =>
  new Promise((resolve) => {
    execFile(file, args, { encoding: 'utf8', timeout: TIMEOUT_MS, windowsHide: true }, (error, stdout, stderr) => {
      // 未導入（spawn 失敗）も非 0 終了も、ここでは「この候補では無かった」で足りる。
      resolve({ ok: error === null, stdout, stderr: stderr || (error?.message ?? '') });
    });
  });

async function findTool(
  tool: WiresharkTool,
  options: DetectWiresharkOptions,
  exec: WiresharkExec,
): Promise<WiresharkFound | null> {
  for (const candidate of wiresharkCandidates(tool, options.platform, options.directory)) {
    const r = await exec(candidate, ['-v']);
    if (!r.ok) continue;
    const version = parseWiresharkVersion(r.stdout);
    if (version !== null) return { path: candidate, version };
  }
  return null;
}

/** tshark と capinfos を探す。見つからなくても例外は投げない。 */
export async function detectWireshark(options: DetectWiresharkOptions): Promise<WiresharkDetection> {
  const exec = options.exec ?? defaultExec;
  const tshark = await findTool('tshark', options, exec);
  const capinfos = await findTool('capinfos', options, exec);
  const ok = tshark !== null && capinfos !== null;
  return ok ? { ok, tshark, capinfos } : { ok, tshark, capinfos, guide: installGuide(options.platform) };
}

/** process.platform を検出で区別する OS へ寄せる。 */
export function toWiresharkPlatform(platform: NodeJS.Platform): WiresharkPlatform {
  return platform === 'win32' || platform === 'darwin' ? platform : 'linux';
}
