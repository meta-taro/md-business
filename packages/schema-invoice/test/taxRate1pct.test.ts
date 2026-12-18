import { describe, it, expect } from 'vitest';
import { parseAndValidate } from '@md-business/core/runtime';
import { autofillInvoice } from '../src/autofill.js';
import { normalizeInvoiceFrontmatter } from '../src/normalize.js';
import { invoiceSchema } from '../src/index.js';
import type { Invoice } from '../src/index.js';

// 飲食料品の税率 1%（2027-04-01〜2029-03-31）。税率は請求日ではなく売った日で決まるので、
// 3 月締め・4 月発行の請求書には 8% と 1% の明細が並ぶ。
function base(items: Record<string, unknown>[], issueDate = '2027-04-10'): Record<string, unknown> {
  return {
    invoiceNumber: 'INV-1PCT',
    issueDate,
    issuer: { name: '発行者', registrationNumber: 'T1234567890123' },
    recipient: { name: '受領者' },
    items,
  };
}

function toFrontmatter(data: Record<string, unknown>): string {
  const yaml = Object.entries(data)
    .map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
    .join('\n');
  return `---\n${yaml}\n---\n`;
}

describe('税率 1%', () => {
  it('1% の明細と、明細ごとの売った日がスキーマを通る', () => {
    const { data } = autofillInvoice(
      base([
        { name: '米', quantity: 1, unitPrice: 1000, taxRate: 8, date: '2027-03-28' },
        { name: '米', quantity: 1, unitPrice: 1000, taxRate: 1, date: '2027-04-02' },
        { name: '酒', quantity: 1, unitPrice: 1000, taxRate: 10, date: '2027-04-02' },
      ]),
    );
    const result = parseAndValidate<Invoice>(toFrontmatter(data), invoiceSchema);
    expect(result.ok).toBe(true);
  });

  it('10 / 8 / 1 / 0 が並ぶと、税率ごとに 1 回ずつ丸めて集計する', () => {
    const { data } = autofillInvoice(
      base([
        { name: 'A', quantity: 1, unitPrice: 10050, taxRate: 10 },
        { name: 'B', quantity: 1, unitPrice: 5050, taxRate: 8, date: '2027-03-31' },
        { name: 'C', quantity: 3, unitPrice: 333, taxRate: 1 },
        { name: 'D', quantity: 1, unitPrice: 2000, taxRate: 0 },
      ]),
    );
    expect(data['taxSummary']).toEqual({
      standard: { rate: 10, subtotal: 10050, tax: 1005 },
      reduced: { rate: 8, subtotal: 5050, tax: 404 },
      reducedFood: { rate: 1, subtotal: 999, tax: 9 },
      exempt: { rate: 0, subtotal: 2000, tax: 0 },
    });
    expect(data['totals']).toEqual({ subtotal: 18099, tax: 1418, total: 19517 });
  });

  it('1% の明細が無ければ、集計に 1% の器を足さない（今までの出力のまま）', () => {
    const { data } = autofillInvoice(base([{ name: 'A', quantity: 1, unitPrice: 100, taxRate: 8 }], '2026-06-30'));
    expect(Object.keys(data['taxSummary'] as object)).toEqual(['standard', 'reduced', 'exempt']);
  });

  it('1% の明細は軽減税率の対象として印を立てる', () => {
    const { data } = autofillInvoice(base([{ name: 'A', quantity: 1, unitPrice: 100, taxRate: 1 }]));
    const items = data['items'] as Record<string, unknown>[];
    expect(items[0]?.['isReducedRate']).toBe(true);
  });

  it('売った日が期間の外の 1% は警告する（売った日が無ければ発行日で見る）', () => {
    const before = autofillInvoice(base([{ name: 'A', quantity: 1, unitPrice: 100, taxRate: 1, date: '2027-03-31' }]));
    expect(before.warnings.map((w) => w.path)).toContain('items[0].taxRate');
    const after = autofillInvoice(base([{ name: 'A', quantity: 1, unitPrice: 100, taxRate: 1 }], '2029-04-01'));
    expect(after.warnings.map((w) => w.path)).toContain('items[0].taxRate');
    const inside = autofillInvoice(base([{ name: 'A', quantity: 1, unitPrice: 100, taxRate: 1, date: '2029-03-31' }]));
    expect(inside.warnings.filter((w) => w.path === 'items[0].taxRate')).toEqual([]);
  });

  it('期間中の 8% は警告しない（飲食料品以外にも 8% は残る）', () => {
    const { warnings } = autofillInvoice(base([{ name: '新聞', quantity: 1, unitPrice: 100, taxRate: 8 }]));
    expect(warnings.filter((w) => w.path === 'items[0].taxRate')).toEqual([]);
  });

  it('手で書いた 1% の集計も、計算と食い違えば警告する', () => {
    const input = base([{ name: 'A', quantity: 1, unitPrice: 1000, taxRate: 1 }]);
    input['taxSummary'] = {
      standard: { rate: 10, subtotal: 0, tax: 0 },
      reduced: { rate: 8, subtotal: 0, tax: 0 },
      reducedFood: { rate: 1, subtotal: 1000, tax: 11 },
      exempt: { rate: 0, subtotal: 0, tax: 0 },
    };
    const { warnings } = autofillInvoice(input);
    expect(warnings.map((w) => w.path)).toContain('taxSummary.reducedFood.tax');
  });

  it('日本語キーの 取引日 / 販売日 を date に読み替える', () => {
    const { data: normalized } = normalizeInvoiceFrontmatter({
      ...base([]),
      品目: [
        { 品名: 'A', 数量: 1, 単価: 100, 税率: 1, 取引日: '2027-04-02' },
        { 品名: 'B', 数量: 1, 単価: 100, 税率: 1, 販売日: '2027-04-03' },
      ],
    });
    const items = normalized['items'] as Record<string, unknown>[];
    expect(items.map((i) => i['date'])).toEqual(['2027-04-02', '2027-04-03']);
  });
});
