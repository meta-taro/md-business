/**
 * iframe プレビュー用の完全な HTML 文書を組み立てる純関数。
 *
 * デスクトップの右ペインは、用途別ビューワー（renderer-pdf の body 断片）を
 * `<iframe srcdoc>` に隔離して描画する。iframe を使う理由:
 *   - api-spec.css などの文書 CSS を、アプリ本体のスタイルと衝突させない
 *   - 印刷（PDF 出力）時に文書だけを対象にできる
 *
 * iframe の中身は親ドキュメントとは別ツリーなので、アプリ側の
 * `:root[data-theme]` は継承されない。ライト/ダークを一致させるには、この関数が
 * iframe 内 `<html>` に `data-theme` を刻印する必要がある（api-spec.css の
 * ダーク上書きが iframe 内でも効くようにするため）。
 *
 * さらに `color-scheme` も theme に合わせて刻む。これが無いと WebView は文書を
 * ライト既定として扱い、背景無指定の要素の下にある canvas（ルート背景）を白で塗る。
 * そこへダークの文字色（ほぼ白）が乗ると「白地に白文字」で読めなくなる（背景を明示
 * 指定したコードブロックだけ読める、という崩れ方になる）。ネイティブ UI（スクロール
 * バー・フォーム部品）のダーク化も兼ねる。
 *
 * bodyHtml は renderer-pdf 側で値がすべて escape 済みの「断片」なので、ここでは
 * 二重エスケープしない。外から来るのは title / lang / theme のみで、これらは
 * 属性・テキストとして escape する。
 */

export type PreviewTheme = 'light' | 'dark';

export interface PreviewDocumentInput {
  /** renderer-pdf が生成した body HTML 断片（値は escape 済み）。 */
  bodyHtml: string;
  /** インライン化する文書 CSS（api-spec.css 等）のテキスト。 */
  css: string;
  /**
   * CSS を埋め込まず、この URL の外部スタイルシートとして読ませる。
   *
   * 渡すのは静的サイト出力だけ。1 ファイルで完結させたい画面プレビューと単一 HTML
   * 書き出しは埋め込みのままにする（外部参照にすると、送った先で CSS が欠けた
   * 素の HTML になる）。逆にページが何十枚もあるサイトでは、同じ CSS を全ページへ
   * 複製すると出力が膨らみ、直したいときも 1 枚ずつ直すことになる。
   */
  cssHref?: string;
  /** ドキュメントタイトル（<title>）。escape される。 */
  title?: string;
  /** iframe 内 <html data-theme>。アプリのテーマと一致させる。既定 light。 */
  theme?: PreviewTheme;
  /** <html lang>。既定 'ja'。 */
  lang?: string;
  /**
   * iframe 内ショートカット横取りスクリプトを入れるか。既定 true。
   *
   * false にするのはアプリの外へ出す HTML（ファイル書き出し・Web 公開）。あのスクリプトは
   * 「親フレームがアプリである」ことを前提にした仕掛けなので、受け取った人がブラウザで
   * 開いたときには、印刷と検索を横取りするだけの邪魔者になる。
   */
  shortcuts?: boolean;
}

/** 属性値・テキスト双方に使える最小 HTML エスケープ。
 *  renderer-pdf にも同等関数はあるが、このモジュール（iframe 組み立て）を
 *  依存ゼロの純ユニットに保つため、あえてローカルに小さく持つ。 */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * iframe 内で走らせるショートカット横取りスクリプト。
 *
 * iframe（プレビュー）にフォーカスがある時の keydown は親 window の
 * `svelte:window onkeydown` へ伝播しないため、親側の Ctrl+P / Ctrl+S ハンドラが
 * 発火せず、WebView2 ネイティブの Ctrl+P が「アプリ全体」を印刷してしまう。
 * これを塞ぐため iframe 自身にも同じ判定を仕込む:
 *   - Ctrl/Cmd+P → iframe 自身を print（＝プレビュー A4 のみ。PDF ボタンと同じ挙動）
 *   - Ctrl/Cmd+S → 親へ postMessage して保存を委譲（iframe から直接は保存できない）
 *   - Ctrl/Cmd+F → 親へ postMessage して共通 SearchBar をプレビュー対象で開く（ネイティブの
 *     WebView 検索ではなくアプリ統一の検索バーを使う。ハイライトは親が contentDocument を
 *     直接操作して行う＝same-origin srcdoc なのでフレーム越しに到達できる）
 *   - Ctrl/Cmd + = / + / ; / - / 0 と Ctrl/Cmd+ホイール → 親へ倍率の変更を渡す（倍率は親が
 *     持ち、ヘッダのボタンと同じ値を動かす。ここで決めると、ボタンとずれる）
 * source を固定文字列にして、親側 resolvePreviewMessage が他フレーム由来を弾けるようにする。
 */
const PREVIEW_SHORTCUT_SCRIPT = `<script>
(function () {
  function primary(e) { return (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey; }
  function post(action) { parent.postMessage({ source: 'md-business-preview', action: action }, '*'); }
  function zoomKey(e) {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
    if (e.key === '=' || e.key === '+' || e.key === ';') return 'zoomIn';
    if (e.shiftKey) return null;
    if (e.key === '-') return 'zoomOut';
    if (e.key === '0') return 'zoomReset';
    return null;
  }
  window.addEventListener('keydown', function (e) {
    var zoom = zoomKey(e);
    if (zoom) {
      e.preventDefault();
      post(zoom);
      return;
    }
    if (!primary(e)) return;
    var k = (e.key || '').toLowerCase();
    if (k === 'p') {
      e.preventDefault();
      post('pdf');
    } else if (k === 's') {
      e.preventDefault();
      post('save');
    } else if (k === 'f') {
      e.preventDefault();
      post('find');
    }
  });
  // 既定のままだとページ全体（アプリの枠ごと）が拡大される。止めるには passive を外す。
  // トラックパッドのピンチは細かい wheel を連続で出すので、間を空けて 1 段ずつにする。
  var lastWheel = 0;
  window.addEventListener('wheel', function (e) {
    if (!(e.ctrlKey || e.metaKey) || e.deltaY === 0) return;
    e.preventDefault();
    if (e.timeStamp - lastWheel < 80) return;
    lastWheel = e.timeStamp;
    post(e.deltaY < 0 ? 'zoomIn' : 'zoomOut');
  }, { passive: false });
})();
</script>`;

/**
 * 表示倍率。値は親が `--preview-zoom` に入れる。
 * 画面の上だけに効かせる（印刷＝PDF は A4 の正本なので、倍率に関わらず 100% で刷る）。
 */
const PREVIEW_ZOOM_STYLE = '<style>@media screen { html { zoom: var(--preview-zoom, 1); } }</style>';

/**
 * 本のように読む画面（見開き）。`<html class="mdb-book">` のときだけ効く。
 *
 * 本文を CSS の段組みで割り、1 段を 1 ページとして横へ並べ、変形でずらしてめくる。
 * 寸法はすべて親（bookReader）が px で変数に入れる。`vh` を使わないのは、倍率（zoom）を
 * 掛けた文書の中では `vh` が窓の高さとずれるため。
 *
 * 文書の CSS は body に幅や余白を付けていることがあるので、ここだけ `!important` で上書きする。
 * 切り替えは class だけで済むので、モードを変えても srcdoc を組み直さない（読んでいた位置が残る）。
 * 原本のページの区切りがある文書は `mdb-sheets` も付き、段組みをやめて区切りごとの入れ物を横へ並べる。
 * 画面の上だけに効かせる（印刷＝PDF は今までどおり縦に流す）。
 */
const BOOK_STYLE = `<style>@media screen {
html.mdb-book { overflow: hidden !important; }
html.mdb-book body {
  box-sizing: border-box !important;
  margin: 0 !important;
  width: auto !important;
  max-width: none !important;
  height: var(--book-height) !important;
  padding: var(--book-pad-y) var(--book-pad-x) !important;
  column-count: var(--book-columns);
  column-gap: var(--book-gap);
  column-fill: auto;
  overflow: visible !important;
  transform: translateX(calc(var(--book-shift, 0) * -1px));
  transition: transform .28s ease;
}
html.mdb-book pre, html.mdb-book table, html.mdb-book figure, html.mdb-book .mermaid { break-inside: avoid; }
html.mdb-book img, html.mdb-book svg, html.mdb-book video, html.mdb-book canvas {
  max-width: 100%;
  max-height: calc(var(--book-height) - var(--book-pad-y) * 2);
  object-fit: contain;
  break-inside: avoid;
}
html.mdb-book.mdb-sheets body {
  display: flex; align-items: stretch; gap: var(--book-gap);
  column-count: auto;
}
html.mdb-book .mdb-sheet {
  flex: 0 0 var(--sheet-width); width: var(--sheet-width);
  height: 100%; overflow: hidden;
}
html.mdb-book .mdb-sheet-fit {
  position: relative;
  width: var(--sheet-base-width, 640px);
  transform: scale(var(--sheet-scale, 1)); transform-origin: top left;
}
html.mdb-book .mdb-sheet-fit > svg.mdb-ink {
  position: absolute; inset: 0; width: 100%; height: 100%;
  max-width: none; max-height: none; overflow: visible; pointer-events: none;
}
html.mdb-book.mdb-inking .mdb-sheet-fit > svg.mdb-ink {
  pointer-events: auto; touch-action: none; cursor: crosshair;
}
html.mdb-book .mdb-lemma {
  text-decoration: underline dotted; text-decoration-color: rgba(128,128,128,.6);
  text-underline-offset: 3px; cursor: pointer; border-radius: 2px;
}
html.mdb-book .mdb-lemma:hover, html.mdb-book .mdb-lemma:focus-visible { background: rgba(128,128,128,.16); outline: none; }
html.mdb-book svg.mdb-ink path { fill: none; stroke-linecap: round; stroke-linejoin: round; }
html.mdb-book svg.mdb-ink path.mdb-ink-highlighter { opacity: .4; mix-blend-mode: multiply; }
html.mdb-book .mdb-ink-bar {
  position: fixed; top: 6px; right: 6px; display: flex; align-items: center; gap: 2px;
  padding: 3px; border-radius: 8px; background: rgba(128,128,128,.14);
  opacity: .6; transition: opacity .15s;
}
html.mdb-book .mdb-ink-bar:hover, html.mdb-book.mdb-inking .mdb-ink-bar { opacity: 1; }
html.mdb-book .mdb-ink-bar button {
  box-sizing: border-box; display: grid; place-items: center; margin: 0;
  width: 28px; height: 28px; padding: 0; border: none; border-radius: 6px;
  background: transparent; color: inherit; cursor: pointer;
}
html.mdb-book .mdb-ink-bar button:hover { background: rgba(128,128,128,.2); }
html.mdb-book .mdb-ink-bar button[aria-pressed="true"] { background: rgba(128,128,128,.34); }
html.mdb-book .mdb-ink-bar button svg { width: 18px; height: 18px; max-height: none; }
html.mdb-book .mdb-ink-bar .mdb-ink-color::before {
  content: ''; width: 14px; height: 14px; border-radius: 50%;
  background: var(--ink-color); box-shadow: 0 0 0 1px rgba(128,128,128,.5);
}
html.mdb-book .mdb-ink-bar .mdb-ink-color[aria-pressed="true"]::before {
  box-shadow: 0 0 0 2px Canvas, 0 0 0 3.5px var(--ink-color);
}
html.mdb-book .mdb-sheet div.page {
  margin: 0 0 .6em; font: 600 12px/1.4 system-ui, sans-serif; opacity: .55;
}
html.mdb-book .mdb-book-page {
  position: fixed; left: 50%; bottom: 4px; transform: translateX(-50%);
  margin: 0; padding: 2px 10px; border: none; border-radius: 6px;
  background: transparent; color: inherit;
  font: 12px/1.4 system-ui, sans-serif; opacity: .55; cursor: pointer;
}
html.mdb-book .mdb-book-page:hover { opacity: 1; background: rgba(128,128,128,.18); }
html.mdb-book .mdb-book-jump {
  position: fixed; left: 50%; bottom: 28px; transform: translateX(-50%);
  box-sizing: border-box; width: 120px; padding: 4px 8px;
  border: 1px solid rgba(128,128,128,.5); border-radius: 6px;
  background: Canvas; color: CanvasText; font: 13px/1.4 system-ui, sans-serif;
}
html.mdb-book .mdb-book-jump[aria-invalid="true"] { border-color: #d33; }
html.mdb-book .mdb-book-jump[hidden] { display: none; }
html.mdb-book .mdb-book-prev, html.mdb-book .mdb-book-next {
  position: fixed; top: 50%; transform: translateY(-50%);
  box-sizing: border-box; display: block; margin: 0;
  width: 32px; height: 56px; padding: 0; border: none; border-radius: 8px;
  background: rgba(128,128,128,.14); color: inherit; opacity: .6; cursor: pointer;
  transition: opacity .15s, background .15s;
}
html.mdb-book .mdb-book-prev::before, html.mdb-book .mdb-book-next::before {
  content: ''; position: absolute; top: 50%; left: 50%;
  width: 10px; height: 10px; border: solid currentColor; border-width: 2px 2px 0 0;
}
html.mdb-book .mdb-book-prev::before { transform: translate(-30%, -50%) rotate(-135deg); }
html.mdb-book .mdb-book-next::before { transform: translate(-70%, -50%) rotate(45deg); }
html.mdb-book .mdb-book-prev { left: 4px; }
html.mdb-book .mdb-book-next { right: 4px; }
html.mdb-book .mdb-book-prev:hover, html.mdb-book .mdb-book-next:hover { opacity: 1; background: rgba(128,128,128,.28); }
html.mdb-book .mdb-book-prev[hidden], html.mdb-book .mdb-book-next[hidden] { display: none; }
html.mdb-book .mdb-book-hint {
  position: fixed; left: 50%; bottom: 28px; transform: translateX(-50%);
  padding: 6px 14px; border-radius: 999px;
  background: rgba(0,0,0,.72); color: #fff;
  font: 13px/1.4 system-ui, sans-serif; pointer-events: none;
  animation: mdb-book-hint 6s ease forwards;
}
@keyframes mdb-book-hint { 0%, 80% { opacity: 1; } 100% { opacity: 0; } }
}</style>`;

/**
 * 印刷のとき、上下の余白へ空の欄を置く。
 *
 * WebView の印刷は、余白に日時・題・URL（`tauri.localhost`）・ページ番号を自分で刷り込む。
 * 印刷ダイアログで外せるが、既定が「刷る」なので、黙って PDF に残る。
 * 余白を 0 にした 1 ページ目にだけ出ないので、2 ページ目以降を開くまで気づけない。
 *
 * 文書の側が同じ辺に欄（`@top-center` など）を持つと、WebView は自分のものを刷らない。
 * 中身の無い欄を置いて、それを使う。文書の CSS より前に置くので、文書が自分の欄
 * （ページ番号など）を書けばそちらが勝つ。
 */
const PRINT_MARGIN_STYLE =
  "<style>@media print { @page { @top-center { content: ''; } @bottom-center { content: ''; } } }</style>";

export function buildPreviewDocument(input: PreviewDocumentInput): string {
  const {
    bodyHtml,
    css,
    cssHref,
    title = '',
    theme = 'light',
    lang = 'ja',
    shortcuts = true,
  } = input;
  const script = shortcuts ? `\n${PREVIEW_SHORTCUT_SCRIPT}` : '';
  const style =
    cssHref === undefined
      ? `<style>${css}</style>`
      : `<link rel="stylesheet" href="${escapeHtml(cssHref)}">`;

  return `<!doctype html>
<html lang="${escapeHtml(lang)}" data-theme="${escapeHtml(theme)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>:root { color-scheme: ${escapeHtml(theme)}; }</style>
${PRINT_MARGIN_STYLE}
${style}${shortcuts ? `
${PREVIEW_ZOOM_STYLE}
${BOOK_STYLE}` : ''}
</head>
<body>
${bodyHtml}${script}
</body>
</html>`;
}
