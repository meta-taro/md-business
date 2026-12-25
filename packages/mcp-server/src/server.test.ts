import { describe, it, expect } from 'vitest';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { createServer, SERVER_NAME } from './server.js';
import type { GitRunner, GitRunResult } from './gitTools.js';
import type { ToolLogEntry } from './toolLog.js';
import { MemoryDocumentStore } from './store.js';

/**
 * server.ts は「zod で入力宣言 → 検証済みツール関数へ配線」する層。ロジックは各ツールの
 * 単体テストで担保済みなので、ここは配線が実際に動くこと＝InMemoryTransport 越しに
 * Client.callTool → コールバック → ツール関数 → テキスト結果が往復することを見る。
 */

// templates/invoice/standard.md の frontmatter（schemaVersion: invoice/v1・ajv 妥当）
const VALID_INVOICE = `---
schemaVersion: invoice/v1
invoiceNumber: INV-2026-0001
issueDate: "2026-06-30"
dueDate: "2026-07-31"
issuer:
  name: 株式会社サンプル発行元
  registrationNumber: T1234567890123
  postalCode: 100-0001
  address: 東京都千代田区千代田1-1
  tel: 03-0000-0000
  email: billing@example.com
recipient:
  name: 株式会社サンプル受領先
  honorific: 御中
  postalCode: 150-0001
  address: 東京都渋谷区神宮前1-1
items:
  - name: 業務委託費
    quantity: 1
    unit: 式
    unitPrice: 500000
    taxRate: 10
taxSummary:
  standard:
    rate: 10
    subtotal: 500000
    tax: 50000
  reduced:
    rate: 8
    subtotal: 0
    tax: 0
  exempt:
    rate: 0
    subtotal: 0
    tax: 0
totals:
  subtotal: 500000
  tax: 50000
  total: 550000
---

# 請求書

本文。`;

/** 検証シートの最小 TSV（型付きヘッダ + データ 1 行）。 */
const SHEET_TSV = 'No.:number\t項目!\t結果:enum(OK|NG)\n1\t新規登録\tOK\n';

/** 行 ID 列を持つ検証シート。行 index ではなく ID で行を指す。 */
const ID_SHEET_TSV =
  [
    '#! md-business:test-spec-tsv/v1',
    '#@ rowid _id',
    'No.:number\t項目!\t結果:enum(OK|NG)\t_id',
    '1\t新規登録\tOK\traaaaaaaaaaaa',
  ].join('\n') + '\n';

/** InMemoryTransport でサーバーへ繋いだ Client を返す。 */
async function connect(store: MemoryDocumentStore): Promise<Client> {
  const server = createServer(store);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  return client;
}

/** 接続先を名乗れる store（実ファイル版と同じく `getRoot` を持つ）。 */
class Rooted extends MemoryDocumentStore {
  constructor(private readonly rootPath: string) {
    super();
  }
  getRoot(): string {
    return this.rootPath;
  }
}

/** onLog をスパイしつつ繋いだ Client と、蓄積した操作ログ配列を返す（時刻は固定）。 */
async function connectWithLog(
  store: MemoryDocumentStore,
): Promise<{ client: Client; logs: ToolLogEntry[] }> {
  const logs: ToolLogEntry[] = [];
  const server = createServer(store, { onLog: (e) => logs.push(e), now: () => 12345 });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  return { client, logs };
}

/** CallToolResult のテキスト content を JSON パースして取り出す。 */
function parse(result: CallToolResult): { text: unknown; isError: boolean } {
  const first = result.content[0];
  if (first === undefined || first.type !== 'text') throw new Error('text content が無い');
  return { text: JSON.parse(first.text), isError: result.isError === true };
}

describe('createServer / MCP 配線', () => {
  it('list_tools で P0 ツール一式を公開する', async () => {
    const client = await connect(new MemoryDocumentStore());
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'about_md_business',
      'aggregate',
      'append_tsv_row',
      'build_timeline',
      'check_tsv',
      'create_document',
      'data_to_table',
      'declare_web_mode',
      'filter_records',
      'get_schema',
      'list_schemas',
      'list_site_files',
      'read_data',
      'read_document',
      'read_har',
      'read_lines',
      'read_pcap',
      'read_site_file',
      'read_tsv',
      'save_evidence',
      'search_documents',
      'search_lines',
      'update_document',
      'update_tsv_row',
      'validate_document',
      'write_site_file',
    ]);
  });

  it('about_md_business は概要と、配布物ごとの版・履歴を返す', async () => {
    const client = await connect(new MemoryDocumentStore());
    const res = await client.callTool({ name: 'about_md_business', arguments: {} });
    const { text, isError } = parse(res as CallToolResult);
    expect(isError).toBe(false);
    const body = text as { name: string; apps: { id: string }[]; releases: { entries: unknown[] } };
    expect(body.name).toBe('md-business');
    expect(body.apps.map((a) => a.id)).toContain('desktop');
    expect(body.releases.entries.length).toBeGreaterThan(0);
  });

  it('instructions は「何ができるか」の入口として about_md_business を名指す', async () => {
    const client = await connect(new MemoryDocumentStore());
    expect(client.getInstructions()).toContain('about_md_business');
  });

  it('about_md_business の手順は、今の接続で使えるツールだけを載せる', async () => {
    const client = await connect(new MemoryDocumentStore());
    const { tools } = await client.listTools();
    const names = new Set(tools.map((t) => t.name));
    const res = await client.callTool({ name: 'about_md_business', arguments: {} });
    const body = parse(res as CallToolResult).text as { useCases: { tools: string[] }[] };
    const listed = body.useCases.flatMap((u) => u.tools);
    expect(listed.length).toBeGreaterThan(0);
    for (const t of listed) expect(names.has(t)).toBe(true);
  });

  it('全部入りで繋いだとき、公開しているツールはどれもいずれかの手順に載っている', async () => {
    // 手順に載らないツールは、道具の一覧にあっても使いどころが伝わらない。足したら載せる。
    const app = {
      request: async () => ({ ok: true as const }),
      settle: () => {},
    };
    const desktop = { open: async (path: string) => ({ ok: true as const, path }) };
    const git = { run: async () => ({ ok: true, stdout: '', stderr: '' }) };
    const server = createServer(new MemoryDocumentStore(), { app, desktop, git });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-client', version: '0.0.0' });
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
    const { tools } = await client.listTools();
    const res = await client.callTool({ name: 'about_md_business', arguments: {} });
    const body = parse(res as CallToolResult).text as { useCases: { tools: string[] }[] };
    const listed = new Set(body.useCases.flatMap((u) => u.tools));
    const missing = tools.map((t) => t.name).filter((n) => n !== 'about_md_business' && !listed.has(n));
    expect(missing).toEqual([]);
    for (const t of listed) expect(tools.map((x) => x.name)).toContain(t);
  });

  it('about_md_business は焼き込みに無い版を断る', async () => {
    const client = await connect(new MemoryDocumentStore());
    const res = await client.callTool({
      name: 'about_md_business',
      arguments: { app: 'desktop', version: '0.0.1' },
    });
    const { text, isError } = parse(res as CallToolResult);
    expect(isError).toBe(true);
    expect((text as { ok: boolean }).ok).toBe(false);
  });

  it('list_schemas は 7 スキーマを返す', async () => {
    const client = await connect(new MemoryDocumentStore());
    const res = await client.callTool({ name: 'list_schemas', arguments: {} });
    const { text, isError } = parse(res as CallToolResult);
    expect(isError).toBe(false);
    expect((text as { schemas: unknown[] }).schemas).toHaveLength(7);
  });

  // list_schemas は id と表示名しか返さないので、エージェントは「どの項目が必須か」を
  // 知らないまま create_document を撃つしかなかった。get_schema はその手前に置く。
  it('get_schema は JSON Schema 本体を返す', async () => {
    const client = await connect(new MemoryDocumentStore());
    const res = await client.callTool({
      name: 'get_schema',
      arguments: { schema: 'invoice/v1' },
    });
    const { text, isError } = parse(res as CallToolResult);
    expect(isError).toBe(false);
    const payload = text as { ok: boolean; id: string; label: string; schema: object };
    expect(payload.ok).toBe(true);
    expect(payload.id).toBe('invoice/v1');
    expect(payload.label.length).toBeGreaterThan(0);
    expect(payload.schema).toHaveProperty('properties');
    // 実際に必須項目が読める＝create_document の前段として機能する
    expect((payload.schema as { required?: string[] }).required).toContain('invoiceNumber');
  });

  it('get_schema は未知 id を isError で返す', async () => {
    const client = await connect(new MemoryDocumentStore());
    const res = await client.callTool({
      name: 'get_schema',
      arguments: { schema: 'unknown/v9' },
    });
    const { text, isError } = parse(res as CallToolResult);
    expect(isError).toBe(true);
    const payload = text as { ok: boolean; error: string };
    expect(payload.ok).toBe(false);
    // 次の一手（list_schemas）へ誘導する
    expect(payload.error).toContain('list_schemas');
  });

  it('create_document → read_document → validate_document が往復する', async () => {
    const store = new MemoryDocumentStore();
    const client = await connect(store);

    const created = parse(
      (await client.callTool({
        name: 'create_document',
        arguments: {
          schema: 'invoice/v1',
          frontmatter: { invoiceNumber: 'INV-9' },
          body: '# 請求書',
          path: 'invoices/INV-9.md',
        },
      })) as CallToolResult,
    );
    expect(created.isError).toBe(false);
    expect((created.text as { path: string }).path).toBe('invoices/INV-9.md');
    // frontmatter 不足なので valid=false でも書き込みは成功する
    expect((created.text as { valid: boolean }).valid).toBe(false);

    const read = parse(
      (await client.callTool({
        name: 'read_document',
        arguments: { path: 'invoices/INV-9.md' },
      })) as CallToolResult,
    );
    expect(read.isError).toBe(false);
    expect((read.text as { schema: string }).schema).toBe('invoice/v1');
  });

  it('read_document の存在しないパスは isError を立てる', async () => {
    const client = await connect(new MemoryDocumentStore());
    const res = (await client.callTool({
      name: 'read_document',
      arguments: { path: 'missing.md' },
    })) as CallToolResult;
    expect(parse(res).isError).toBe(true);
  });

  it('validate_document は正しい請求書を valid と判定する', async () => {
    const store = new MemoryDocumentStore();
    await store.write('invoices/ok.md', VALID_INVOICE);
    const client = await connect(store);
    const res = (await client.callTool({
      name: 'validate_document',
      arguments: { path: 'invoices/ok.md' },
    })) as CallToolResult;
    const { text, isError } = parse(res);
    expect(isError).toBe(false);
    expect((text as { valid: boolean }).valid).toBe(true);
  });

  it('update_document は diff と再検証を返す', async () => {
    const store = new MemoryDocumentStore();
    await store.write('invoices/ok.md', VALID_INVOICE);
    const client = await connect(store);
    const res = (await client.callTool({
      name: 'update_document',
      arguments: { path: 'invoices/ok.md', body: '# 請求書（改訂）' },
    })) as CallToolResult;
    const { text, isError } = parse(res);
    expect(isError).toBe(false);
    expect(Array.isArray((text as { diff: unknown[] }).diff)).toBe(true);
    expect((text as { valid: boolean }).valid).toBe(true);
  });

  it('search_documents は schema で絞り込める', async () => {
    const store = new MemoryDocumentStore();
    await store.write('invoices/ok.md', VALID_INVOICE);
    await store.write('notes/plain.md', '# ただのメモ');
    const client = await connect(store);
    const res = (await client.callTool({
      name: 'search_documents',
      arguments: { schema: 'invoice/v1' },
    })) as CallToolResult;
    const { text } = parse(res);
    const matches = (text as { matches: Array<{ path: string }> }).matches;
    expect(matches).toHaveLength(1);
    expect(matches[0]?.path).toBe('invoices/ok.md');
  });

  it('search_documents は接続先のフォルダを添えて返す', async () => {
    // 返るのは相対パスだけなので、2 本繋がっているとき応答だけでは行き先が見分けられない。
    // 案内文は接続のときに 1 度しか渡らず、会話が長くなるほど遠ざかる。入口のツールが自分で名乗る。
    const client = await connect(new Rooted('C:\仕事A'));
    const res = (await client.callTool({
      name: 'search_documents',
      arguments: {},
    })) as CallToolResult;
    expect((parse(res).text as { workspace?: string }).workspace).toBe('C:\仕事A');
  });

  it('接続先が分からない store では、その欄ごと出さない', async () => {
    const res = (await (await connect(new MemoryDocumentStore())).callTool({
      name: 'search_documents',
      arguments: {},
    })) as CallToolResult;
    expect(parse(res).text).not.toHaveProperty('workspace');
  });

  // 検証シートは Markdown ではなくカスタム TSV なので、read_document 系では触れない。
  // 行単位ツールを通すことで「AI が検証シートに結果を書き込む」経路が繋がる。
  it('read_tsv は列定義と行を返す', async () => {
    const store = new MemoryDocumentStore();
    await store.write('sheets/t.tsv', SHEET_TSV);
    const client = await connect(store);
    const res = (await client.callTool({
      name: 'read_tsv',
      arguments: { path: 'sheets/t.tsv' },
    })) as CallToolResult;
    const { text, isError } = parse(res);
    expect(isError).toBe(false);
    const payload = text as { ok: boolean; columns: Array<{ name: string }>; rows: string[][] };
    expect(payload.ok).toBe(true);
    expect(payload.columns.map((c) => c.name)).toEqual(['No.', '項目', '結果']);
    expect(payload.rows).toHaveLength(1);
  });

  it('read_tsv は存在しないパスを isError で返す', async () => {
    const client = await connect(new MemoryDocumentStore());
    const res = (await client.callTool({
      name: 'read_tsv',
      arguments: { path: 'sheets/none.tsv' },
    })) as CallToolResult;
    expect(parse(res).isError).toBe(true);
  });

  // JSON / XML は正本ではないが、経理の書類がその形で届く。読む口だけを繋ぐ。
  it('read_data は JSON を木構造で返す', async () => {
    const store = new MemoryDocumentStore();
    await store.write('data/請求.json', '{"番号":"A-1","金額":500}');
    const client = await connect(store);
    const res = (await client.callTool({
      name: 'read_data',
      arguments: { path: 'data/請求.json' },
    })) as CallToolResult;
    const { text, isError } = parse(res);
    expect(isError).toBe(false);
    const payload = text as { ok: boolean; format: string; root: { children: Array<{ name: string }> } };
    expect(payload.ok).toBe(true);
    expect(payload.format).toBe('json');
    expect(payload.root.children.map((c) => c.name)).toEqual(['番号', '金額']);
  });

  // 通信の記録も同じく読む口だけ。伏せ字が境目で必ず効くことまで配線で確かめる。
  it('read_har は概況と一覧を返し、秘密は伏せ字を通る', async () => {
    const store = new MemoryDocumentStore();
    await store.write(
      'investigations/通信.har',
      JSON.stringify({
        log: {
          version: '1.2',
          creator: { name: 'WebInspector' },
          entries: [
            {
              startedDateTime: '2026-08-11T10:00:00.000Z',
              time: 120,
              request: {
                method: 'POST',
                url: 'https://api.example.com/v1/login',
                headers: [{ name: 'Authorization', value: 'Bearer eyJhbGciOiJIUzI1NiJ9.sig' }],
                queryString: [],
                cookies: [],
              },
              response: {
                status: 500,
                statusText: 'Internal Server Error',
                headers: [],
                cookies: [],
                content: { mimeType: 'application/json', size: 16, text: '{"error":"boom"}' },
              },
            },
          ],
        },
      }),
    );
    const client = await connect(store);
    const res = (await client.callTool({
      name: 'read_har',
      arguments: { path: 'investigations/通信.har', index: 0, includeBody: true },
    })) as CallToolResult;
    const { text, isError } = parse(res);
    expect(isError).toBe(false);
    const payload = text as { ok: boolean; entry: { response: { status: number } } };
    expect(payload.ok).toBe(true);
    expect(payload.entry.response.status).toBe(500);
    expect(JSON.stringify(payload)).not.toContain('eyJhbGciOiJIUzI1NiJ9');
  });

  it('read_data は at と depth を受け取り、部分木だけを返す', async () => {
    const store = new MemoryDocumentStore();
    await store.write('data/請求.json', '{"取引先":{"名称":"株式会社B","住所":{"市区":"千代田区"}}}');
    const client = await connect(store);
    const res = (await client.callTool({
      name: 'read_data',
      arguments: { path: 'data/請求.json', at: ['取引先'], depth: 1 },
    })) as CallToolResult;
    const { text, isError } = parse(res);
    expect(isError).toBe(false);
    const payload = text as {
      at: string[];
      root: { name: string; children: Array<{ name: string; omittedChildren?: number }> };
    };
    expect(payload.at).toEqual(['取引先']);
    expect(payload.root.name).toBe('取引先');
    // 住所の中身は 1 世代を超えるので返さず、隠れている数だけ添える。
    expect(payload.root.children.find((c) => c.name === '住所')?.omittedChildren).toBe(1);
  });

  // ログ調査の戻り値はそのままモデルへ渡る。配線の段でも伏せ字が効いていることを見る。
  it('search_lines は一致行を行番号つきで返し、秘密を伏せる', async () => {
    const store = new MemoryDocumentStore();
    await store.write('logs/app.log', 'ok\nAuthorization: Bearer tk_live_abc\nERROR failed\n');
    const client = await connect(store);
    const res = (await client.callTool({
      name: 'search_lines',
      arguments: { path: 'logs/app.log', pattern: 'Bearer' },
    })) as CallToolResult;
    const { text, isError } = parse(res);
    expect(isError).toBe(false);
    const payload = text as { matches: Array<{ line: number; text: string }>; truncated: boolean };
    expect(payload.matches[0]?.line).toBe(2);
    expect(payload.matches[0]?.text).not.toContain('tk_live_abc');
    expect(payload.truncated).toBe(false);
  });

  it('read_lines は行範囲を返し、秘密を伏せる', async () => {
    const store = new MemoryDocumentStore();
    await store.write('logs/app.log', 'a\nCookie: sid=zzz\nc\n');
    const client = await connect(store);
    const res = (await client.callTool({
      name: 'read_lines',
      arguments: { path: 'logs/app.log', from: 2, to: 3 },
    })) as CallToolResult;
    const { text, isError } = parse(res);
    expect(isError).toBe(false);
    const payload = text as { lines: Array<{ line: number; text: string }> };
    expect(payload.lines.map((l) => l.line)).toEqual([2, 3]);
    expect(payload.lines[0]?.text).not.toContain('sid=zzz');
  });

  it('search_lines は壊れた正規表現を isError で返す', async () => {
    const store = new MemoryDocumentStore();
    await store.write('logs/app.log', 'a\n');
    const client = await connect(store);
    const res = (await client.callTool({
      name: 'search_lines',
      arguments: { path: 'logs/app.log', pattern: '(' },
    })) as CallToolResult;
    expect(parse(res).isError).toBe(true);
  });

  it('read_data は DTD 宣言のある XML を isError で返す', async () => {
    const store = new MemoryDocumentStore();
    await store.write('data/dtd.xml', '<!DOCTYPE a>\n<a/>');
    const client = await connect(store);
    const res = (await client.callTool({
      name: 'read_data',
      arguments: { path: 'data/dtd.xml' },
    })) as CallToolResult;
    expect(parse(res).isError).toBe(true);
  });

  it('data_to_table は繰り返しを Markdown の表にし、載せなかった行数を添える', async () => {
    const store = new MemoryDocumentStore();
    await store.write(
      'data/請求.json',
      JSON.stringify({ 明細: [{ 品名: '作業', 数量: 2 }, { 品名: '部材' }] }),
    );
    const client = await connect(store);
    const res = (await client.callTool({
      name: 'data_to_table',
      arguments: { path: 'data/請求.json', at: ['明細'], limit: 1 },
    })) as CallToolResult;
    const { text, isError } = parse(res);
    expect(isError).toBe(false);
    const payload = text as { columns: string[]; truncated: number; markdown: string };
    expect(payload.columns).toEqual(['品名', '数量']);
    expect(payload.truncated).toBe(1);
    expect(payload.markdown).toContain('| 作業 | 2 |');
  });

  it('data_to_table は行にできない位置を isError で返す', async () => {
    const store = new MemoryDocumentStore();
    await store.write('data/請求.json', '{"番号":"A-1"}');
    const client = await connect(store);
    const res = (await client.callTool({
      name: 'data_to_table',
      arguments: { path: 'data/請求.json', at: ['番号'] },
    })) as CallToolResult;
    expect(parse(res).isError).toBe(true);
  });

  it('append_tsv_row は列名指定で 1 行追加する', async () => {
    const store = new MemoryDocumentStore();
    await store.write('sheets/t.tsv', SHEET_TSV);
    const client = await connect(store);
    const res = (await client.callTool({
      name: 'append_tsv_row',
      arguments: { path: 'sheets/t.tsv', values: { 'No.': '2', 項目: '追加項目', 結果: 'OK' } },
    })) as CallToolResult;
    const { text, isError } = parse(res);
    expect(isError).toBe(false);
    const payload = text as { row: number; values: string[] };
    expect(payload.row).toBe(1);
    expect(payload.values).toEqual(['2', '追加項目', 'OK']);
    expect(await store.read('sheets/t.tsv')).toContain('追加項目');
  });

  it('append_tsv_row は未知の列名を isError で返す', async () => {
    const store = new MemoryDocumentStore();
    await store.write('sheets/t.tsv', SHEET_TSV);
    const client = await connect(store);
    const res = (await client.callTool({
      name: 'append_tsv_row',
      arguments: { path: 'sheets/t.tsv', values: { 無い列: 'x' } },
    })) as CallToolResult;
    expect(parse(res).isError).toBe(true);
    expect(await store.read('sheets/t.tsv')).toBe(SHEET_TSV);
  });

  it('update_tsv_row は指定列だけを差し替える', async () => {
    const store = new MemoryDocumentStore();
    await store.write('sheets/t.tsv', SHEET_TSV);
    const client = await connect(store);
    const res = (await client.callTool({
      name: 'update_tsv_row',
      arguments: { path: 'sheets/t.tsv', row: 0, values: { 結果: 'NG' } },
    })) as CallToolResult;
    const { text, isError } = parse(res);
    expect(isError).toBe(false);
    expect((text as { values: string[] }).values).toEqual(['1', '新規登録', 'NG']);
  });

  it('update_tsv_row は範囲外の行を isError で返す', async () => {
    const store = new MemoryDocumentStore();
    await store.write('sheets/t.tsv', SHEET_TSV);
    const client = await connect(store);
    const res = (await client.callTool({
      name: 'update_tsv_row',
      arguments: { path: 'sheets/t.tsv', row: 9, values: { 結果: 'NG' } },
    })) as CallToolResult;
    expect(parse(res).isError).toBe(true);
    expect(await store.read('sheets/t.tsv')).toBe(SHEET_TSV);
  });

  // 行 ID は文字列なので、inputSchema が number 固定だと zod 層で弾かれて
  // ツール本体まで届かない。MCP 経由で通ることをここで担保する。
  it('update_tsv_row は行 ID で行を指定できる', async () => {
    const store = new MemoryDocumentStore();
    await store.write('sheets/id.tsv', ID_SHEET_TSV);
    const client = await connect(store);
    const read = (await client.callTool({
      name: 'read_tsv',
      arguments: { path: 'sheets/id.tsv' },
    })) as CallToolResult;
    expect((parse(read).text as { rowIds: string[] }).rowIds).toEqual(['raaaaaaaaaaaa']);

    const res = (await client.callTool({
      name: 'update_tsv_row',
      arguments: { path: 'sheets/id.tsv', row: 'raaaaaaaaaaaa', values: { 結果: 'NG' } },
    })) as CallToolResult;
    const { text, isError } = parse(res);
    expect(isError).toBe(false);
    expect((text as { values: string[] }).values).toEqual(['1', '新規登録', 'NG']);
  });

  it('サーバー情報に名前が載る', async () => {
    const client = await connect(new MemoryDocumentStore());
    expect(client.getServerVersion()?.name).toBe(SERVER_NAME);
  });
});

/**
 * initialize の instructions は「このサーバーをいつ使うか」をエージェントへ渡す唯一の口。
 *
 * ツール個別の description は「そのツールが何をするか」しか言えず、"生のファイル編集ではなく
 * こちらを使う" は表明できない。エージェントから見れば汎用の読み書き手段は常に存在して確実に
 * 動くので、この欄が空だと業務文書まで素のファイル編集で触られ、スキーマ検証も画面反映も
 * 操作ログも素通りする（実運用で発生した）。文言そのものは変わりうるので、
 * 検査するのは「判断を変えるだけの内容が載っていること」に絞る。
 */
describe('createServer / instructions', () => {
  async function instructions(): Promise<string> {
    const client = await connect(new MemoryDocumentStore());
    const text = client.getInstructions();
    expect(text).toBeDefined();
    return text ?? '';
  }

  it('initialize で instructions を返す', async () => {
    expect((await instructions()).length).toBeGreaterThan(0);
  });

  it('業務文書を素のファイル編集で触らないことを明示する', async () => {
    const text = await instructions();
    // 「編集」だけでは読み手に伝わらない。対象（.md / .tsv）と代替（このサーバーのツール）が要る。
    expect(text).toContain('.md');
    expect(text).toContain('.tsv');
    expect(text).toMatch(/直接編集しない|直接書き換えない/);
  });

  it('そうする理由を書く（理由の無い禁止は従われない）', async () => {
    const text = await instructions();
    expect(text).toContain('スキーマ');
    expect(text).toContain('画面');
    expect(text).toContain('操作ログ');
  });

  it('最初に呼ぶツールを名指しする', async () => {
    const text = await instructions();
    // 入口が分からないと、結局そこにある汎用手段へ戻ってしまう。
    expect(text).toContain('search_documents');
    expect(text).toContain('list_schemas');
  });

  it('検証シート（TSV）は行単位のツールで触ることを書く', async () => {
    const text = await instructions();
    // TSV を全文書き換えすると「1 レコード = 1 物理行」の差分の意味が壊れる。
    expect(text).toContain('read_tsv');
    expect(text).toContain('update_tsv_row');
  });

  it('JSON / XML は読むだけで正本ではないことを書く', async () => {
    const text = await instructions();
    // 書き戻す口が無いことを言わないと、エージェントは汎用の書き込み手段を探しに行く。
    expect(text).toContain('read_data');
  });

  it('繰り返しの引用に data_to_table を使うことを書く', async () => {
    const text = await instructions();
    // 木から自前で組んだ表は、列が抜けても壊れた形には見えないので気づかれない。
    expect(text).toContain('data_to_table');
  });

  it('ログは全文を読まず search_lines / read_lines で必要箇所だけ見ることを書く', async () => {
    const text = await instructions();
    // 汎用の読み込み手段でログを開くと、調べる前にコンテキストが埋まり、
    // しかも Authorization や token が伏せ字を通らないまま入る。
    expect(text).toContain('search_lines');
    expect(text).toContain('read_lines');
  });

  it('サイトの部品は web モードの口で触ることを書く', async () => {
    const text = await instructions();
    // 部品には形が無く素のファイル編集でも書けてしまう。宣言から確かめるまでの
    // 一続きを名指ししないと、途中の口だけ使われて画面にも記録にも出ない。
    expect(text).toContain('declare_web_mode');
    expect(text).toContain('list_site_files');
    expect(text).toContain('read_site_file');
    expect(text).toContain('write_site_file');
    // 宣言を置いただけで動かしてよいことにはならない、が抜けると許可の話とすり替わる。
    expect(text).toMatch(/宣言/);
    // 見る先を別の窓にすると、書くたび利用者が行き来することになる。
    // 出来上がりは開いている面にそのまま映るので、そこを指す。
    expect(text).not.toContain('ブラウザ');
  });

  it('自分で待ち受けを動かしたときは、その在り処を宣言に書くことを書く', async () => {
    const text = await instructions();
    // Astro / Vite のような組み上げが要るものは、こちらの待ち受けでは出ない。
    // 在り処を宣言に書けば同じ面に映るが、書かなければ利用者は別の窓へ追いやられる。
    expect(text).toContain('devServer');
    // 起こすのは向こう側。ここが抜けると、宣言を書けばアプリが立ち上げてくれると読まれる。
    expect(text).toMatch(/起動しない|起こさない|立ち上げない/);
  });

  it('接続先のフォルダを名乗る', async () => {
    // 同じ PC で別のプロダクトを扱うと、同じ名前・同じ案内文・同じツール一式が 2 セット並ぶ。
    // 行き先を登録名だけに頼ると取り違えるが、取り違えても書き込みは成功するので気づけない。
    const a = await connect(new Rooted('C:\仕事A'));
    const b = await connect(new Rooted('C:\仕事B'));
    expect(a.getInstructions()).toContain('C:\仕事A');
    expect(b.getInstructions()).toContain('C:\仕事B');
    expect(a.getInstructions()).not.toContain('C:\仕事B');
  });

  it('2 本以上繋がっていることがある、と断っておく', async () => {
    // パスを出しただけでは「1 本しか無い」前提のまま読まれる。
    const text = (await connect(new Rooted('C:\仕事A'))).getInstructions() ?? '';
    expect(text).toMatch(/2 本以上|複数/);
  });

  /** アプリを介してつないだときの案内文。 */
  async function instructionsWithApp(): Promise<string> {
    const server = createServer(new MemoryDocumentStore(), {
      app: {
        request: async () => ({ ok: true as const }),
        settle: () => {},
      } as unknown as Parameters<typeof createServer>[1] extends { app?: infer A } ? A : never,
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-client', version: '0.0.0' });
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
    return client.getInstructions() ?? '';
  }

  it('アプリ越しなら、直したと言う前に画面を撮って確かめることを書く', async () => {
    // 組み上げてから出す作り（Astro / Vite）では、部品を読んでも出来上がりは分からない。
    // 同じ形の部品が 2 か所にあるとき、読んで在ることを確かめただけでは、直したのが
    // 利用者の見ている側とは限らない。実際にそれで「直りました」と報告する事故が起きた。
    const text = await instructionsWithApp();
    expect(text).toContain('capture_window');
    expect(text).toMatch(/直したと言う前|確かめてから/);
  });

  it('アプリを介していないときは、画面を見る口が無いことと、付ける道を書く', async () => {
    // 案内文は「出来上がりは利用者の面に映る」と言う。見る口が無いことを言わないと、
    // 映っているものを読めるつもりで答えることになる。
    const text = await instructions();
    expect(text).not.toContain('capture_window');
    expect(text).toMatch(/画面を見る口が無い|画面は見えない/);
    // 付け方まで言わないと、見えないという断りだけが残って手が止まる。
    expect(text).toContain('開いているフォルダへ設定を置く');
  });

  it('接続先が分からない store では、パスの行を出さない', async () => {
    // 空欄や仮のパスを出すと、名乗っていないことと名乗り間違いが区別できなくなる。
    const text = await instructions();
    expect(text).not.toContain('接続先:');
  });
});

describe('createServer / git ツール', () => {
  /** 呼ばれた引数を記録し、決まった結果を順に返すフェイク git。 */
  function fakeGit(results: GitRunResult[]): GitRunner & { calls: string[][] } {
    const calls: string[][] = [];
    return {
      calls,
      run: async (args: string[]) => {
        calls.push(args);
        return results.shift() ?? { ok: true, stdout: '', stderr: '' };
      },
    };
  }

  async function connectWithGit(git: GitRunner): Promise<Client> {
    const server = createServer(new MemoryDocumentStore(), { git });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-client', version: '0.0.0' });
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
    return client;
  }

  it('git 実行器が無ければ git ツールは公開しない', async () => {
    const client = await connect(new MemoryDocumentStore());
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).filter((n) => n.startsWith('git_'))).toEqual([]);
  });

  it('git 実行器があれば status / diff / commit の 3 本を公開する', async () => {
    const client = await connectWithGit(fakeGit([]));
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).filter((n) => n.startsWith('git_')).sort()).toEqual([
      'git_commit',
      'git_diff',
      'git_status',
    ]);
  });

  // push は人が内容を確認してから実行する運用。エージェントから叩ける口は作らない。
  it('git_push は公開しない', async () => {
    const client = await connectWithGit(fakeGit([]));
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).not.toContain('git_push');
  });

  it('git_status は変更一覧を返す', async () => {
    const git = fakeGit([{ ok: true, stdout: '# branch.head main\0? memo.md\0', stderr: '' }]);
    const client = await connectWithGit(git);
    const res = (await client.callTool({ name: 'git_status', arguments: {} })) as CallToolResult;
    const { text, isError } = parse(res);
    expect(isError).toBe(false);
    expect(text).toMatchObject({ ok: true, branch: 'main' });
  });

  it('git_commit はメッセージを git へそのまま渡す', async () => {
    const git = fakeGit([
      { ok: true, stdout: '', stderr: '' },
      { ok: true, stdout: '', stderr: '' },
      { ok: true, stdout: 'abc123\n', stderr: '' },
      { ok: true, stdout: '# branch.head main\0', stderr: '' },
    ]);
    const client = await connectWithGit(git);
    const res = (await client.callTool({
      name: 'git_commit',
      arguments: { message: '請求書を追加' },
    })) as CallToolResult;
    expect(parse(res).isError).toBe(false);
    expect(git.calls[1]).toEqual(['commit', '-m', '請求書を追加']);
  });

  it('git の失敗は isError で返す', async () => {
    const git = fakeGit([{ ok: false, stdout: '', stderr: 'fatal: not a git repository' }]);
    const client = await connectWithGit(git);
    const res = (await client.callTool({ name: 'git_status', arguments: {} })) as CallToolResult;
    expect(parse(res).isError).toBe(true);
  });

  it('git ツールの実行も操作ログに流れる', async () => {
    const logs: ToolLogEntry[] = [];
    const server = createServer(new MemoryDocumentStore(), {
      git: fakeGit([{ ok: true, stdout: '# branch.head main\0', stderr: '' }]),
      onLog: (e) => logs.push(e),
      now: () => 12345,
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-client', version: '0.0.0' });
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
    await client.callTool({ name: 'git_status', arguments: {} });
    expect(logs).toHaveLength(1);
    expect(logs[0]?.tool).toBe('git_status');
  });
});

describe('createServer / export_pdf ツール', () => {
  /** 依頼を控え、決まった結果を返すアプリ側の代役。 */
  function fakeApp(result: { ok: true; data?: unknown } | { ok: false; error: string }) {
    const requests: { action: string; path?: string; maxEdge?: number; timeoutMs?: number }[] = [];
    return {
      requests,
      request: async (req: {
        action:
          | 'export-pdf'
          | 'save-pdf'
          | 'open-document'
          | 'close-document'
          | 'list-documents'
          | 'trust-status'
          | 'capture-window';
        path?: string;
        maxEdge?: number;
        timeoutMs?: number;
      }) => {
        requests.push(req);
        return result;
      },
      settle: () => {},
    };
  }

  async function connectWithApp(
    app: ReturnType<typeof fakeApp>,
    store: MemoryDocumentStore = new MemoryDocumentStore(),
  ): Promise<Client> {
    const server = createServer(store, { app });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-client', version: '0.0.0' });
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
    return client;
  }

  it('アプリとの連絡手段が無ければ公開しない', async () => {
    // stdio で単体起動しているときは、押すべき画面が存在しない。
    const client = await connect(new MemoryDocumentStore());
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).not.toContain('export_pdf');
  });

  it('アプリへ対象パスの PDF 出力を依頼する', async () => {
    const app = fakeApp({ ok: true });
    const client = await connectWithApp(app);
    const res = (await client.callTool({
      name: 'export_pdf',
      arguments: { path: 'invoices/INV-1.md' },
    })) as CallToolResult;
    const { text, isError } = parse(res);
    expect(isError).toBe(false);
    expect(text).toMatchObject({ ok: true, path: 'invoices/INV-1.md' });
    expect(app.requests).toEqual([{ action: 'export-pdf', path: 'invoices/INV-1.md' }]);
  });

  it('アプリ側の失敗は理由つきで返す', async () => {
    const app = fakeApp({ ok: false, error: 'プレビューが未表示です' });
    const client = await connectWithApp(app);
    const res = (await client.callTool({
      name: 'export_pdf',
      arguments: { path: 'invoices/INV-1.md' },
    })) as CallToolResult;
    const { text, isError } = parse(res);
    expect(isError).toBe(true);
    expect(text).toMatchObject({ ok: false, error: 'プレビューが未表示です' });
  });

  it('save_pdf は印刷の画面を通さずに PDF を書かせ、書いた先を返す', async () => {
    const app = fakeApp({ ok: true, data: { written: 'invoices/INV-1.pdf' } });
    const client = await connectWithApp(app);
    const res = (await client.callTool({
      name: 'save_pdf',
      arguments: { path: 'invoices/INV-1.md' },
    })) as CallToolResult;
    const { text, isError } = parse(res);
    expect(isError).toBe(false);
    expect(text).toEqual({ ok: true, path: 'invoices/INV-1.md', written: 'invoices/INV-1.pdf' });
    expect(app.requests).toHaveLength(1);
    expect(app.requests[0]).toMatchObject({ action: 'save-pdf', path: 'invoices/INV-1.md' });
    // 作るのに時間が掛かるので、画面を開くだけの依頼より長く待つ。
    expect(app.requests[0]?.timeoutMs).toBeGreaterThan(20_000);
  });

  it('save_pdf はアプリが書いた先を返さなければ失敗として返す', async () => {
    // 書いた先が分からないまま ok を返すと、呼んだ側はファイルを探しに行けない。
    const app = fakeApp({ ok: true });
    const client = await connectWithApp(app);
    const res = (await client.callTool({
      name: 'save_pdf',
      arguments: { path: 'invoices/INV-1.md' },
    })) as CallToolResult;
    expect(parse(res).isError).toBe(true);
  });

  it('save_pdf もワークスペース外のパスはアプリへ渡さない', async () => {
    const app = fakeApp({ ok: true, data: { written: 'x.pdf' } });
    const client = await connectWithApp(app);
    const res = (await client.callTool({
      name: 'save_pdf',
      arguments: { path: '../secret.md' },
    })) as CallToolResult;
    expect(parse(res).isError).toBe(true);
    expect(app.requests).toEqual([]);
  });

  it('ワークスペース外のパスはアプリへ渡さない', async () => {
    const app = fakeApp({ ok: true });
    const client = await connectWithApp(app);
    const res = (await client.callTool({
      name: 'export_pdf',
      arguments: { path: '../secret.md' },
    })) as CallToolResult;
    expect(parse(res).isError).toBe(true);
    expect(app.requests).toEqual([]);
  });

  it('画面で開いている文書の一覧をアプリから受け取る', async () => {
    // 画面に何が出ているかはアプリしか知らない。閉じる・切り替えるの前提になる。
    const app = fakeApp({
      ok: true,
      data: {
        documents: [
          { path: 'specs/design.md', active: true, unsaved: false },
          { path: 'invoices/INV-1.md', active: false, unsaved: true },
        ],
      },
    });
    const client = await connectWithApp(app);
    const res = (await client.callTool({
      name: 'list_open_documents',
      arguments: {},
    })) as CallToolResult;
    const { text, isError } = parse(res);
    expect(isError).toBe(false);
    expect(text).toMatchObject({
      ok: true,
      documents: [
        { path: 'specs/design.md', active: true, unsaved: false },
        { path: 'invoices/INV-1.md', active: false, unsaved: true },
      ],
    });
    expect(app.requests).toEqual([{ action: 'list-documents' }]);
  });

  it('中身の無い一覧の応答は失敗として返す', async () => {
    // 成功と言われても中身が無ければ答えになっていない。空配列を作って取り繕わない。
    const app = fakeApp({ ok: true });
    const client = await connectWithApp(app);
    const res = (await client.callTool({
      name: 'list_open_documents',
      arguments: {},
    })) as CallToolResult;
    expect(parse(res).isError).toBe(true);
  });

  it('アプリへ対象文書を閉じるよう依頼する', async () => {
    const app = fakeApp({ ok: true });
    const client = await connectWithApp(app);
    const res = (await client.callTool({
      name: 'close_document',
      arguments: { path: 'specs/design.md' },
    })) as CallToolResult;
    const { text, isError } = parse(res);
    expect(isError).toBe(false);
    expect(text).toMatchObject({ ok: true, path: 'specs/design.md' });
    expect(app.requests).toEqual([{ action: 'close-document', path: 'specs/design.md' }]);
  });

  it('閉じられなかった理由はそのまま返す', async () => {
    const app = fakeApp({ ok: false, error: 'specs/design.md は開かれていません' });
    const client = await connectWithApp(app);
    const res = (await client.callTool({
      name: 'close_document',
      arguments: { path: 'specs/design.md' },
    })) as CallToolResult;
    const { text, isError } = parse(res);
    expect(isError).toBe(true);
    expect(text).toMatchObject({ ok: false });
  });

  it('ワークスペース外のパスは閉じる依頼でもアプリへ渡さない', async () => {
    const app = fakeApp({ ok: true });
    const client = await connectWithApp(app);
    const res = (await client.callTool({
      name: 'close_document',
      arguments: { path: '../secret.md' },
    })) as CallToolResult;
    expect(parse(res).isError).toBe(true);
    expect(app.requests).toEqual([]);
  });

  it('アプリとの連絡手段が無ければ web_mode_status も公開しない', async () => {
    // 許可を知っているのはアプリだけ。画面が無いところでは答えようがない。
    const client = await connect(new MemoryDocumentStore());
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).not.toContain('web_mode_status');
  });

  it('宣言の無いフォルダは document モードとして返る', async () => {
    const app = fakeApp({ ok: true, data: { path: 'C:/work/docs', trusted: false } });
    const client = await connectWithApp(app);
    const res = (await client.callTool({
      name: 'web_mode_status',
      arguments: {},
    })) as CallToolResult;
    const { text, isError } = parse(res);
    expect(isError).toBe(false);
    expect(text).toMatchObject({ ok: true, state: 'document', mode: 'document' });
    expect(app.requests).toEqual([{ action: 'trust-status' }]);
  });

  it('web モードの宣言があっても、未許可なら許可待ちとして返る', async () => {
    // 失敗として返すと依頼元は諦めてしまう。人が 1 回押せば通ることと、
    // 押すと何が読み込まれるようになるかを添える。
    const app = fakeApp({ ok: true, data: { path: 'C:/work/site', trusted: false } });
    const store = new MemoryDocumentStore({
      'md-business.yml': 'mode: web\nweb:\n  scriptOrigins:\n    - https://cdn.example.com\n',
    });
    const client = await connectWithApp(app, store);
    const res = (await client.callTool({
      name: 'web_mode_status',
      arguments: {},
    })) as CallToolResult;
    const { text, isError } = parse(res);
    expect(isError).toBe(false);
    expect(text).toMatchObject({
      ok: true,
      state: 'awaiting-consent',
      mode: 'web',
      trusted: false,
      scriptOrigins: ['https://cdn.example.com'],
    });
  });

  it('宣言と許可が揃って初めて動く状態として返る', async () => {
    const app = fakeApp({ ok: true, data: { path: 'C:/work/site', trusted: true } });
    const store = new MemoryDocumentStore({ 'md-business.yml': 'mode: web\n' });
    const client = await connectWithApp(app, store);
    const res = (await client.callTool({
      name: 'web_mode_status',
      arguments: {},
    })) as CallToolResult;
    expect(parse(res).text).toMatchObject({ ok: true, state: 'ready', trusted: true });
  });

  it('宣言を書いても、この PC の許可は動かない', async () => {
    // ここが web モード全体の要。エージェントは宣言を書けるが、許可には手が届かない。
    // 書いた直後に「動く」へ変わるなら、宣言と同意を分けた意味が無い。
    const app = fakeApp({ ok: true, data: { path: 'C:/work/site', trusted: false } });
    const store = new MemoryDocumentStore();
    const client = await connectWithApp(app, store);
    await client.callTool({ name: 'declare_web_mode', arguments: {} });
    const res = (await client.callTool({
      name: 'web_mode_status',
      arguments: {},
    })) as CallToolResult;
    expect(parse(res).text).toMatchObject({
      ok: true,
      state: 'awaiting-consent',
      mode: 'web',
      trusted: false,
    });
  });

  it('許可の状態が読めない応答は失敗として返す', async () => {
    // 分からないことを「許可済み」に寄せると、誰も押していない許可で script が動く。
    const app = fakeApp({ ok: true, data: { path: 'C:/work/site' } });
    const client = await connectWithApp(app);
    const res = (await client.callTool({
      name: 'web_mode_status',
      arguments: {},
    })) as CallToolResult;
    expect(parse(res).isError).toBe(true);
  });
});

describe('createServer / declare_web_mode', () => {
  it('アプリが無くても公開する（宣言はただのファイルで、許可ではない）', async () => {
    // web_mode_status と非対称なのは意図したもの。許可の「状態」はアプリしか知らないが、
    // 宣言を書くのはワークスペースへの書き込みで、画面が無くても成立する。
    const client = await connect(new MemoryDocumentStore());
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toContain('declare_web_mode');
  });

  it('宣言の無いフォルダに web モードを書く', async () => {
    const store = new MemoryDocumentStore();
    const client = await connect(store);
    const res = (await client.callTool({
      name: 'declare_web_mode',
      arguments: {},
    })) as CallToolResult;
    const { text, isError } = parse(res);
    expect(isError).toBe(false);
    expect(text).toMatchObject({ ok: true, changed: true, mode: 'web', path: 'md-business.yml' });
    expect(await store.read('md-business.yml')).toBe('mode: web\n');
  });

  it('書いた宣言には、次に人が何をするかを添える', async () => {
    // 「宣言できた」で終えると、依頼元は動くものと思って先へ進む。
    const client = await connect(new MemoryDocumentStore());
    const res = (await client.callTool({
      name: 'declare_web_mode',
      arguments: {},
    })) as CallToolResult;
    const { summary } = parse(res).text as { summary: string };
    expect(summary).toContain('許可');
  });

  it('すでに web モードなら、書かずに済んだこととして返す', async () => {
    // 宣言に置き先が足してある。求めているものは既にそこにあるので、失敗ではない。
    const written = 'mode: web\nweb:\n  scriptOrigins:\n    - https://cdn.example.com\n';
    const store = new MemoryDocumentStore({ 'md-business.yml': written });
    const client = await connect(store);
    const res = (await client.callTool({
      name: 'declare_web_mode',
      arguments: {},
    })) as CallToolResult;
    const { text, isError } = parse(res);
    expect(isError).toBe(false);
    expect(text).toMatchObject({
      ok: true,
      changed: false,
      mode: 'web',
      scriptOrigins: ['https://cdn.example.com'],
    });
    expect(await store.read('md-business.yml')).toBe(written);
  });

  it('手で書かれた document モードの宣言は書き換えない', async () => {
    // 書いた人が「動かさない」と決めた宣言。上書きすると、決めたことが黙って消える。
    const store = new MemoryDocumentStore({ 'md-business.yml': '# 業務文書だけ\nmode: document\n' });
    const client = await connect(store);
    const res = (await client.callTool({
      name: 'declare_web_mode',
      arguments: {},
    })) as CallToolResult;
    const { text, isError } = parse(res);
    expect(isError).toBe(true);
    expect(text).toMatchObject({ ok: false });
    expect(await store.read('md-business.yml')).toBe('# 業務文書だけ\nmode: document\n');
  });

  it('読めない宣言も書き換えずに返す', async () => {
    // 読めないものを消してよいことにすると、壊れた宣言がある日 web モードに化ける。
    const store = new MemoryDocumentStore({ 'md-business.yml': 'mode: [web\n' });
    const client = await connect(store);
    const res = (await client.callTool({
      name: 'declare_web_mode',
      arguments: {},
    })) as CallToolResult;
    expect(parse(res).isError).toBe(true);
    expect(await store.read('md-business.yml')).toBe('mode: [web\n');
  });
});

describe('createServer / write_site_file', () => {
  const WEB = { 'md-business.yml': 'mode: web\n' };

  it('web を名乗るフォルダにサイトの部品を書き、記録に残す', async () => {
    const store = new MemoryDocumentStore(WEB);
    const { client, logs } = await connectWithLog(store);
    const res = (await client.callTool({
      name: 'write_site_file',
      arguments: { path: 'index.html', content: '<h1>やあ</h1>' },
    })) as CallToolResult;
    const { text, isError } = parse(res);
    expect(isError).toBe(false);
    expect(text).toMatchObject({ ok: true, path: 'index.html', created: true });
    expect(await store.read('index.html')).toBe('<h1>やあ</h1>');
    expect(logs.at(-1)).toMatchObject({ tool: 'write_site_file', path: 'index.html', ok: true });
  });

  it('名乗っていないフォルダには書かない', async () => {
    // 置いても一覧に出ないので、作った当人にも確かめる手段が無い。
    const store = new MemoryDocumentStore();
    const client = await connect(store);
    const res = (await client.callTool({
      name: 'write_site_file',
      arguments: { path: 'index.html', content: '<h1>やあ</h1>' },
    })) as CallToolResult;
    expect(parse(res).isError).toBe(true);
    expect(await store.exists('index.html')).toBe(false);
  });

  it('業務文書は専用の口へ回す', async () => {
    const store = new MemoryDocumentStore(WEB);
    const client = await connect(store);
    const res = (await client.callTool({
      name: 'write_site_file',
      arguments: { path: 'spec.md', content: '# 仕様' },
    })) as CallToolResult;
    expect(parse(res).isError).toBe(true);
    expect(await store.exists('spec.md')).toBe(false);
  });

  // 直すには読めないと始まらない。読んだものが元と違うと、書き戻した時点で
  // 触っていないはずの箇所（連絡先など）まで書き換わる。
  it('書いたものをそのまま読み返せる', async () => {
    const body = '<footer>contact@example.com</footer>';
    const store = new MemoryDocumentStore({ ...WEB, 'index.html': body });
    const { client, logs } = await connectWithLog(store);
    const res = (await client.callTool({
      name: 'read_site_file',
      arguments: { path: 'index.html' },
    })) as CallToolResult;
    const { text, isError } = parse(res);
    expect(isError).toBe(false);
    expect(text).toMatchObject({ ok: true, path: 'index.html', content: body });
    expect(logs.at(-1)).toMatchObject({ tool: 'read_site_file', path: 'index.html', ok: true });
  });

  it('名乗っていないフォルダでは読まない', async () => {
    const store = new MemoryDocumentStore({ 'index.html': '<h1>やあ</h1>' });
    const client = await connect(store);
    const res = (await client.callTool({
      name: 'read_site_file',
      arguments: { path: 'index.html' },
    })) as CallToolResult;
    expect(parse(res).isError).toBe(true);
  });

  it('触れる部品だけを一覧に出す', async () => {
    const store = new MemoryDocumentStore({ ...WEB, 'index.html': '', 'spec.md': '' });
    const client = await connect(store);
    const res = (await client.callTool({
      name: 'list_site_files',
      arguments: {},
    })) as CallToolResult;
    const { text, isError } = parse(res);
    expect(isError).toBe(false);
    expect(text).toMatchObject({ ok: true, files: ['index.html'] });
  });
});

/**
 * 書いた結果を利用者の画面へ出す口。
 *
 * AI が作った文書を利用者がファイルの木から探し直すのは、AI が道筋を知っているのに往復を
 * 1 回増やしているだけになる。口が 2 本あると（切り替え用と起動用）どちらも見つけられず
 * 「無い」と判断されたので、1 本にまとめ、案内文でも名指しする。
 */
describe('createServer / open_in_app', () => {
  function fakeOpener(result: { ok: true; path: string } | { ok: false; error: string }) {
    const opened: string[] = [];
    return {
      opened,
      open: async (relativePath: string) => {
        opened.push(relativePath);
        return result;
      },
    };
  }

  function fakeApp(result: { ok: true } | { ok: false; error: string }) {
    const requests: { action: string; path?: string }[] = [];
    return {
      requests,
      request: async (req: { action: string; path?: string }) => {
        requests.push(req);
        return result;
      },
      settle: () => {},
    };
  }

  async function connectWith(
    options: {
      desktop?: ReturnType<typeof fakeOpener>;
      app?: ReturnType<typeof fakeApp>;
    },
    store: MemoryDocumentStore = new MemoryDocumentStore(),
  ): Promise<Client> {
    const server = createServer(store, options as Parameters<typeof createServer>[1]);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-client', version: '0.0.0' });
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
    return client;
  }

  it('開く口が無ければ公開しない', async () => {
    const client = await connect(new MemoryDocumentStore());
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).not.toContain('open_in_app');
  });

  it('アプリを起こして対象を開く', async () => {
    const desktop = fakeOpener({ ok: true, path: 'docs/test-specs/001-login.tsv' });
    const client = await connectWith({ desktop });
    const res = (await client.callTool({
      name: 'open_in_app',
      arguments: { path: 'docs/test-specs/001-login.tsv' },
    })) as CallToolResult;
    const { text, isError } = parse(res);
    expect(isError).toBe(false);
    expect(text).toMatchObject({ ok: true, path: 'docs/test-specs/001-login.tsv' });
    expect(desktop.opened).toEqual(['docs/test-specs/001-login.tsv']);
  });

  it('起こせなかった理由はそのまま返す', async () => {
    const desktop = fakeOpener({ ok: false, error: '実行ファイルが見つかりませんでした' });
    const client = await connectWith({ desktop });
    const res = (await client.callTool({
      name: 'open_in_app',
      arguments: { path: 'a.tsv' },
    })) as CallToolResult;
    const { text, isError } = parse(res);
    expect(isError).toBe(true);
    expect(text).toMatchObject({ ok: false });
  });

  it('開く口は 1 本だけ（open_document は出さない）', async () => {
    const client = await connectWith({ desktop: fakeOpener({ ok: true, path: 'a.md' }), app: fakeApp({ ok: true }) });
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toContain('open_in_app');
    expect(names).not.toContain('open_document');
  });

  it('アプリの中から繋いでいるときは、起こし直さずに今の窓で開く', async () => {
    const desktop = fakeOpener({ ok: true, path: 'specs/design.md' });
    const app = fakeApp({ ok: true });
    const client = await connectWith({ desktop, app });
    const res = (await client.callTool({
      name: 'open_in_app',
      arguments: { path: 'specs/design.md' },
    })) as CallToolResult;
    expect(parse(res)).toMatchObject({ isError: false, text: { ok: true, path: 'specs/design.md' } });
    expect(app.requests).toEqual([{ action: 'open-document', path: 'specs/design.md' }]);
    expect(desktop.opened).toEqual([]);
  });

  it('アプリの中からでも、開けなかった理由はそのまま返す', async () => {
    const app = fakeApp({ ok: false, error: '開いているフォルダに specs/design.md がありません' });
    const client = await connectWith({ app });
    const res = (await client.callTool({
      name: 'open_in_app',
      arguments: { path: 'specs/design.md' },
    })) as CallToolResult;
    expect(parse(res)).toMatchObject({ isError: true, text: { ok: false } });
  });

  it('絶対パスはアプリへ渡さない', async () => {
    const app = fakeApp({ ok: true });
    const client = await connectWith({ app });
    const res = (await client.callTool({
      name: 'open_in_app',
      arguments: { path: 'C:\Windows\win.ini' },
    })) as CallToolResult;
    expect(parse(res).isError).toBe(true);
    expect(app.requests).toEqual([]);
  });

  it('書いたら画面に出すことを案内文で名指しする', async () => {
    const client = await connectWith({ desktop: fakeOpener({ ok: true, path: 'a.md' }) });
    expect(client.getInstructions()).toContain('open_in_app');
  });

  it('開く口が無い接続では案内文に出さない', async () => {
    const client = await connect(new MemoryDocumentStore());
    expect(client.getInstructions()).not.toContain('open_in_app');
  });

  const invoice = {
    schema: 'invoice/v1',
    frontmatter: { invoiceNumber: 'INV-9' },
    body: '# 請求書',
    path: 'invoices/INV-9.md',
  };

  it('アプリの中から新しく作った文書は、そのまま画面に出す', async () => {
    // 作った直後の文書は利用者が必ず見に行くもの。AI が開き忘れても探させない。
    const app = fakeApp({ ok: true });
    const client = await connectWith({ app });
    const res = (await client.callTool({ name: 'create_document', arguments: invoice })) as CallToolResult;
    expect(parse(res).text).toMatchObject({ ok: true, shown: true });
    expect(app.requests).toEqual([{ action: 'open-document', path: 'invoices/INV-9.md' }]);
  });

  it('画面に出せなくても、作ったこと自体は失敗にしない', async () => {
    const app = fakeApp({ ok: false, error: 'アプリが応答しません' });
    const client = await connectWith({ app });
    const res = (await client.callTool({ name: 'create_document', arguments: invoice })) as CallToolResult;
    expect(parse(res)).toMatchObject({ isError: false, text: { ok: true, shown: false } });
  });

  it('アプリの外から繋いでいるときは、勝手にアプリを起こさない', async () => {
    // 別の作業中に窓が立ち上がると、利用者からは何が起きたか分からない。開くかは AI が決める。
    const desktop = fakeOpener({ ok: true, path: 'invoices/INV-9.md' });
    const client = await connectWith({ desktop });
    const res = (await client.callTool({ name: 'create_document', arguments: invoice })) as CallToolResult;
    expect(parse(res).text).toMatchObject({ ok: true, shown: false });
    expect(desktop.opened).toEqual([]);
  });
});

describe('createServer / onLog フック', () => {
  it('成功ツールは ok=true・path 付きのログを 1 件発火する', async () => {
    const { client, logs } = await connectWithLog(new MemoryDocumentStore());
    await client.callTool({
      name: 'create_document',
      arguments: {
        schema: 'invoice/v1',
        frontmatter: { invoiceNumber: 'INV-9' },
        body: '# 請求書',
        path: 'invoices/INV-9.md',
      },
    });
    expect(logs).toEqual([
      { type: 'log', tool: 'create_document', ok: true, ts: 12345, path: 'invoices/INV-9.md' },
    ]);
  });

  it('失敗ツールは ok=false・detail 付きのログを発火する', async () => {
    const { client, logs } = await connectWithLog(new MemoryDocumentStore());
    await client.callTool({ name: 'read_document', arguments: { path: 'missing.md' } });
    expect(logs).toHaveLength(1);
    expect(logs[0]?.ok).toBe(false);
    expect(logs[0]?.tool).toBe('read_document');
    expect(logs[0]?.path).toBe('missing.md');
    expect(typeof logs[0]?.detail).toBe('string');
  });

  it('パスを持たないツール（list_schemas）は path 無しのログを発火する', async () => {
    const { client, logs } = await connectWithLog(new MemoryDocumentStore());
    await client.callTool({ name: 'list_schemas', arguments: {} });
    expect(logs).toEqual([{ type: 'log', tool: 'list_schemas', ok: true, ts: 12345 }]);
  });

  it('get_schema は未知 id で ok=false・detail 付きのログを発火する', async () => {
    const { client, logs } = await connectWithLog(new MemoryDocumentStore());
    await client.callTool({ name: 'get_schema', arguments: { schema: 'unknown/v9' } });
    expect(logs).toHaveLength(1);
    expect(logs[0]?.tool).toBe('get_schema');
    expect(logs[0]?.ok).toBe(false);
    expect(logs[0]?.path).toBeUndefined();
    expect(typeof logs[0]?.detail).toBe('string');
  });

  it('TSV 系ツールも path 付きでログを発火する', async () => {
    const store = new MemoryDocumentStore();
    await store.write('sheets/t.tsv', SHEET_TSV);
    const logs: ToolLogEntry[] = [];
    const server = createServer(store, { onLog: (e) => logs.push(e), now: () => 12345 });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-client', version: '0.0.0' });
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
    await client.callTool({
      name: 'append_tsv_row',
      arguments: { path: 'sheets/t.tsv', values: { 'No.': '2' } },
    });
    expect(logs).toEqual([
      { type: 'log', tool: 'append_tsv_row', ok: true, ts: 12345, path: 'sheets/t.tsv' },
    ]);
  });

  it('onLog 未指定でもツールは通常どおり動く（発火は完全に no-op）', async () => {
    // onLog を渡さない既定 connect でツールが往復すれば、フックは既存挙動を壊していない。
    const client = await connect(new MemoryDocumentStore());
    const res = await client.callTool({ name: 'list_schemas', arguments: {} });
    expect((res as CallToolResult).isError).not.toBe(true);
  });
});

describe('createServer / capture_window ツール', () => {
  /** 撮れたことにするアプリ側の代役。 */
  function fakeApp(result: { ok: true; data?: unknown } | { ok: false; error: string }) {
    const requests: { action: string; maxEdge?: number }[] = [];
    return {
      requests,
      request: async (req: { action: string; maxEdge?: number }) => {
        requests.push(req);
        return result;
      },
      settle: () => {},
    };
  }

  async function connectWithApp(app: ReturnType<typeof fakeApp>): Promise<Client> {
    const server = createServer(new MemoryDocumentStore(), {
      app: app as unknown as Parameters<typeof createServer>[1] extends { app?: infer A }
        ? NonNullable<A>
        : never,
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-client', version: '0.0.0' });
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
    return client;
  }

  const shot = {
    data: 'iVBORw0KGgo=',
    width: 1400,
    height: 875,
    windowWidth: 1920,
    windowHeight: 1200,
  };

  it('アプリとの連絡手段が無ければ公開しない', async () => {
    // 画面が無いところで「撮れます」と名乗ると、呼んだ側は時間切れまで待つ。
    const client = await connect(new MemoryDocumentStore());
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).not.toContain('capture_window');
  });

  it('撮れた画像を画像として返す', async () => {
    const app = fakeApp({ ok: true, data: shot });
    const client = await connectWithApp(app);
    const res = (await client.callTool({
      name: 'capture_window',
      arguments: {},
    })) as CallToolResult;
    expect(res.isError).not.toBe(true);
    // 文字として返すと、受け取った側は画像を見られない。
    expect(res.content[0]).toEqual({ type: 'image', data: shot.data, mimeType: 'image/png' });
    expect(app.requests).toEqual([{ action: 'capture-window' }]);
  });

  it('大きさの指定はアプリまで渡す', async () => {
    const app = fakeApp({ ok: true, data: shot });
    const client = await connectWithApp(app);
    await client.callTool({ name: 'capture_window', arguments: { maxEdge: 800 } });
    expect(app.requests).toEqual([{ action: 'capture-window', maxEdge: 800 }]);
  });

  it('撮れなかった理由はそのまま返す', async () => {
    const app = fakeApp({ ok: false, error: 'この環境では窓を撮れません' });
    const client = await connectWithApp(app);
    const res = (await client.callTool({
      name: 'capture_window',
      arguments: {},
    })) as CallToolResult;
    const { text, isError } = parse(res);
    expect(isError).toBe(true);
    expect(text).toMatchObject({ ok: false, error: 'この環境では窓を撮れません' });
  });

  it('画像になっていない答えを成功として返さない', async () => {
    // 空の答えを通すと、受け取った側は真っ白な画面を見たことになる。
    const app = fakeApp({ ok: true, data: { width: 10 } });
    const client = await connectWithApp(app);
    const res = (await client.callTool({
      name: 'capture_window',
      arguments: {},
    })) as CallToolResult;
    expect(parse(res).isError).toBe(true);
  });
});

describe('createServer / screen ツール', () => {
  function fakeApp(result: { ok: true; data?: unknown } | { ok: false; error: string }) {
    const requests: { action: string; agent?: unknown }[] = [];
    return {
      requests,
      request: async (req: { action: string; agent?: unknown }) => {
        requests.push(req);
        return result;
      },
      settle: () => {},
    };
  }

  async function connectWithApp(app: ReturnType<typeof fakeApp>): Promise<Client> {
    const server = createServer(new MemoryDocumentStore(), {
      app: app as unknown as Parameters<typeof createServer>[1] extends { app?: infer A }
        ? NonNullable<A>
        : never,
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-client', version: '0.0.0' });
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
    return client;
  }

  it('アプリとの連絡手段が無ければ公開しない', async () => {
    const client = await connect(new MemoryDocumentStore());
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).not.toContain('screen');
  });

  it('押す依頼を、見えている文字のままアプリへ渡す', async () => {
    const app = fakeApp({ ok: true });
    const client = await connectWithApp(app);
    const res = (await client.callTool({
      name: 'screen',
      arguments: { action: 'click', target: 'MCP', message: 'ここを開きます' },
    })) as CallToolResult;
    expect(res.isError).not.toBe(true);
    expect(app.requests).toEqual([
      { action: 'screen', agent: { action: 'click', target: 'MCP', message: 'ここを開きます' } },
    ]);
  });

  it('形の合わない依頼はアプリへ送らずに断る', async () => {
    const app = fakeApp({ ok: true });
    const client = await connectWithApp(app);
    const res = (await client.callTool({
      name: 'screen',
      arguments: { action: 'go', hash: 'https://example.com' },
    })) as CallToolResult;
    expect(parse(res).isError).toBe(true);
    expect(app.requests).toEqual([]);
  });

  it('見つからなかった・窓が無かった理由はそのまま返す', async () => {
    const app = fakeApp({ ok: false, error: '「保存」が画面に見つかりません' });
    const client = await connectWithApp(app);
    const res = (await client.callTool({
      name: 'screen',
      arguments: { action: 'click', target: '保存' },
    })) as CallToolResult;
    const { text, isError } = parse(res);
    expect(isError).toBe(true);
    expect(text).toMatchObject({ ok: false, error: '「保存」が画面に見つかりません' });
  });
});
