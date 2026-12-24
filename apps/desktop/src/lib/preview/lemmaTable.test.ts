import { describe, expect, it } from 'vitest';
import { parseLemmaTable } from './lemmaTable';

describe('parseLemmaTable', () => {
  it('語 → 見出し語の表を読む', () => {
    expect(parseLemmaTable('{"ran":"run","children":"child"}')).toEqual({ ran: 'run', children: 'child' });
  });

  it('文字列でない値・空の見出し語は捨てる', () => {
    expect(parseLemmaTable('{"ran":"run","a":1,"b":null,"c":"","d":["x"]}')).toEqual({ ran: 'run' });
  });

  it('表でない JSON や壊れた文字は空の表にする', () => {
    expect(parseLemmaTable('[["ran","run"]]')).toEqual({});
    expect(parseLemmaTable('"run"')).toEqual({});
    expect(parseLemmaTable('{ran')).toEqual({});
  });

  it('__proto__ のような名前の語も、ただの語として持つ', () => {
    const table = parseLemmaTable('{"__proto__":"proto","constructor":"construct"}');
    expect(Object.keys(table).sort()).toEqual(['__proto__', 'constructor']);
    expect(({} as Record<string, unknown>).proto).toBeUndefined();
  });
});
