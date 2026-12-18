/**
 * CodeMirror 6 の Markdown（YAML frontmatter 付き）エディターを構築する
 * 命令的ラッパー（DESIGN §6.1）。
 *
 * テーマは DESIGN §2 のデザイントークン（CSS 変数）で組むため、CodeMirror の DOM が
 * アプリ文書ツリー内に置かれる＝`:root[data-theme]` のライト/ダークが自動で
 * 継承される（右ペインの iframe と違い刻印不要）。よって light/dark 2 種は
 * CSS 変数の解決結果として無コストで両対応する。
 *
 * レイアウトは DOM 前提が崩れやすいので tauri dev / vite build で実機検証し、単体テストは
 * レイアウトに依らない選択の通知だけを jsdom で持つ。編集イベントの間引き
 * （debounce）は純ロジックとして別途 TDD 済み（[[debounce]]）。
 */
import { Compartment, EditorState, Prec, type Extension } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { basicSetup } from 'codemirror';
import { indentWithTab } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import { yamlFrontmatter } from '@codemirror/lang-yaml';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';
import type { EditorFocusInfo } from '$lib/layout/scrollSync';
import { searchHighlightField } from './editorSearchBinding';
import { peerMarksField, setPeerMarks, type PeerMarksPayload } from './peerMarksField';
import { diffEdit } from './textDiff';
import { yTextSync } from './yTextSync';
import type * as Y from 'yjs';

export interface MarkdownEditorOptions {
  /** マウント先の要素。 */
  parent: HTMLElement;
  /** 初期ドキュメント（生の .md）。 */
  doc: string;
  /** ユーザー編集でドキュメントが変わるたびに呼ばれる（プログラム更新では発火しない）。 */
  onChange: (value: string) => void;
  /**
   * フォーカス位置が変わるたびに「フォーカス行＋スクロール寸法」を渡す（プレビュー追従用）。
   * - スクロール時: 表示領域の先頭行を focusLine とする（rAF で 1 フレーム 1 回に間引き）。
   * - カーソル移動時: カーソルのある行を focusLine とする。
   * 親側（+page）がこの行の文言をプレビューで検索して位置合わせする（[[scrollSync]]）。
   */
  onSync?: (info: EditorFocusInfo) => void;
  /**
   * カーソルのある行（1 始まり）が変わるたびに呼ばれる。スクロールでは発火しない
   * （相手へ送る居場所はカーソルで決まり、眺めているだけの位置は送らない）。
   */
  onCursor?: (line: number) => void;
  /**
   * Mod+F（Ctrl/Cmd+F）が押されたとき呼ばれる。CodeMirror 既定の検索パネルを使わず、
   * アプリ共通の SearchBar を開くための橋。未指定なら既定の検索キー無効化のみ。
   */
  onFind?: () => void;
  /** 初期の読み取り専用状態。省略時は編集可。 */
  readOnly?: boolean;
}

export interface MarkdownEditorHandle {
  /** 内部の EditorView（高度な操作用）。 */
  view: EditorView;
  /** プログラム的にドキュメントを差し替える（onChange は発火しない）。別ファイルを開く際に使う。 */
  setDoc(value: string): void;
  /** 現在のドキュメント全文。 */
  getDoc(): string;
  /**
   * 指定位置へカーソルを置き、画面へ入れる。別のファイルの見出しをリンクで
   * 指されたときに使う。文書の外を指されたら何もしない。
   */
  revealOffset(offset: number): void;
  /**
   * 読み取り専用の入り切り。参考データ（.json / .xml）を開いている間に使う。
   * 編集させないことが、そのまま「保存が起きない」ことの保証になる
   * （自動保存は本文が変わったときだけ動くため）。
   */
  setReadOnly(flag: boolean): void;
  /** 同じ文書を開いている相手の居場所を描き直す。文書は書き換えない。 */
  setPeerMarks(payload: PeerMarksPayload): void;
  /**
   * 同時編集の写しを付け外しする（null で外す）。付けている間は、打った分が写しへ入り、
   * 相手の書き換えがエディタに出る。付けるときは写しの中身にエディタを揃える。
   */
  setCoEdit(text: Y.Text | null): void;
  /** リソース破棄（onDestroy から呼ぶ）。 */
  destroy(): void;
}

// エディターの外枠（背景・キャレット・選択・ガター）は CSS 変数で組み、
// アプリテーマに自動追従させる。
const tokenTheme = EditorView.theme({
  '&': {
    height: '100%',
    color: 'var(--text-primary)',
    backgroundColor: 'var(--bg-app)',
    fontSize: 'var(--text-sm-size)',
  },
  '.cm-scroller': {
    fontFamily: 'var(--font-mono)',
    lineHeight: '1.7',
  },
  '.cm-content': {
    caretColor: 'var(--accent)',
    padding: 'var(--space-4) 0',
  },
  '.cm-cursor, .cm-dropCursor': {
    borderLeftColor: 'var(--accent)',
  },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection':
    {
      backgroundColor: 'var(--selection-bg)',
    },
  '.cm-gutters': {
    backgroundColor: 'var(--bg-app)',
    color: 'var(--text-tertiary)',
    border: 'none',
    borderRight: '1px solid var(--border)',
  },
  '.cm-activeLine': {
    backgroundColor: 'var(--bg-subtle)',
  },
  '.cm-activeLineGutter': {
    backgroundColor: 'var(--bg-subtle)',
    color: 'var(--text-secondary)',
  },
  '.cm-matchingBracket, &.cm-focused .cm-matchingBracket': {
    backgroundColor: 'var(--accent-subtle)',
    outline: '1px solid var(--accent-border)',
  },
  // 共通検索のマッチ強調（全マッチ＝淡いアクセント地／現在マッチ＝濃く枠付き）。
  '.cm-search-match': {
    backgroundColor: 'var(--accent-subtle)',
    borderRadius: '2px',
  },
  '.cm-search-match-current': {
    backgroundColor: 'var(--accent)',
    color: 'var(--bg-app)',
    outline: '1px solid var(--accent)',
  },
  // 相手の居場所。行の左端の色帯と、行の終わりの名前札。色相は名前から決まる（--peer-hue）。
  '.cm-peer-line': {
    boxShadow: 'inset 3px 0 0 hsl(var(--peer-hue) 70% 50%)',
  },
  '.cm-peer-names': {
    marginLeft: 'var(--space-2)',
    userSelect: 'none',
  },
  '.cm-peer-name': {
    display: 'inline-block',
    marginLeft: '4px',
    padding: '0 6px',
    borderRadius: '3px',
    fontFamily: 'var(--font-ui)',
    fontSize: 'var(--text-xs-size)',
    lineHeight: '1.6',
    color: '#fff',
    backgroundColor: 'hsl(var(--peer-hue) 70% 42%)',
  },
  // 45 秒届いていない相手は薄く。落ちたのか、ただ止まっているのかは分からないため消さない。
  '.cm-peer-faded': {
    opacity: '0.45',
  },
  // 別のブランチを見ている相手は、同じ行番号でも中身が違いうる。枠だけにして区別する。
  '.cm-peer-other-branch': {
    color: 'hsl(var(--peer-hue) 70% 42%)',
    backgroundColor: 'transparent',
    outline: '1px dashed hsl(var(--peer-hue) 70% 42%)',
  },
});

// 構文ハイライトも CSS 変数で。Markdown（見出し/強調/リンク/コード/引用/罫線）と
// YAML frontmatter（キー/文字列/数値/真偽）を DESIGN §2 のトークンに寄せる。
const tokenHighlight = HighlightStyle.define([
  { tag: t.heading, color: 'var(--accent)', fontWeight: '700' },
  { tag: t.strong, color: 'var(--text-primary)', fontWeight: '700' },
  { tag: t.emphasis, color: 'var(--text-primary)', fontStyle: 'italic' },
  { tag: [t.link, t.url], color: 'var(--accent)', textDecoration: 'underline' },
  { tag: t.monospace, color: 'var(--schema-api-spec)' },
  { tag: t.quote, color: 'var(--text-secondary)', fontStyle: 'italic' },
  { tag: t.list, color: 'var(--text-secondary)' },
  { tag: t.contentSeparator, color: 'var(--text-tertiary)' },
  // YAML frontmatter
  { tag: [t.definition(t.propertyName), t.propertyName], color: 'var(--accent)' },
  { tag: t.keyword, color: 'var(--accent)' },
  { tag: t.string, color: 'var(--text-primary)' },
  { tag: [t.number, t.bool, t.null], color: 'var(--schema-db-spec)' },
  { tag: t.comment, color: 'var(--text-tertiary)', fontStyle: 'italic' },
  { tag: t.meta, color: 'var(--text-tertiary)' },
]);

function baseExtensions(): Extension {
  return [
    basicSetup,
    keymap.of([indentWithTab]),
    // YAML frontmatter を YAML として、本文を Markdown としてハイライト。
    yamlFrontmatter({ content: markdown() }),
    syntaxHighlighting(tokenHighlight),
    tokenTheme,
    searchHighlightField,
    peerMarksField,
    EditorState.tabSize.of(2),
    EditorView.lineWrapping,
  ];
}

// Mod+F を横取りして共通 SearchBar を開く（basicSetup 同梱の検索パネルを出さない）。
// Prec.highest で basicSetup の searchKeymap より先に評価させ、true を返して既定を止める。
function findKeymap(onFind?: () => void): Extension {
  return Prec.highest(
    keymap.of([
      {
        key: 'Mod-f',
        run: () => {
          onFind?.();
          return true;
        },
      },
    ]),
  );
}

// 読み取り専用は後から入れ替えるので区画（Compartment）に載せる。
// EditorState.readOnly だけだと編集用の DOM（contenteditable）が残りキャレットが立つので、
// EditorView.editable も同時に落として「触れない」ことを見た目でも示す。
function readOnlyExtension(flag: boolean): Extension {
  return [EditorState.readOnly.of(flag), EditorView.editable.of(!flag)];
}

export function createMarkdownEditor(options: MarkdownEditorOptions): MarkdownEditorHandle {
  const { parent, doc, onChange, onSync, onCursor, onFind, readOnly = false } = options;
  const readOnlyCompartment = new Compartment();
  const coEditCompartment = new Compartment();

  // プログラム更新（setDoc）中は onChange を抑止し、外部差し替え→再描画の
  // 無限ループを避ける。
  let settingDoc = false;

  // view 生成後に代入。updateListener が構築中に発火しても TDZ に触れないよう前方宣言。
  let scroller: HTMLElement | null = null;
  // 同じ行の中でカーソルが動いても居場所は変わらないので、行が変わったときだけ知らせる。
  let cursorLine = 0;

  // フォーカス行＋スクロール寸法を親へ渡す共通処理。focusLine は 1 始まり。
  const emit = (focusLine: number): void => {
    if (!scroller) return; // 構築中の初回発火（scroller 未設定）はスキップ＝先頭のまま
    onSync?.({
      focusLine,
      scrollTop: scroller.scrollTop,
      scrollHeight: scroller.scrollHeight,
      clientHeight: scroller.clientHeight,
    });
  };

  const updateListener = EditorView.updateListener.of((update) => {
    if (update.docChanged && !settingDoc) {
      onChange(update.state.doc.toString());
    }
    // カーソル移動（選択変更）のたびにカーソル行を親へ通知。プログラム更新中は除く。
    if (update.selectionSet && !settingDoc) {
      const line = update.state.doc.lineAt(update.state.selection.main.head).number;
      if (onSync) emit(line);
      if (onCursor && line !== cursorLine) {
        cursorLine = line;
        onCursor(line);
      }
    }
  });

  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      extensions: [
        findKeymap(onFind),
        baseExtensions(),
        readOnlyCompartment.of(readOnlyExtension(readOnly)),
        coEditCompartment.of([]),
        updateListener,
      ],
    }),
  });

  // スクロール追従: scrollDOM の scroll を rAF で 1 フレーム 1 回に間引き、表示領域の
  // 先頭行（＝スクロール時はフォーカスを先頭行に置く方針）を focusLine として通知する。
  scroller = view.scrollDOM;
  let rafId = 0;
  const topVisibleLine = (): number => {
    // lineBlockAtHeight は内容座標での高さ→行ブロック。scrollTop は表示領域上端の内容座標。
    const block = view.lineBlockAtHeight(view.scrollDOM.scrollTop);
    return view.state.doc.lineAt(block.from).number;
  };
  const emitScroll = (): void => {
    rafId = 0;
    emit(topVisibleLine());
  };
  const handleScroll = (): void => {
    if (rafId !== 0) return; // 既に次フレームで発火予約済み
    rafId = requestAnimationFrame(emitScroll);
  };
  if (onSync) scroller.addEventListener('scroll', handleScroll, { passive: true });

  return {
    view,
    setDoc(value: string): void {
      // 丸ごと差し替えると、1 セルしか変わっていなくても文書全体を読み直すことになる。
      // 変わった範囲だけを渡す（同じなら差分が無いので何も起きない）。
      const edit = diffEdit(view.state.doc.toString(), value);
      if (edit === null) return;
      settingDoc = true;
      view.dispatch({ changes: edit });
      settingDoc = false;
    },
    getDoc(): string {
      return view.state.doc.toString();
    },
    revealOffset(offset: number): void {
      if (offset < 0 || offset > view.state.doc.length) return;
      view.dispatch({
        selection: { anchor: offset },
        // 上端ぴったりだと、指した見出しが画面の縁に貼り付いて前後が見えない。
        effects: EditorView.scrollIntoView(offset, { y: 'start', yMargin: 24 }),
      });
      view.focus();
    },
    setReadOnly(flag: boolean): void {
      if (view.state.readOnly === flag) return;
      view.dispatch({
        effects: readOnlyCompartment.reconfigure(readOnlyExtension(flag)),
      });
    },
    setPeerMarks(payload: PeerMarksPayload): void {
      view.dispatch({ effects: setPeerMarks.of(payload) });
    },
    setCoEdit(text: Y.Text | null): void {
      // 外してから揃える。付いたまま揃えると、揃えた分が写しへ書き戻される。
      view.dispatch({ effects: coEditCompartment.reconfigure([]) });
      if (text === null) return;
      const edit = diffEdit(view.state.doc.toString(), text.toString());
      if (edit !== null) view.dispatch({ changes: edit });
      view.dispatch({ effects: coEditCompartment.reconfigure(yTextSync(text)) });
    },
    destroy(): void {
      scroller?.removeEventListener('scroll', handleScroll);
      if (rafId !== 0) cancelAnimationFrame(rafId);
      view.destroy();
    },
  };
}
