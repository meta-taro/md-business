/**
 * 本モードのページに書いた線を、正本の .md の末尾へ残す形に直す。
 *
 * ページの線は組み幅を 1 とした座標でページに付いている。ページの割れ方は窓の大きさで変わるので、
 * .md には段落に結び付けて残す（座標は段落の箱に対する 0〜1000）。
 * どの段落の線かは、線の中心が入っている段落、無ければいちばん近い段落で決める。
 */
import {
  makeInkAnchor,
  pointsToPath,
  simplifyStroke,
  splitInk,
  writeInk,
  type InkPoint,
  type InkStroke as KeptStroke,
} from '@md-business/core';
import { SHEET_BASE_WIDTH } from './bookSheets';
import type { InkStroke } from './inkModel';

/** ページ上の段落の箱。位置と大きさは組み幅を 1 とした値（ページの左上から）。 */
export interface InkParagraphBox {
  /** 直前の見出しの id。見出しより前の段落なら無し。 */
  heading?: string;
  text: string;
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface InkPage {
  strokes: readonly InkStroke[];
  boxes: readonly InkParagraphBox[];
}

/** 間引きの許し幅（0〜1000 の座標で）。整数に丸める前の 2 は、見た目ではまず分からない。 */
const SIMPLIFY_TOLERANCE = 2;

function center(points: readonly number[]): [number, number] {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i + 1 < points.length; i += 2) {
    minX = Math.min(minX, points[i]!);
    maxX = Math.max(maxX, points[i]!);
    minY = Math.min(minY, points[i + 1]!);
    maxY = Math.max(maxY, points[i + 1]!);
  }
  return [(minX + maxX) / 2, (minY + maxY) / 2];
}

function distanceToBox(x: number, y: number, box: InkParagraphBox): number {
  const dx = Math.max(box.left - x, 0, x - (box.left + box.width));
  const dy = Math.max(box.top - y, 0, y - (box.top + box.height));
  return Math.hypot(dx, dy);
}

/** 線を結び付ける段落の番号。段落が無ければ -1。 */
export function pickParagraph(points: readonly number[], boxes: readonly InkParagraphBox[]): number {
  if (points.length < 2) return -1;
  const [x, y] = center(points);
  let best = -1;
  let bestDistance = Infinity;
  boxes.forEach((box, index) => {
    const d = distanceToBox(x, y, box);
    if (d < bestDistance) {
      best = index;
      bestDistance = d;
    }
  });
  return best;
}

/** 同じ線なら同じ id にする。残すを何度押しても線が増えないように。 */
function strokeId(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `ink-${(hash >>> 0).toString(36)}`;
}

function keep(stroke: InkStroke, box: InkParagraphBox): KeptStroke {
  const points: InkPoint[] = [];
  for (let i = 0; i + 1 < stroke.points.length; i += 2) {
    points.push([
      box.width > 0 ? ((stroke.points[i]! - box.left) / box.width) * 1000 : 0,
      box.height > 0 ? ((stroke.points[i + 1]! - box.top) / box.height) * 1000 : 0,
    ]);
  }
  const path = pointsToPath(simplifyStroke(points, SIMPLIFY_TOLERANCE));
  const anchor = makeInkAnchor(box.heading, box.text);
  return {
    id: strokeId(`${anchor.heading ?? ''}\n${anchor.text}\n${stroke.color}\n${path}`),
    anchor,
    paths: [path],
    color: stroke.color,
    // 太さは組み幅の px で残す（段落の箱の大きさに引きずられないように）。
    width: Math.round(stroke.width * SHEET_BASE_WIDTH * 10) / 10,
  };
}

/** ページの線を、.md に残す形にする。段落の無いページの線は残せないので落とす。 */
export function keptStrokes(pages: readonly InkPage[]): KeptStroke[] {
  return pages.flatMap((page) =>
    page.strokes.flatMap((stroke) => {
      const index = pickParagraph(stroke.points, page.boxes);
      return index < 0 ? [] : [keep(stroke, page.boxes[index]!)];
    })
  );
}

/**
 * 本文の末尾の書き込みへ、ページの線を足す。前からある線（別の人の線など）は消さない。
 * 同じ線は同じ id になるので、二度残しても重ならない。
 */
export function keepInk(source: string, pages: readonly InkPage[]): string {
  const added = keptStrokes(pages);
  if (added.length === 0) return source;
  const ids = new Set(added.map((s) => s.id));
  const { strokes } = splitInk(source);
  return writeInk(source, [...strokes.filter((s) => !ids.has(s.id)), ...added]);
}

/** 線を結び付けられる段落。見出しも 1 段落として数える（見出しに引いた線も残せるように）。 */
const BLOCK_SELECTOR = 'p, li, pre, blockquote, td, th, h1, h2, h3, h4, h5, h6';
const HEADING = /^H[1-6]$/;

/**
 * 各ページの段落の箱を、線と同じ単位（ページの組み幅を 1、左上から）で集める。
 * 見出しはページをまたいで引き継ぐ（章の途中から始まるページもあるため）。
 */
export function collectParagraphBoxes(fits: readonly HTMLElement[]): InkParagraphBox[][] {
  let heading: string | undefined;
  return fits.map((fit) => {
    const page = fit.getBoundingClientRect();
    const boxes: InkParagraphBox[] = [];
    if (page.width <= 0) return boxes;
    for (const el of Array.from(fit.querySelectorAll<HTMLElement>(BLOCK_SELECTOR))) {
      // 段落を抱えた li などは、内側の段落のほうに結び付ける（同じ文字を二重に数えない）。
      if (el.querySelector(BLOCK_SELECTOR)) continue;
      if (HEADING.test(el.tagName)) heading = el.id || undefined;
      const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
      if (text === '') continue;
      const rect = el.getBoundingClientRect();
      boxes.push({
        ...(heading === undefined ? {} : { heading }),
        text,
        left: (rect.left - page.left) / page.width,
        top: (rect.top - page.top) / page.width,
        width: rect.width / page.width,
        height: rect.height / page.width,
      });
    }
    return boxes;
  });
}
