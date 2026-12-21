import { describe, expect, it } from 'vitest';
import { planResizeKey, RESIZE_KEY_STEP } from './gridResizeKey';

describe('planResizeKey', () => {
  it('列のつまみは左右の矢印で狭める・広げる', () => {
    expect(planResizeKey('ArrowLeft', 'column', false)).toEqual({ kind: 'step', delta: -RESIZE_KEY_STEP });
    expect(planResizeKey('ArrowRight', 'column', false)).toEqual({ kind: 'step', delta: RESIZE_KEY_STEP });
  });

  it('行のつまみは上下の矢印で低くする・高くする', () => {
    expect(planResizeKey('ArrowUp', 'row', false)).toEqual({ kind: 'step', delta: -RESIZE_KEY_STEP });
    expect(planResizeKey('ArrowDown', 'row', false)).toEqual({ kind: 'step', delta: RESIZE_KEY_STEP });
  });

  it('向きの違う矢印は受け取らない（表の移動に使われる）', () => {
    expect(planResizeKey('ArrowUp', 'column', false)).toBeNull();
    expect(planResizeKey('ArrowLeft', 'row', false)).toBeNull();
  });

  it('Shift を押すと 1 回の幅が細かくなる', () => {
    expect(planResizeKey('ArrowRight', 'column', true)).toEqual({ kind: 'step', delta: 1 });
    expect(planResizeKey('ArrowUp', 'row', true)).toEqual({ kind: 'step', delta: -1 });
  });

  it('Enter と Home はダブルクリックと同じく合わせ直す', () => {
    expect(planResizeKey('Enter', 'column', false)).toEqual({ kind: 'fit' });
    expect(planResizeKey('Home', 'row', false)).toEqual({ kind: 'fit' });
  });

  it('ほかのキーは受け取らない', () => {
    expect(planResizeKey('a', 'column', false)).toBeNull();
    expect(planResizeKey('Tab', 'row', false)).toBeNull();
  });
});
