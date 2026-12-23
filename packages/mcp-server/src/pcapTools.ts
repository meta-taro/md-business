/**
 * read_pcap — ワークスペースの PCAP を、件数・プロトコル別・会話別の概況にして返す。
 * -----------------------------------------------------------------------------
 * 解析は利用者の環境にある tshark / capinfos に任せる（同梱しない理由は wireshark.ts）。
 * 返すのは概況だけで、パケットの中身（ペイロード）も PCAP そのものも返さない。
 * 後から同じものを見たと言えるよう、ファイルの SHA-256 と使ったフィルタを添える。
 *
 * 実行は引数配列のまま渡してシェルを介さない。フィルタは tshark の表示フィルタとして
 * そのまま渡るが、シェルを通らないので区切り文字で別のコマンドにはならない。
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { maskRecord, type SecretKind } from './maskSecrets.js';
import type { MaskCounts } from './harTools.js';
import {
  CAPINFOS_ARGS,
  flowFieldsArgs,
  isVerifiedWiresharkVersion,
  parseCapinfosTable,
  parseProtocolHierarchy,
  protocolHierarchyArgs,
  summarizeFlows,
  type CapinfosSummary,
  type FlowSummary,
  type ProtocolStat,
} from './pcap.js';
import { PCAP_VIEWS, parsePcapView, pcapViewArgs, type PcapRow, type PcapView } from './pcapViews.js';
import type { DocumentStore } from './store.js';
import type { ToolError } from './tools.js';
import { detectWireshark, type WiresharkExecResult, type WiresharkFound, type WiresharkPlatform } from './wireshark.js';
import { safeRelativePath } from './workspacePath.js';

export interface PcapExecResult extends WiresharkExecResult {
  /** 時間切れ・出力の上限超えで打ち切ったとき。 */
  timedOut?: boolean;
}

/** 子プロセスを起動する部分（テストで差し替えられるよう分けてある）。 */
export type PcapExec = (file: string, args: string[]) => Promise<PcapExecResult>;

export const READ_PCAP_DEFAULT_LIMIT = 20;
export const READ_PCAP_MAX_LIMIT = 200;

/** 解析 1 回の待ち時間。大きなキャプチャはこれで切れる前提で、範囲を絞ってもらう。 */
const TIMEOUT_MS = 120_000;
/** パケットごとの出力を受ける上限。超えたら時間切れと同じく範囲を絞ってもらう。 */
const MAX_BUFFER = 64 * 1024 * 1024;

const HTTPS_NOTE =
  'HTTPS（TLS）の本文は暗号化されているため読めません。分かるのは誰と誰が・いつ・どれだけやり取りしたかまでです。';

export interface ReadPcapInput {
  path: string;
  /** tshark の表示フィルタ（例 `tcp.port == 443`）。 */
  filter?: string;
  /** エンドポイント別・会話別に返す件数の上限。 */
  limit?: number;
}

export interface ReadPcapDeps {
  platform: WiresharkPlatform;
  /** tshark / capinfos の置いてあるフォルダ（利用者が指定したとき）。 */
  directory?: string;
  exec?: PcapExec;
}

export interface ReadPcapOk {
  ok: true;
  path: string;
  /** ファイルの中身の SHA-256（16 進）。 */
  sha256: string;
  filter: string | null;
  tshark: { version: string; verified: boolean };
  capture: CapinfosSummary;
  protocols: ProtocolStat[];
  flows: FlowSummary;
  notes: string[];
  /** 伏せた件数（種別ごと）。 */
  masked: MaskCounts;
}

export interface ReadPcapViewInput extends ReadPcapInput {
  view: PcapView;
}

export interface ReadPcapViewOk {
  ok: true;
  path: string;
  sha256: string;
  view: PcapView;
  filter: string | null;
  tshark: { version: string; verified: boolean };
  /** 記録の順。上限で切ってある。 */
  rows: PcapRow[];
  /** 切る前の件数。 */
  count: number;
  truncated: boolean;
  notes: string[];
  masked: MaskCounts;
}

const defaultExec: PcapExec = (file, args) =>
  new Promise((resolve) => {
    execFile(
      file,
      args,
      { encoding: 'utf8', timeout: TIMEOUT_MS, maxBuffer: MAX_BUFFER, windowsHide: true },
      (error, stdout, stderr) => {
        const timedOut =
          error !== null &&
          (error.killed === true || (error as { code?: unknown }).code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER');
        resolve({ ok: error === null, stdout, stderr: stderr || (error?.message ?? ''), timedOut });
      },
    );
  });

function sha256Of(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(file)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('hex')));
  });
}

/** 伏せ字をかけて元と同じ形で返す（構造は変えない）。 */
function mask<T>(value: T, counts: MaskCounts): T {
  const result = maskRecord(value);
  for (const [kind, count] of Object.entries(result.counts)) {
    const key = kind as SecretKind;
    counts[key] = (counts[key] ?? 0) + count;
  }
  return result.value as T;
}

/** 道具のエラー文には実パスが入るので、ワークスペースからの相対パスへ戻してから返す。 */
function failure(tool: string, r: PcapExecResult, real: string, relativePath: string): ToolError {
  if (r.timedOut === true) {
    return {
      ok: false,
      error: `${tool} の解析が時間内に終わりませんでした。filter で範囲を絞ってください（例 ip.addr == 10.0.0.2 / tcp.port == 443 / frame.time >= "2025-12-10 12:00:00"）。`,
    };
  }
  const detail = r.stderr.split(real).join(relativePath).trim();
  return { ok: false, error: `${relativePath} を ${tool} で読めませんでした: ${detail}` };
}

interface Prepared {
  relative: string;
  real: string;
  limit: number;
  filter: string | null;
  exec: PcapExec;
  tshark: WiresharkFound;
  capinfos: WiresharkFound;
}

/** 概況・抽出に共通の下ごしらえ（入力の確かめ・道具の検出）。 */
async function prepare(
  store: DocumentStore,
  input: ReadPcapInput,
  deps: ReadPcapDeps,
): Promise<Prepared | ToolError> {
  const safe = safeRelativePath(input.path);
  if (!safe.ok) return { ok: false, error: safe.reason };
  const limit = input.limit ?? READ_PCAP_DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > READ_PCAP_MAX_LIMIT) {
    return { ok: false, error: `limit は 1 〜 ${READ_PCAP_MAX_LIMIT} の整数で指定してください: ${String(input.limit)}` };
  }
  if (!(await store.exists(safe.relative))) {
    return { ok: false, error: `ファイルが見つかりません: ${safe.relative}` };
  }
  if (store.resolvePath === undefined) {
    return { ok: false, error: 'この接続はファイルの実体を持たないため、PCAP を tshark へ渡せません。' };
  }

  const real = await store.resolvePath(safe.relative);
  const exec = deps.exec ?? defaultExec;
  const detected = await detectWireshark({
    platform: deps.platform,
    exec,
    ...(deps.directory !== undefined ? { directory: deps.directory } : {}),
  });
  if (!detected.ok || detected.tshark === null || detected.capinfos === null) {
    return { ok: false, error: detected.guide ?? '' };
  }
  return {
    relative: safe.relative,
    real,
    limit,
    filter: input.filter?.trim() || null,
    exec,
    tshark: detected.tshark,
    capinfos: detected.capinfos,
  };
}

function versionNotes(version: string): { verified: boolean; notes: string[] } {
  const verified = isVerifiedWiresharkVersion(version);
  const notes = [HTTPS_NOTE];
  if (!verified) {
    notes.push(`tshark ${version} は出力の形を確かめていない版です。数が合わないときは 3 系か 4 系で読み直してください。`);
  }
  return { verified, notes };
}

/** ワークスペースの PCAP / PCAPNG を概況にする。 */
export async function readPcap(
  store: DocumentStore,
  input: ReadPcapInput,
  deps: ReadPcapDeps,
): Promise<ReadPcapOk | ToolError> {
  const p = await prepare(store, input, deps);
  if ('ok' in p) return p;

  const sha256 = await sha256Of(p.real);
  const filterArg = p.filter ?? undefined;

  const info = await p.exec(p.capinfos.path, [...CAPINFOS_ARGS, p.real]);
  if (!info.ok) return failure('capinfos', info, p.real, p.relative);
  const capture = parseCapinfosTable(info.stdout);
  if (capture === null) {
    return { ok: false, error: `${p.relative} を capinfos で読めませんでした（キャプチャファイルではない可能性があります）。` };
  }

  const phs = await p.exec(p.tshark.path, protocolHierarchyArgs(p.real, filterArg));
  if (!phs.ok) return failure('tshark', phs, p.real, p.relative);
  const fields = await p.exec(p.tshark.path, flowFieldsArgs(p.real, filterArg));
  if (!fields.ok) return failure('tshark', fields, p.real, p.relative);

  const version = p.tshark.version;
  const { verified, notes } = versionNotes(version);
  const masked: MaskCounts = {};
  return {
    ok: true,
    path: p.relative,
    sha256,
    filter: mask(p.filter, masked),
    tshark: { version, verified },
    capture,
    protocols: parseProtocolHierarchy(phs.stdout),
    flows: mask(summarizeFlows(fields.stdout, p.limit), masked),
    notes,
    masked,
  };
}

/**
 * HTTP / DNS / TLS / TCP の観点で、当たるパケットを 1 行ずつ抜き出す。
 * 概況の集計は走らせず、tshark の抽出 1 回で済ませる。
 */
export async function readPcapView(
  store: DocumentStore,
  input: ReadPcapViewInput,
  deps: ReadPcapDeps,
): Promise<ReadPcapViewOk | ToolError> {
  if (!Object.hasOwn(PCAP_VIEWS, input.view)) {
    return { ok: false, error: `view は ${Object.keys(PCAP_VIEWS).join(' / ')} のどれかで指定してください: ${String(input.view)}` };
  }
  const p = await prepare(store, input, deps);
  if ('ok' in p) return p;

  const sha256 = await sha256Of(p.real);
  const out = await p.exec(p.tshark.path, pcapViewArgs(input.view, p.real, p.filter ?? undefined));
  if (!out.ok) return failure('tshark', out, p.real, p.relative);

  const version = p.tshark.version;
  const { verified, notes } = versionNotes(version);
  const extracted = parsePcapView(input.view, out.stdout, p.limit);
  const masked: MaskCounts = {};
  return {
    ok: true,
    path: p.relative,
    sha256,
    view: input.view,
    filter: mask(p.filter, masked),
    tshark: { version, verified },
    rows: mask(extracted.rows, masked),
    count: extracted.count,
    truncated: extracted.truncated,
    notes,
    masked,
  };
}
