/**
 * 列幅・行高のつまみをキーボードで動かすときの、キーと動きの対応（DOM 非依存）。
 * ------------------------------------------------------------------
 * つまみはマウスで掴むものだが、マウスを使えない人もいる。フォーカスしたつまみで
 * 矢印キーを押すと 1 段ずつ動き、Enter / Home でダブルクリックと同じ「合わせ直し」になる。
 * 列は左右、行は上下の矢印だけを受け取る。向きの違う矢印まで取ると、表の中を移る
 * つもりの打鍵がつまみに吸われる。
 */

/** 矢印キー 1 回で動かす量（px）。画面の仕切りと同じ量にそろえる。 */
export const RESIZE_KEY_STEP = 24;
/** Shift を押しているときの量（px）。細かく合わせたいとき用。 */
const FINE_STEP = 1;

export type ResizeAxis = 'column' | 'row';

export type ResizeKeyPlan = { kind: 'step'; delta: number } | { kind: 'fit' };

const SHRINK: Record<ResizeAxis, string> = { column: 'ArrowLeft', row: 'ArrowUp' };
const GROW: Record<ResizeAxis, string> = { column: 'ArrowRight', row: 'ArrowDown' };

/** 押したキーでつまみをどう動かすか。受け取らないキーは null。 */
export function planResizeKey(key: string, axis: ResizeAxis, fine: boolean): ResizeKeyPlan | null {
  const step = fine ? FINE_STEP : RESIZE_KEY_STEP;
  if (key === SHRINK[axis]) return { kind: 'step', delta: -step };
  if (key === GROW[axis]) return { kind: 'step', delta: step };
  if (key === 'Enter' || key === 'Home') return { kind: 'fit' };
  return null;
}
