import { beforeEach, describe, expect, it, vi } from 'vitest';
import { activateOnKey } from '../src/shared/keyActivate.js';

describe('activateOnKey — キーで押せない要素をボタンとして扱う', () => {
  let el: HTMLElement;
  beforeEach(() => {
    document.body.innerHTML = '<label id="zone">ファイルを選ぶ</label>';
    el = document.getElementById('zone') as HTMLElement;
  });

  it('Tab で止まり、読み上げではボタンと名乗る', () => {
    activateOnKey(el, () => {});
    expect(el.tabIndex).toBe(0);
    expect(el.getAttribute('role')).toBe('button');
  });

  it.each(['Enter', ' '])('%j で押したことになる', (key) => {
    const onActivate = vi.fn();
    activateOnKey(el, onActivate);
    const event = new KeyboardEvent('keydown', { key, cancelable: true });
    el.dispatchEvent(event);
    expect(onActivate).toHaveBeenCalledTimes(1);
    // Space でページが送られないようにする。
    expect(event.defaultPrevented).toBe(true);
  });

  it('ほかのキーでは押さない', () => {
    const onActivate = vi.fn();
    activateOnKey(el, onActivate);
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', cancelable: true }));
    expect(onActivate).not.toHaveBeenCalled();
  });
});
