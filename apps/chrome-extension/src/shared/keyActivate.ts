/**
 * ボタンでない要素を、キー操作でも押せるようにする。
 *
 * ポップアップのドロップ枠は hidden の file input を指す <label> で、マウスでは開けるが
 * Tab で止まらず、キーボードだけではファイルを選べなかった。
 */
export function activateOnKey(el: HTMLElement, onActivate: () => void): void {
  el.tabIndex = 0;
  el.setAttribute('role', 'button');
  el.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    onActivate();
  });
}
