import type { TaxRate } from './types.js';

export type TaxRounding = 'floor' | 'round' | 'ceil';

export interface AutofillWarning {
  path: string;
  message: string;
}

export interface AutofillResult {
  data: Record<string, unknown>;
  warnings: AutofillWarning[];
}

/**
 * Fill in `taxSummary` and `totals` from `items[]` so authors only have to
 * write the line items. If the author also supplied a summary or totals
 * block, the computed values are diffed against the supplied ones and any
 * mismatch is emitted as a warning rather than silently overwritten — keeps
 * a hand-tuned override path open without burying calculation errors.
 *
 * Tax is computed per-rate (compliance with 適格請求書: one rounding step
 * per tax rate, not per line item). Default rounding is `floor`, which
 * matches the dominant B2B convention in Japan.
 *
 * Mutates a shallow clone; the original input is not modified.
 */
export function autofillInvoice(input: unknown): AutofillResult {
  const warnings: AutofillWarning[] = [];
  if (!isPlainObject(input)) return { data: {}, warnings };

  const data: Record<string, unknown> = { ...input };

  if (!data['schemaVersion']) data['schemaVersion'] = 'invoice/v1';

  const rounding = resolveRounding(data['taxRounding']);
  // Remove the directive so it doesn't leak past Ajv's additionalProperties:false.
  delete data['taxRounding'];

  const items = Array.isArray(data['items']) ? data['items'] : [];
  applyItemDefaults(items, warnings);
  checkFoodRatePeriod(items, data['issueDate'], warnings);
  checkIssuerQualification(data['issuer'], warnings);

  const buckets = computeBuckets(items, rounding);
  const computedSummary = buildSummary(buckets, hasRate(items, 1));

  const supplied = data['taxSummary'];
  if (supplied == null) {
    data['taxSummary'] = computedSummary;
  } else if (isPlainObject(supplied)) {
    diffSummary(supplied, computedSummary, warnings);
  }

  const subtotal = RATES.reduce<number>((sum, rate) => sum + buckets[rate].subtotal, 0);
  const tax = RATES.reduce<number>((sum, rate) => sum + buckets[rate].tax, 0);
  const computedTotals = { subtotal, tax, total: subtotal + tax };

  const suppliedTotals = data['totals'];
  if (suppliedTotals == null) {
    data['totals'] = computedTotals;
  } else if (isPlainObject(suppliedTotals)) {
    diffTotals(suppliedTotals, computedTotals, warnings);
  }

  return { data, warnings };
}

function resolveRounding(value: unknown): TaxRounding {
  if (value === 'floor' || value === 'round' || value === 'ceil') return value;
  return 'floor';
}

/**
 * 適格請求書発行事業者（登録番号あり）と免税事業者（taxExemptIssuer: true）は
 * 排他関係。両方を満たす / 両方欠ける状態は authoring ミスの可能性が高いので
 * 警告に上げる。スキーマ側では両方 optional にしてあり、validate は通る。
 */
function checkIssuerQualification(issuer: unknown, warnings: AutofillWarning[]): void {
  if (!isPlainObject(issuer)) return;
  const hasReg = typeof issuer['registrationNumber'] === 'string' && issuer['registrationNumber'].length > 0;
  const taxExempt = issuer['taxExemptIssuer'] === true;
  if (hasReg && taxExempt) {
    warnings.push({
      path: 'issuer.taxExemptIssuer',
      message: '登録番号と免税事業者フラグ（taxExemptIssuer: true）が両方指定されています。適格請求書発行事業者なら taxExemptIssuer を外し、免税事業者なら登録番号を外してください。',
    });
  }
  if (!hasReg && !taxExempt) {
    warnings.push({
      path: 'issuer.registrationNumber',
      message: '登録番号が指定されていません。適格請求書として発行する場合は T で始まる 13 桁の登録番号を指定してください。免税事業者として発行する場合は「免税事業者: true」を指定してください。',
    });
  }
}

function applyItemDefaults(items: unknown[], warnings: AutofillWarning[]): void {
  items.forEach((item, idx) => {
    if (!isPlainObject(item)) return;
    if ((item['taxRate'] === 8 || item['taxRate'] === 1) && item['isReducedRate'] === undefined) {
      // 軽減税率 (8% / 1%) items are required by 適格請求書 regulation to be flagged.
      // Auto-set the flag instead of forcing every author to remember it.
      item['isReducedRate'] = true;
    }
    if (item['taxRate'] === 8 && item['isReducedRate'] === false) {
      warnings.push({
        path: `items[${idx}].isReducedRate`,
        message: '8% は軽減税率です。isReducedRate=false の指定は無視せず明示的に確認してください。',
      });
    }
  });
}

// 飲食料品の 1% が適用される期間（両端を含む）。税率は売った日で決まる。
const FOOD_RATE_FROM = '2027-04-01';
const FOOD_RATE_UNTIL = '2029-03-31';

/**
 * 1% は期間限定の税率なので、期間外の日付で 1% を付けた明細は打ち間違いの可能性が高い。
 * 期間中の 8% は警告しない — 飲食料品以外（新聞など）は 8% のまま残るため。
 */
function checkFoodRatePeriod(items: unknown[], issueDate: unknown, warnings: AutofillWarning[]): void {
  items.forEach((item, idx) => {
    if (!isPlainObject(item) || item['taxRate'] !== 1) return;
    const date = typeof item['date'] === 'string' ? item['date'] : issueDate;
    if (typeof date !== 'string' || date.length === 0) return;
    if (date >= FOOD_RATE_FROM && date <= FOOD_RATE_UNTIL) return;
    warnings.push({
      path: `items[${idx}].taxRate`,
      message: `税率 1% は ${FOOD_RATE_FROM}〜${FOOD_RATE_UNTIL} に売った飲食料品だけに使えます（この明細の日付: ${date}）。売った日が期間外なら 8% にしてください。売った日が発行日と違う場合は明細に「取引日」を書いてください。`,
    });
  });
}

interface Bucket {
  subtotal: number;
  tax: number;
}

type SummaryKey = 'standard' | 'reduced' | 'reducedFood' | 'exempt';
type ComputedSummary = Partial<Record<SummaryKey, Bucket & { rate: TaxRate }>>;

const RATES: readonly TaxRate[] = [10, 8, 1, 0];
const SUMMARY_KEYS: Record<SummaryKey, TaxRate> = { standard: 10, reduced: 8, reducedFood: 1, exempt: 0 };

function hasRate(items: unknown[], rate: TaxRate): boolean {
  return items.some((item) => isPlainObject(item) && item['taxRate'] === rate);
}

/**
 * 1% の器は 1% の明細があるときだけ足す。今までの請求書の出力（3 つの器）を変えないため。
 */
function buildSummary(buckets: Record<TaxRate, Bucket>, withFood: boolean): ComputedSummary {
  const summary: ComputedSummary = {};
  for (const [key, rate] of Object.entries(SUMMARY_KEYS) as [SummaryKey, TaxRate][]) {
    if (key === 'reducedFood' && !withFood) continue;
    summary[key] = { rate, subtotal: buckets[rate].subtotal, tax: buckets[rate].tax };
  }
  return summary;
}

function computeBuckets(items: unknown[], rounding: TaxRounding): Record<TaxRate, Bucket> {
  const buckets: Record<TaxRate, Bucket> = {
    10: { subtotal: 0, tax: 0 },
    8: { subtotal: 0, tax: 0 },
    1: { subtotal: 0, tax: 0 },
    0: { subtotal: 0, tax: 0 },
  };
  for (const item of items) {
    if (!isPlainObject(item)) continue;
    const qty = toNumber(item['quantity']);
    const price = toNumber(item['unitPrice']);
    const rate = item['taxRate'];
    if (!RATES.includes(rate as TaxRate)) continue;
    buckets[rate as TaxRate].subtotal += qty * price;
  }
  for (const rate of RATES) {
    buckets[rate].tax = roundTax(buckets[rate].subtotal * (rate / 100), rounding);
  }
  return buckets;
}

function roundTax(raw: number, mode: TaxRounding): number {
  if (mode === 'floor') return Math.floor(raw);
  if (mode === 'ceil') return Math.ceil(raw);
  return Math.round(raw);
}

function diffSummary(
  supplied: Record<string, unknown>,
  computed: ComputedSummary,
  warnings: AutofillWarning[],
): void {
  for (const key of Object.keys(SUMMARY_KEYS) as SummaryKey[]) {
    const provided = supplied[key];
    const calc = computed[key];
    if (!isPlainObject(provided) || !calc) continue;
    if (toNumber(provided['subtotal']) !== calc.subtotal) {
      warnings.push({
        path: `taxSummary.${key}.subtotal`,
        message: `指定値 ${toNumber(provided['subtotal'])} と計算値 ${calc.subtotal} が一致しません。items から再計算した値を採用します。`,
      });
    }
    if (toNumber(provided['tax']) !== calc.tax) {
      warnings.push({
        path: `taxSummary.${key}.tax`,
        message: `指定値 ${toNumber(provided['tax'])} と計算値 ${calc.tax} が一致しません。items から再計算した値を採用します。`,
      });
    }
  }
}

function diffTotals(
  supplied: Record<string, unknown>,
  computed: { subtotal: number; tax: number; total: number },
  warnings: AutofillWarning[],
): void {
  for (const key of ['subtotal', 'tax', 'total'] as const) {
    if (toNumber(supplied[key]) !== computed[key]) {
      warnings.push({
        path: `totals.${key}`,
        message: `指定値 ${toNumber(supplied[key])} と計算値 ${computed[key]} が一致しません。items から再計算した値を採用します。`,
      });
    }
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toNumber(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return 0;
}
