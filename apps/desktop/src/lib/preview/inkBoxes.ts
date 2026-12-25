/**
 * 本モードのページから、線を結び付ける段落の箱を集める。
 *
 * 書き込みの道具と一緒に起動時に載るので、core には頼らない（DOM だけで済ませる）。
 */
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
