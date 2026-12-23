/**
 * PCAP の観点別の抽出 — HTTP / DNS / TLS / TCP の欄を 1 パケット 1 行で読む純粋な層。
 * -----------------------------------------------------------------------------
 * 起動は呼ぶ側（pcapTools）が持ち、ここは引数の組み立てと出力の読み取りだけを持つ。
 *
 * 観点ごとに tool を分けず、read_pcap の `view` で切り替える。同じ抽出の切り口違いを
 * 別の tool にすると、呼ぶ側の選択が外れやすくなる。
 *
 * HTTP の観点は Authorization / Cookie の欄をそもそも取らない。伏せ字は後段でかけるが、
 * 取らないものは漏れない。
 */

export type PcapView = 'http' | 'dns' | 'tls' | 'tcp';

type FieldKind = 'text' | 'number' | 'boolean';

interface ViewField {
  /** tshark の欄名（`-e` に渡す）。 */
  field: string;
  /** 戻り値での名前。時刻・送り元・宛先は共通の名前に寄せる。 */
  key: string;
  kind: FieldKind;
}

interface ViewDefinition {
  /** その観点に当たるパケットだけを残す表示フィルタ。 */
  filter: string;
  fields: readonly ViewField[];
}

const text = (field: string, key: string): ViewField => ({ field, key, kind: 'text' });
const num = (field: string, key: string): ViewField => ({ field, key, kind: 'number' });
const bool = (field: string, key: string): ViewField => ({ field, key, kind: 'boolean' });

/** どの観点にも付く欄。送り元・宛先は IPv4 が空なら IPv6 から読む。 */
const COMMON: readonly ViewField[] = [
  num('frame.time_epoch', 'time'),
  text('ip.src', 'src'),
  text('ip.dst', 'dst'),
  text('ipv6.src', 'src6'),
  text('ipv6.dst', 'dst6'),
];

export const PCAP_VIEWS: Readonly<Record<PcapView, ViewDefinition>> = {
  http: {
    filter: 'http.request || http.response',
    fields: [
      ...COMMON,
      num('tcp.stream', 'stream'),
      text('http.request.method', 'method'),
      text('http.host', 'host'),
      text('http.request.uri', 'uri'),
      num('http.response.code', 'status'),
      num('http.time', 'elapsedSeconds'),
    ],
  },
  dns: {
    filter: 'dns',
    fields: [
      ...COMMON,
      bool('dns.flags.response', 'response'),
      text('dns.qry.name', 'name'),
      num('dns.qry.type', 'type'),
      num('dns.flags.rcode', 'rcode'),
      text('dns.a', 'a'),
      text('dns.aaaa', 'aaaa'),
      num('dns.time', 'elapsedSeconds'),
    ],
  },
  tls: {
    // ClientHello（行き先の名前が見える）と警告（失敗の理由が見える）だけを拾う。
    filter: 'tls.handshake.type == 1 || tls.alert_message',
    fields: [
      ...COMMON,
      num('tcp.stream', 'stream'),
      text('tls.handshake.extensions_server_name', 'serverName'),
      num('tls.handshake.type', 'handshakeType'),
      num('tls.alert_message.desc', 'alert'),
    ],
  },
  tcp: {
    // 再送・ゼロウィンドウなどの異常の印か、接続の切断（RST）があったものだけ。
    filter: 'tcp.analysis.flags || tcp.flags.reset == 1',
    fields: [
      ...COMMON,
      num('tcp.srcport', 'srcPort'),
      num('tcp.dstport', 'dstPort'),
      num('tcp.stream', 'stream'),
      bool('tcp.flags.reset', 'reset'),
      text('_ws.expert.message', 'note'),
    ],
  },
};

/** 空白だけのフィルタは「絞らない」と同じに扱う。 */
function activeFilter(filter: string | undefined): string | null {
  const trimmed = filter?.trim() ?? '';
  return trimmed === '' ? null : trimmed;
}

/**
 * 観点の欄を TSV で出させる引数。利用者のフィルタは括弧で包んで観点の条件と AND にする
 * （包まないと `a || b` の b 側が観点の外のパケットまで拾う）。
 */
export function pcapViewArgs(view: PcapView, file: string, filter?: string): string[] {
  const def = PCAP_VIEWS[view];
  const user = activeFilter(filter);
  const display = user === null ? `(${def.filter})` : `(${def.filter}) && (${user})`;
  return [
    '-n',
    '-r',
    file,
    '-Y',
    display,
    '-T',
    'fields',
    '-E',
    'separator=/t',
    '-E',
    'occurrence=f',
    ...def.fields.flatMap((f) => ['-e', f.field]),
  ];
}

export type PcapRowValue = string | number | boolean | null;

export interface PcapRow {
  /** ISO 8601（UTC）。読めなければ null。 */
  time: string | null;
  src: string | null;
  dst: string | null;
  [key: string]: PcapRowValue;
}

export interface PcapViewResult {
  /** 記録の順（時刻順）。上限で切ってある。 */
  rows: PcapRow[];
  /** 切る前の件数。 */
  count: number;
  truncated: boolean;
}

function readValue(raw: string, kind: FieldKind): PcapRowValue {
  const value = raw.split(',')[0]?.trim() ?? '';
  if (value === '') return null;
  if (kind === 'boolean') return value === '1' || value.toLowerCase() === 'true';
  if (kind === 'number') return /^-?\d+(\.\d+)?$/.test(value) ? Number(value) : null;
  return value;
}

function toRow(view: PcapView, cols: string[]): PcapRow {
  const values = new Map<string, PcapRowValue>();
  PCAP_VIEWS[view].fields.forEach((f, i) => values.set(f.key, readValue(cols[i] ?? '', f.kind)));
  const seconds = values.get('time');
  const row: PcapRow = {
    time: typeof seconds === 'number' ? new Date(Math.round(seconds * 1000)).toISOString() : null,
    src: (values.get('src') ?? values.get('src6') ?? null) as string | null,
    dst: (values.get('dst') ?? values.get('dst6') ?? null) as string | null,
  };
  for (const [key, value] of values) {
    if (['time', 'src', 'dst', 'src6', 'dst6'].includes(key)) continue;
    row[key] = value;
  }
  return row;
}

/** pcapViewArgs の出力を行にし、上限で切る。 */
export function parsePcapView(view: PcapView, stdout: string, limit: number): PcapViewResult {
  const lines = stdout.split(/\r?\n/).filter((l) => l.trim() !== '');
  return {
    rows: lines.slice(0, limit).map((l) => toRow(view, l.split('\t'))),
    count: lines.length,
    truncated: lines.length > limit,
  };
}
