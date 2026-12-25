/**
 * PCAP の概況 — capinfos / tshark の出力を読む純粋な層。
 * -----------------------------------------------------------------------------
 * 起動は呼ぶ側（pcapTools）が持ち、ここは引数の組み立てと出力の読み取りだけを持つ。
 * tshark の無い環境でも出力の形をテストで固定できるように分けてある。
 *
 * エンドポイント別・会話別は `-z endpoints` / `-z conv` の表を読まず、パケットごとの
 * フィールドを自前で数える。表の桁揃えや単位（kB / MB）は版で変わるが、`-T fields` の
 * 値は生の数のまま出るので、版差を受けにくい。
 */

/** capinfos: 表形式（-T）・生の数値（-M）・エポック秒（-S）で、件数・大きさ・期間・最初と最後の時刻。 */
export const CAPINFOS_ARGS: readonly string[] = ['-T', '-M', '-S', '-c', '-s', '-u', '-a', '-e'];

/** tshark が 1 パケットごとに出すフィールド（この順に並ぶ）。 */
export const FLOW_FIELDS = [
  'frame.len',
  'ip.src',
  'ip.dst',
  'ipv6.src',
  'ipv6.dst',
  'tcp.srcport',
  'tcp.dstport',
  'udp.srcport',
  'udp.dstport',
] as const;

type FlowField = (typeof FLOW_FIELDS)[number];

/** 空白だけのフィルタは「絞らない」と同じに扱う。 */
function activeFilter(filter: string | undefined): string | null {
  const trimmed = filter?.trim() ?? '';
  return trimmed === '' ? null : trimmed;
}

/**
 * プロトコル別の集計（名前解決はしない＝外へ DNS を引きに行かない）。
 * 表示フィルタは `io,phs` の後ろに付けると、その条件に当たったパケットだけを数える。
 */
export function protocolHierarchyArgs(file: string, filter?: string): string[] {
  const f = activeFilter(filter);
  return ['-n', '-q', '-r', file, '-z', f === null ? 'io,phs' : `io,phs,${f}`];
}

/**
 * パケットごとのフィールド。表示フィルタは `-Y` で渡す（プロトコル別と同じ条件で数える）。
 * `occurrence=f` で、トンネルなどで同じフィールドが重なったときは外側の 1 つだけを取る。
 */
export function flowFieldsArgs(file: string, filter?: string): string[] {
  const f = activeFilter(filter);
  return [
    '-n',
    '-r',
    file,
    ...(f === null ? [] : ['-Y', f]),
    '-T',
    'fields',
    '-E',
    'separator=/t',
    '-E',
    'occurrence=f',
    ...FLOW_FIELDS.flatMap((f) => ['-e', f]),
  ];
}

export interface CapinfosSummary {
  packets: number;
  fileBytes: number | null;
  durationSeconds: number | null;
  /** ISO 8601（UTC）。パケットが無いときは null。 */
  firstPacket: string | null;
  lastPacket: string | null;
}

function toNumber(value: string | undefined): number | null {
  if (value === undefined) return null;
  const trimmed = value.trim();
  if (trimmed === '' || !/^-?\d+(\.\d+)?$/.test(trimmed)) return null;
  return Number(trimmed);
}

function epochToIso(value: string | undefined): string | null {
  const seconds = toNumber(value);
  return seconds === null ? null : new Date(Math.round(seconds * 1000)).toISOString();
}

/**
 * `capinfos -T` の見出し行と値の行を読む。
 * 時刻の見出しは版で名前が違う（First packet time / Start time）ので両方見る。
 * ファイル名の列は手元の絶対パスなので読まない。件数が読めなければ null を返し、0 件と区別する。
 */
export function parseCapinfosTable(stdout: string): CapinfosSummary | null {
  const lines = stdout.split(/\r?\n/).filter((l) => l.trim() !== '');
  const header = lines[0]?.split('\t');
  const values = lines[1]?.split('\t');
  if (header === undefined || values === undefined) return null;
  const cell = (...names: string[]): string | undefined => {
    for (const name of names) {
      const i = header.findIndex((h) => h.trim() === name);
      if (i >= 0) return values[i];
    }
    return undefined;
  };
  const packets = toNumber(cell('Number of packets'));
  if (packets === null) return null;
  return {
    packets,
    fileBytes: toNumber(cell('File size (bytes)')),
    durationSeconds: toNumber(cell('Capture duration (seconds)')),
    firstPacket: epochToIso(cell('First packet time', 'Start time')),
    lastPacket: epochToIso(cell('Last packet time', 'End time')),
  };
}

export interface ProtocolStat {
  protocol: string;
  /** 字下げの深さ（0 が最上位）。上の行の中に含まれる。 */
  depth: number;
  frames: number;
  bytes: number;
}

const PHS_LINE = /^( *)(\S+)\s+frames:(\d+)\s+bytes:(\d+)/;

/** `tshark -z io,phs` の表を読む。字下げは 2 桁で 1 段。 */
export function parseProtocolHierarchy(stdout: string): ProtocolStat[] {
  const stats: ProtocolStat[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const m = PHS_LINE.exec(line);
    if (m === null) continue;
    stats.push({
      protocol: m[2] ?? '',
      depth: Math.floor((m[1] ?? '').length / 2),
      frames: Number(m[3]),
      bytes: Number(m[4]),
    });
  }
  return stats;
}

export interface EndpointStat {
  address: string;
  packets: number;
  bytes: number;
}

export interface ConversationStat {
  /** ポートが読めたものは tcp / udp、読めなければ ip（ICMP など）。 */
  transport: 'tcp' | 'udp' | 'ip';
  /** 最初に見えたパケットの送り元。 */
  a: string;
  b: string;
  packets: number;
  bytes: number;
}

export interface FlowSummary {
  /** バイトの多い順。上限で切ってある。 */
  endpoints: EndpointStat[];
  /** 切る前の件数。 */
  endpointCount: number;
  conversations: ConversationStat[];
  conversationCount: number;
  /** IP を持たないパケット（ARP など）の数。 */
  nonIpPackets: number;
  truncated: boolean;
}

/** ポートを添えた端点。IPv6 はコロンと紛れるので角括弧で包む。 */
function withPort(address: string, port: string): string {
  return address.includes(':') ? `[${address}]:${port}` : `${address}:${port}`;
}

function bump<T extends { packets: number; bytes: number }>(map: Map<string, T>, key: string, init: () => T, bytes: number): void {
  const current = map.get(key) ?? init();
  map.set(key, { ...current, packets: current.packets + 1, bytes: current.bytes + bytes });
}

function byBytes<T extends { bytes: number }>(a: T, b: T): number {
  return b.bytes - a.bytes;
}

/** パケットごとのフィールド（flowFieldsArgs の出力）を、エンドポイント別・会話別に数える。 */
export function summarizeFlows(stdout: string, limit: number): FlowSummary {
  const endpoints = new Map<string, EndpointStat>();
  const conversations = new Map<string, ConversationStat>();
  let nonIpPackets = 0;

  for (const line of stdout.split(/\r?\n/)) {
    if (line.trim() === '') continue;
    const cols = line.split('\t');
    const get = (f: FlowField): string => (cols[FLOW_FIELDS.indexOf(f)] ?? '').split(',')[0]?.trim() ?? '';
    const bytes = toNumber(get('frame.len')) ?? 0;
    const src = get('ip.src') || get('ipv6.src');
    const dst = get('ip.dst') || get('ipv6.dst');
    if (src === '' || dst === '') {
      nonIpPackets += 1;
      continue;
    }

    for (const address of [src, dst]) {
      bump(endpoints, address, () => ({ address, packets: 0, bytes: 0 }), bytes);
    }

    const tcp = get('tcp.srcport') !== '' && get('tcp.dstport') !== '';
    const udp = !tcp && get('udp.srcport') !== '' && get('udp.dstport') !== '';
    const transport: ConversationStat['transport'] = tcp ? 'tcp' : udp ? 'udp' : 'ip';
    const from = tcp ? withPort(src, get('tcp.srcport')) : udp ? withPort(src, get('udp.srcport')) : src;
    const to = tcp ? withPort(dst, get('tcp.dstport')) : udp ? withPort(dst, get('udp.dstport')) : dst;
    // 往きと帰りを同じ会話にするため、鍵だけは端点を並べ替えてから作る。
    const key = `${transport} ${[from, to].sort().join(' ')}`;
    bump(conversations, key, () => ({ transport, a: from, b: to, packets: 0, bytes: 0 }), bytes);
  }

  const allEndpoints = [...endpoints.values()].sort(byBytes);
  const allConversations = [...conversations.values()].sort(byBytes);
  return {
    endpoints: allEndpoints.slice(0, limit),
    endpointCount: allEndpoints.length,
    conversations: allConversations.slice(0, limit),
    conversationCount: allConversations.length,
    nonIpPackets,
    truncated: allEndpoints.length > limit || allConversations.length > limit,
  };
}

/** 出力の形を確かめた版（3 系・4 系）。外れても実行はし、未検証と添えるだけ。 */
export function isVerifiedWiresharkVersion(version: string): boolean {
  const major = Number(version.split('.')[0]);
  return major === 3 || major === 4;
}
