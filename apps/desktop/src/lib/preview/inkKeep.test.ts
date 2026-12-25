import { describe, expect, it } from 'vitest';
import { splitInk, writeInk, type InkStroke as KeptStroke } from '@md-business/core';
import { keepInk, keptStrokes, pickParagraph, type InkParagraphBox } from './inkKeep';
import type { InkStroke } from './inkModel';

const first: InkParagraphBox = { heading: 'dai-1-shou', text: '最初の段落です。', left: 0, top: 0, width: 1, height: 0.1 };
const second: InkParagraphBox = { heading: 'dai-2-shou', text: '二つ目の段落です。', left: 0, top: 0.2, width: 1, height: 0.1 };

function pen(points: number[]): InkStroke {
  return { tool: 'pen', color: '#d33333', width: 0.004, points };
}

describe('pickParagraph', () => {
  it('線の中心が入っている段落を選ぶ', () => {
    expect(pickParagraph([0.1, 0.22, 0.5, 0.26], [first, second])).toBe(1);
  });

  it('どの段落にも入っていなければ、いちばん近い段落を選ぶ', () => {
    expect(pickParagraph([0.1, 0.12, 0.2, 0.13], [first, second])).toBe(0);
    expect(pickParagraph([0.1, 0.18, 0.2, 0.18], [first, second])).toBe(1);
  });

  it('段落が無ければ -1', () => {
    expect(pickParagraph([0.1, 0.1], [])).toBe(-1);
  });
});

describe('keptStrokes', () => {
  it('段落の箱に対する 0〜1000 の座標にして、段落へ結び付ける', () => {
    const [kept] = keptStrokes([{ strokes: [pen([0, 0.2, 0.5, 0.29, 1, 0.3])], boxes: [first, second] }]);
    expect(kept!.anchor).toEqual({ heading: 'dai-2-shou', text: '二つ目の段落です。' });
    expect(kept!.paths).toEqual(['M 0 0 L 500 900 L 1000 1000']);
    expect(kept!.color).toBe('#d33333');
    expect(kept!.width).toBeCloseTo(2.6, 1);
  });

  it('見出しより前の段落には heading を付けない', () => {
    const lead: InkParagraphBox = { text: '前書き', left: 0, top: 0, width: 1, height: 0.1 };
    const [kept] = keptStrokes([{ strokes: [pen([0.1, 0.05, 0.2, 0.05])], boxes: [lead] }]);
    expect(kept!.anchor).toEqual({ text: '前書き' });
  });

  it('真っすぐな線の途中の点は間引く', () => {
    const points = Array.from({ length: 50 }, (_, i) => [i / 49, 0.05]).flat();
    const [kept] = keptStrokes([{ strokes: [pen(points)], boxes: [first] }]);
    expect(kept!.paths).toEqual(['M 0 500 L 1000 500']);
  });

  it('段落の無いページの線は残さない', () => {
    expect(keptStrokes([{ strokes: [pen([0.1, 0.1])], boxes: [] }])).toEqual([]);
  });

  it('同じ線からは同じ id を作る（何度残しても増えない）', () => {
    const page = { strokes: [pen([0, 0.2, 1, 0.3])], boxes: [first, second] };
    expect(keptStrokes([page])[0]!.id).toBe(keptStrokes([page])[0]!.id);
  });
});

describe('keepInk', () => {
  const body = '# 第1章\n\n最初の段落です。\n';
  const page = { strokes: [pen([0, 0, 1, 0.1])], boxes: [first] };

  it('本文の末尾へ書き込みを足し、本文は変えない', () => {
    const next = keepInk(body, [page]);
    const split = splitInk(next);
    expect(split.body).toBe(body);
    expect(split.strokes).toHaveLength(1);
  });

  it('二度残しても同じ線は重ならない', () => {
    const twice = keepInk(keepInk(body, [page]), [page]);
    expect(splitInk(twice).strokes).toHaveLength(1);
  });

  it('前からある書き込み（別の人の線など）は消さない', () => {
    const other: KeptStroke = { id: 'other', anchor: { text: '最初の段落' }, paths: ['M 1 1 L 2 2'] };
    const next = keepInk(writeInk(body, [other]), [page]);
    expect(splitInk(next).strokes.map((s) => s.id)).toContain('other');
    expect(splitInk(next).strokes).toHaveLength(2);
  });

  it('残す線が無ければ本文をそのまま返す', () => {
    expect(keepInk(body, [{ strokes: [], boxes: [first] }])).toBe(body);
  });
});
