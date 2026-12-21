<script lang="ts">
  /**
   * カスタム TSV 検証シートの編集グリッド（スプレッドシート化 UX）。
   *
   * Office / Workspace なしで QA が検証を完了できる本命 UI。
   * 「Excel 式モード制」を採る:
   *   - **アクティブセルのみ input 化**。非アクティブセルは軽量な静的表示。
   *   - **nav モード**: ↑↓←→でセル選択枠が動く。Enter/F2/文字入力で edit へ。
   *   - **edit モード**: キャレット編集。↑↓←→は文字内。Esc で nav、Enter で確定して下。
   * キー解決は `gridMode.planGridKey`、セル移動座標は `gridNav.nextCell`、静的表示は
   * `gridModel.cellDisplayText`、いずれも純関数として node 環境 vitest で検査済み。
   * Svelte 側はそれらを描画・フォーカス制御する薄いグルー（manual-verify）。
   */
  import { flushSync, untrack } from 'svelte';
  import { perf } from '$lib/diagnostics/perf.svelte';
  import { cellKey, type SheetComparison } from './sheetCompare';
  import { i18n, t } from '$lib/i18n/i18n.svelte';
  import type { ComputedCounts, EnumChoices, IdentifiedTsv } from '@md-business/schema-test-spec-tsv';
  import {
    applyComputed,
    lockedColumns,
    readComputedColumns,
    readMarks,
    validateTsv,
  } from '@md-business/schema-test-spec-tsv';
  import { isMarked, toggleMarks } from './gridMarks';
  import { findJumpRows } from './gridJump';
  import type { CellMark } from '$lib/presence/cellMarks';
  import {
    addAnnotation,
    annotationFlagText,
    annotationLabel,
    annotationsAt,
    placeAnnotations,
    removeAnnotation,
    setAnnotationBody,
    type PlacedAnnotation,
  } from './gridAnnot';
  import {
    gridWidgets,
    setCell,
    checkboxToCell,
    cellToCheckbox,
    cellDisplayText,
  } from './gridModel';
  import { planGridKey, type GridMode } from './gridMode';
  import { splitRows, showsSplitNotice, nextSplitRow } from './splitNotice';
  import { splitUrlSpans, type UrlSpan } from './urlSpans';
  import { nextCell } from './gridNav';
  import { acceptsLineBreak, handsOffKey, seedFromKey } from './gridEdit';
  import { focusSpotKey, planCellFocus, type FocusWhere } from './gridFocusPlan';
  import { planRowReveal, type RevealState } from './gridReveal';
  import { parseClipboardMatrix, applyPaste, rowToTsv } from './gridClipboard';
  import { duplicateRow, deleteRow, clearRow } from './gridRows';
  import { canFillDown, fillDown } from './gridFill';
  import {
    MIN_COL_WIDTH,
    MAX_COL_WIDTH,
    defaultColWidths,
    resizeColWidth,
    setColWidth,
    fitColWidth,
  } from './gridLayout';
  import {
    DEFAULT_ROW_HEIGHT,
    MIN_ROW_HEIGHT,
    resizeRowHeight,
    setRowHeight,
  } from './gridRowLayout';
  import { rowWindow, scrollToRow, tailSpace } from './gridWindow';
  import { planResizeKey } from './gridResizeKey';
  import { NOTE_FOLD_MIN, noteFoldKey, noteFoldValue, resolveNoteFold } from './noteFold';
  import { clampView, type GridView } from './gridView';
  import ColumnSortFilterMenu from './ColumnSortFilterMenu.svelte';
  import type { ColumnCondition } from './gridColumnFilter';
  import { filterModeOf, sortSpecFor, valueChoicesOf } from './gridColumnMenu';
  import type { SortDirection, SortSpec } from './gridSort';
  import { effectiveRowHeights, mergeMeasuredHeights } from './gridRowMeasure';
  import type { MeasuredSample } from './gridRowMeasure';
  import {
    type ColOverflowMode,
    defaultColModes,
    setColMode,
    colModeMenuItems,
  } from './gridColumnMode';
  import {
    type ColAlign,
    defaultColAligns,
    setColAlign,
    colAlignMenuItems,
    groupAlign,
    alignStyle,
  } from './gridColumnAlign';
  import { spillsRight } from './gridSpill';
  import { dateInputMax } from './gridDateInput';
  import { keepsNativeContextMenu } from './gridContextMenu';
  import {
    readLayout,
    layoutDirectivesToPersist,
    type LayoutDefaults,
    type GridLayout,
  } from './gridLayoutDirectives';
  import {
    type CellRange,
    rangeBounds,
    isInRange,
    isSingleCell,
    extendRange,
    extendRangeTo,
    wholeRange,
    rangeToTsv,
    rowRange,
  } from './gridRange';
  import { summarizeRange, formatSummaryValue } from './gridSummary';
  import { findGridMatches, matchIndexFrom, type CellMatch } from './gridSearch';
  import { unlikeRowIds, unmatchedRowIds } from './gridFilter';
  import { marqueeEdges } from './gridMarquee';
  import { search, type SearchBinding } from '$lib/search/search.svelte';
  import { buildSearchRegex, stepMatchIndex, type SearchOptions } from '$lib/search/searchLogic';
  import { rowMenuItems, rowMenuSelection, type RowMenuAction } from './gridRowMenu';
  import { blameAge, formatBlameAge, type RowBlame } from './rowBlame';
  import { canStartDrag, beginDrag } from './gridDrag';
  import { takePickerRequest, opensOnSingleClick, PICKER_BOTTOM_GAP } from './gridPicker';
  import { displayRowCount, editPaddedCell } from './gridBlankRows';
  import { columnLabels } from './columnLabel';
  import {
    readNotes,
    writeNotes,
    applyNoteEdit,
    removeNoteAt,
    readGroups,
    groupCells,
    writeGroups,
    setGroup,
  } from './gridHeaderDirectives';
  import { readRowTints, rowTintOf } from './gridStyleDirectives';
  import { countLockedPasteCells } from './gridComputed';
  import { hideRow, hiddenRowCount, isHiddenRow, unhideRow } from './gridHidden';
  import { followableLink } from './gridLink';
  import type { SheetLinkIssue } from './linkCheck';
  import type { CellLink, ReviewIssue } from '@md-business/schema-test-spec-tsv';

  interface Props {
    /** 表示・編集対象の TSV ドキュメント（`parseTsv` を `withRowIds` に通した結果）。 */
    doc: IdentifiedTsv;
    /**
     * セル編集で得た新ドキュメントを親へ通知（省略時は読み取り専用）。
     *
     * `edit` は「同じ 1 手の続き」を親の履歴へ伝える識別子。同じセルを打っている間は
     * 同じ値が続く。渡さない変更（貼り付け・行操作など）は常に別の手として積まれる。
     */
    onChange?: (next: IdentifiedTsv, edit?: string) => void;
    /** Ctrl+Z。履歴は親（正本ソース）が持つ。 */
    onUndo?: () => void;
    /** Ctrl+Y / Ctrl+Shift+Z。 */
    onRedo?: () => void;
    /** 控え行（`#@ hidden`）も表に出しているか。外すのは親（読み込み）の担当。 */
    reveal?: boolean;
    /** 控えの表示／非表示の切り替えを親へ通知（省略時は切り替えボタンを出さない）。 */
    onToggleReveal?: () => void;
    /** リンクセルを押したときの指し先（省略時はリンクとして出さない）。 */
    onFollowLink?: (link: CellLink) => void;
    /**
     * 外から指定する移動先（別ファイルのリンクを開いた直後に使う）。
     *
     * `seq` は同じ行を続けて指されたときに 2 回目が無視されないための連番。値だけだと
     * 「同じ指し先＝変化なし」になり、開き直しても動かない。
     */
    jump?: { column: string; value: string; seq: number } | null;
    /**
     * 別シートを指す列（`#@ link`）の照合結果。参照先を読む必要があるので親が渡す。
     *
     * 空でも「問題なし」とは限らない（まだ照合していない / 参照先を開いていない）。
     * 照合できなかったこと自体も 1 件として入ってくる。
     */
    linkIssues?: SheetLinkIssue[];
    /**
     * 指摘の往復（`#@ review`）の裏取り結果。指し先と基準版を読む必要があるので親が渡す。
     *
     * 空でも「食い違いなし」とは限らない（まだ裏取りしていない / 比べる版が無い）。
     */
    reviewIssues?: ReviewIssue[];
    /**
     * 集計列（`#@ computed … = countIn(…)`）の行ごとの件数。相手のファイルを読む必要が
     * あるので親が渡す。
     *
     * 載っていない列は**触らない**。0 を書くと「参照が 1 件も無い」と区別がつかず、
     * 相手を開いていないだけの状態が件数としてファイルへ焼かれる。
     */
    counts?: ComputedCounts;
    /**
     * 選択肢を別シートから引く列（`enum(-> …)`）の選択肢。参照先を読む必要があるので
     * 親が渡す。
     *
     * 載っていない列は**検査しない**。選択肢 0 個として扱うと、参照先を開いていない
     * だけで既存の値が一斉に不正になる。
     */
    choices?: EnumChoices;
    /**
     * 行を最後に変えたコミット（`git blame`）。git を叩くので親が渡す。
     *
     * 載っていない行は**何も出さない**。「履歴なし」と書くと、まだ読めていないだけの行と
     * 一度もコミットしていない行が同じ見た目になる。
     */
    blame?: RowBlame;
    /** 履歴を出しているか。 */
    blameOn?: boolean;
    /** 履歴表示の切り替えを親へ通知（省略時は切り替えボタンを出さない）。 */
    onToggleBlame?: () => void;
    /**
     * 前の版との差（`compareWithVersion` の結果）。比べていない間は null。
     *
     * ここは受け取った印を引くだけで、どの版と比べるかは持たない（親の都合で変わる）。
     * **一部だけ引かない**：比べられなかったときは印が 1 つも無い形で渡ってくる。
     */
    compare?: SheetComparison | null;
    /**
     * 補足行の開閉を覚えるときの名前（省略すると覚えない）。
     *
     * 文書の場所をそのまま使う。開閉は見え方の話で中身ではないので、TSV には書かない。
     */
    sheetKey?: string | null;
    /**
     * 前にこの文書を見ていたときの選択位置とスクロール量。**組み立て時に 1 度だけ**読む。
     * あとから追うと、人が動かした先へ古い位置が割り込む。
     */
    view?: GridView | null;
    /** 選択位置とスクロール量が変わったことを親へ返す（文書ごとに控えてもらう）。 */
    onViewChange?: (view: GridView) => void;
    /**
     * 絞り込みで表から外している行数。0 なら絞り込んでいない。
     *
     * 外した行を預かるのは親（{@link loadGridDoc} の `without`）。ここは件数を出して
     * 戻す口を用意するだけで、どの行を外すかは持たない。**外していること自体が
     * 画面に出ていないと、行が消えたと受け取られる。**
     */
    filteredCount?: number;
    /**
     * 絞り込みを足す（表から外す行 ID を渡す）。省略すると絞り込みの口を出さない。
     *
     * 渡すのは**外す側**の集合。残す側で持つと、絞り込み中に足した行が次の絞り込みで消える。
     */
    onFilter?: (excluded: ReadonlySet<string>) => void;
    /** 並べ替えと絞り込みをすべてやめて、ファイルの並びの全行へ戻す。 */
    onClearFilter?: () => void;
    /**
     * いまの並べ替え。並べていなければ null。並べた結果の行順は親が読み込みの時点で
     * 当ててくるので、ここは見出しの印と計算列の扱いにだけ使う。
     */
    sort?: SortSpec | null;
    /** 列を並べ替える（null で並べ替えをやめる）。 */
    onSort?: (spec: SortSpec | null) => void;
    /** 列ごとの絞り込み条件（列番号 → 条件）。見出しの印に使う。 */
    conditions?: ReadonlyMap<number, ColumnCondition>;
    /** 列の絞り込み条件を置く（null でその列の条件を外す）。 */
    onColumnFilter?: (col: number, condition: ColumnCondition | null) => void;
    /** 同じ表を開いている相手の居場所（セルごと）。文書は書き換えず、枠と名前だけ出す。 */
    peerMarks?: readonly CellMark[];
    /** 選択セル（focus 角）が動いたら呼ぶ。居場所を相手へ伝えるのに使う。 */
    onActiveCell?: (cell: { row: number; col: number }) => void;
  }

  let {
    doc,
    onChange,
    onUndo,
    onRedo,
    reveal = false,
    onToggleReveal,
    onFollowLink,
    jump = null,
    linkIssues = [],
    reviewIssues = [],
    counts = new Map(),
    choices = new Map(),
    blame = new Map(),
    blameOn = false,
    onToggleBlame,
    compare = null,
    sheetKey = null,
    view = null,
    onViewChange,
    filteredCount = 0,
    onFilter,
    onClearFilter,
    sort = null,
    onSort,
    conditions = new Map(),
    onColumnFilter,
    peerMarks = [],
    onActiveCell,
  }: Props = $props();

  // 前に見ていた位置。組み立て時に 1 度だけ読み、今の表の大きさへ収める。
  // 別のタブを見ている間に行が削られていることがあるので、そのまま使わない。
  const restored = untrack(() => clampView(view, doc.rows.length, doc.columns.length));

  /**
   * その行を最後に変えたのが誰でいつか、の 1 行。履歴が無い行は undefined。
   *
   * 突き合わせの鍵は行 ID。表の行番号はマーカー行・ディレクティブ・控え行を落とした
   * 後の番号で、ファイルの行番号とは一致しない。
   */
  function blameLabel(row: number): string | undefined {
    const id = doc.rowIds[row];
    const entry = id === undefined ? undefined : blame.get(id);
    if (entry === undefined) return undefined;
    if (entry.uncommitted) return t('grid.blameUncommitted');
    const age = formatBlameAge(blameAge(entry.timeMs, Date.now()), i18n.locale);
    return `${age} · ${entry.author} · ${entry.summary}`;
  }

  /**
   * 前の版から値が変わったセルか。比べていないときは常に false。
   *
   * 鍵は行 ID と列名。行番号・列番号で引くと、並べ替えや列の移動で印が別のセルへずれる。
   */
  function isChangedCell(row: number, col: number): boolean {
    if (compare === null) return false;
    const id = doc.rowIds[row];
    const name = doc.columns[col]?.name;
    if (id === undefined || name === undefined) return false;
    return compare.changed.has(cellKey(id, name));
  }

  // 手で付けた印（#@ mark）。前の版との突き合わせに落ちない例外だけを指す逃げ道で、
  // 比べていない間も出す（比べようがないから手で付けている、という場面がある）。
  const marks = $derived(readMarks(doc.directives));

  // 相手の居場所。セルを描くたびに配列を探さないよう、行と列の組で引けるようにしておく。
  const peerMarksByCell = $derived(new Map(peerMarks.map((mark) => [`${mark.row}:${mark.col}`, mark])));

  /** そのセルにいる相手。いなければ undefined。 */
  function peersAt(row: number, col: number): CellMark['peers'] | undefined {
    return peerMarksByCell.get(`${row}:${col}`)?.peers;
  }

  /** 名前札のホバーに出す説明。別のブランチ・位置がずれうることを添える。 */
  function peerTitle(peer: CellMark['peers'][number]): string {
    const notes = [
      ...(peer.otherBranch ? [t('presence.otherBranch')] : []),
      ...(peer.shifts ? [t('presence.mayShift')] : []),
    ];
    return notes.length === 0 ? peer.who : `${peer.who}（${notes.join('・')}）`;
  }

  /** 手で印を付けたセルか。 */
  function isMarkedCell(row: number, col: number): boolean {
    return isMarked(marks, doc.rowIds[row], doc.columns[col]?.name);
  }

  /** 選択範囲の印を付け外しする（範囲すべてに付いていれば外す）。 */
  function toggleSelectionMarks(): void {
    if (!editable) return;
    emit(toggleMarks(doc, rangeBounds(selection)), 'mark');
  }

  // ── セルの注釈（#@ annot）。「なぜこの値なのか」をセルの外に持つ。印（#@ mark）と
  //    指し方は同じでも寿命が違う（印は次の版で消える／注釈は残る）ので別立てにしてある。
  //    番号はファイルに持たず、ここで上から振り直す（1 件挿すたびに全行が書き換わるのを
  //    避けるため）。紙では末尾の一覧がこの番号で並ぶ。 ──
  const annotations = $derived(placeAnnotations(doc));

  /** そのセルに付いている注釈（書いた順）。 */
  function cellAnnots(row: number, col: number): PlacedAnnotation[] {
    return annotationsAt(annotations, row, col);
  }

  // 注釈の書き札。index が null なら新規、数値なら記載順での書き換え先。画面の位置ではなく
  // 記載順で指すのは、列名を打ち間違えて表に引けない注釈があっても宛先がずれないため。
  let annotEdit = $state<{
    row: number;
    col: number;
    index: number | null;
    body: string;
    x: number;
    y: number;
  } | null>(null);

  /** 注釈の書き札を、対象セルの左下に開く。 */
  function openAnnotEdit(row: number, col: number, target: PlacedAnnotation | null): void {
    if (!editable) return;
    const rect = gridEl
      ?.querySelector<HTMLElement>(`[data-cell="${row}-${col}"]`)
      ?.getBoundingClientRect();
    annotEdit = {
      row,
      col,
      index: target?.index ?? null,
      body: target?.body ?? '',
      x: rect?.left ?? 0,
      y: rect?.bottom ?? 0,
    };
  }

  /** 選択中のセルに注釈を足す（ショートカット）。 */
  function addAnnotToActive(): void {
    openAnnotEdit(activeCell.row, activeCell.col, null);
  }

  function closeAnnotEdit(): void {
    annotEdit = null;
  }

  /** 書き札の中身を保存する。空にして保存すれば消える（消し方を別に覚えなくてよい）。 */
  function saveAnnotEdit(): void {
    const edit = annotEdit;
    annotEdit = null;
    if (edit === null) return;
    const next =
      edit.index === null
        ? addAnnotation(doc, edit.row, edit.col, edit.body)
        : setAnnotationBody(doc, edit.index, edit.body);
    if (next !== doc) emit(next);
  }

  /** 注釈を消す。 */
  function deleteAnnotEdit(): void {
    const edit = annotEdit;
    annotEdit = null;
    if (edit === null || edit.index === null) return;
    emit(removeAnnotation(doc, edit.index));
  }

  /** 前の版に無かった行か。 */
  function isAddedRow(row: number): boolean {
    const id = doc.rowIds[row];
    return compare !== null && id !== undefined && compare.added.has(id);
  }

  /** 前の版に無かった列か。 */
  function isAddedColumn(col: number): boolean {
    const name = doc.columns[col]?.name;
    return compare !== null && name !== undefined && compare.addedColumns.has(name);
  }

  /** そのセルが印されている理由。印が無ければ undefined。 */
  function diffTitle(row: number, col: number): string | undefined {
    if (isMarkedCell(row, col)) return t('grid.diffMarked');
    if (compare === null) return undefined;
    if (isAddedRow(row)) return t('grid.diffAddedRow');
    if (isAddedColumn(col)) return t('grid.diffAddedColumn');
    if (isChangedCell(row, col)) return t('grid.diffChanged');
    return undefined;
  }

  // 列型 → 入力ウィジェット仕様。列定義の変化に追従。
  const widgets = $derived(gridWidgets(doc.columns, choices));

  // スプレッドシート列座標（A,B,C…AA,AB）。型付きヘッダとは別レイヤーの位置参照バー。
  // フォーマットは変えず、描画専用に列数から算出する。
  const colLetters = $derived(columnLabels(doc.columns.length));

  // 条件付き書式（#@ style …）。指定列の値で行全体を薄く塗り、実施状況を縦に眺めて
  // 掴めるようにする。色は tsv 側に持つので、シートごとに凡例と塗りを揃えられる。
  const rowTints = $derived(readRowTints(doc.directives, doc.columns.map((c) => c.name)));

  // 計算列（#@ computed …）。値がほかから決まる列は、人にも AI にも打たせない。
  // 塞ぐ判定は集合で持ち、書き込み経路（編集・貼り付け・一括埋め）の入口で見る。
  const computed = $derived(readComputedColumns(doc.directives, doc.columns.map((c) => c.name)));
  const locked = $derived(lockedColumns(computed));
  const isLocked = (col: number): boolean => locked.has(col);

  // 表の上の補足行（#@ note …）。型付きヘッダの上に全幅で敷く（表の上に補足を置く）。
  // フォーマット不変・#@ ディレクティブから読む。追加/編集/削除は
  // 下の note 編集セクション（applyNoteEdit / removeNoteAt / writeNotes の純ロジック）。
  const notes = $derived(readNotes(doc.directives));

  // ── 補足行のインライン編集。編集対象 index を持つ（null＝非編集）。
  //    index === notes.length は「新規追加中の下書き行」を意味する。編集ロジックは
  //    gridHeaderDirectives の純ロジック、下書き state とフォーカスだけが薄いグルー。 ──
  let editingNote = $state<number | null>(null);
  let noteDraft = $state('');

  // ── 補足行の畳み。本数が多いシートは、開いた時点で画面の上半分が補足で埋まる。実施中の
  //    人はもう読み終わっているので既定は畳む。畳む／開くは利用者の選択なのでシートごとに
  //    覚える。判断は noteFold の純ロジック、保存先の読み書きだけが薄いグルー。 ──
  function readFoldMemory(): string | null {
    if (sheetKey === null) return null;
    try {
      return localStorage.getItem(noteFoldKey(sheetKey));
    } catch {
      // 覚えられない環境。覚えていない扱いにして本数で決める。
      return null;
    }
  }
  let noteFolded = $state(untrack(() => resolveNoteFold(notes.length, readFoldMemory())));
  // 畳む相手が居ないうちは畳む口も出さない（1 本を隠しても得るものが無い）。
  const foldable = $derived(notes.length >= NOTE_FOLD_MIN);
  const notesShown = $derived(!foldable || !noteFolded);
  function toggleNoteFold(): void {
    noteFolded = !noteFolded;
    if (sheetKey === null) return;
    try {
      localStorage.setItem(noteFoldKey(sheetKey), noteFoldValue(noteFolded));
    } catch {
      // 覚えられなくても、いま開いている間はそのまま使える。
    }
  }

  // 畳む口の 1 行と、出している補足、新規下書き。sticky 段の押し下げに反映する。
  const noteRowCount = $derived(
    (foldable ? 1 : 0) +
      (notesShown ? notes.length : 0) +
      (editingNote === notes.length ? 1 : 0),
  );
  /** 上から数えて i 段目の補足行の top（px）。 */
  function noteTop(index: number): number {
    return COORD_ROW_H + index * NOTE_ROW_H;
  }

  function persistNotes(next: string[]): void {
    if (!onChange) return;
    onChange({ ...doc, directives: writeNotes(doc.directives, next) });
  }
  function startNoteEdit(index: number): void {
    if (!editable) return;
    editingNote = index;
    noteDraft = notes[index] ?? '';
  }
  function startNewNote(): void {
    if (!editable) return;
    // 畳んだまま足すと、書いた直後に自分の書いたものが見えない。
    noteFolded = false;
    editingNote = notes.length;
    noteDraft = '';
  }
  function commitNoteEdit(): void {
    if (editingNote === null) return;
    // directives から読み直した最新 notes へ 1 件編集を適用（空なら追加/削除で解決）。
    persistNotes(applyNoteEdit(readNotes(doc.directives), editingNote, noteDraft));
    editingNote = null;
    noteDraft = '';
  }
  function cancelNoteEdit(): void {
    editingNote = null;
    noteDraft = '';
  }
  function deleteNote(index: number): void {
    if (!editable) return;
    persistNotes(removeNoteAt(readNotes(doc.directives), index));
    if (editingNote === index) cancelNoteEdit();
  }
  // note 編集 input のキー操作＝Enter で確定・Esc で取消（グリッド nav へ伝播させない）。
  function onNoteKeydown(event: KeyboardEvent): void {
    event.stopPropagation();
    if (event.key === 'Enter') {
      event.preventDefault();
      commitNoteEdit();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      cancelNoteEdit();
    }
  }
  // 下書き input のマウント時に自動フォーカス（Svelte action・薄いグルー）。
  function noteAutofocus(node: HTMLInputElement) {
    node.focus();
    node.select();
  }

  // 肉厚グループヘッダ（#@ group …）。型付きヘッダ（項目/手順/結果）の上に大分類を敷く。
  // 隙間は空ラベルで全列を覆う。グループが無ければ行自体を出さない。
  const groupHeaderCells = $derived(groupCells(readGroups(doc.directives), doc.columns.length));
  const hasGroupHeader = $derived(groupHeaderCells.length > 0);

  // ── グループヘッダのインライン改名・削除。編集対象の列 span を持つ
  //    （null＝非編集）。改名 / 削除は setGroup の
  //    純ロジックで表現し、書き戻しは writeGroups 経由＝共有パッケージ非改変・#@ round-trip。 ──
  let editingGroup = $state<{ start: number; end: number } | null>(null);
  let groupDraft = $state('');
  function persistGroups(next: ReturnType<typeof setGroup>): void {
    if (onChange) onChange({ ...doc, directives: writeGroups(doc.directives, next) });
  }
  function startGroupRename(cell: { start: number; span: number; label: string }): void {
    if (!editable) return;
    editingGroup = { start: cell.start, end: cell.start + cell.span - 1 };
    groupDraft = cell.label;
  }
  function commitGroupEdit(): void {
    if (!editingGroup) return;
    persistGroups(
      setGroup(readGroups(doc.directives), editingGroup.start, editingGroup.end, groupDraft),
    );
    editingGroup = null;
    groupDraft = '';
  }
  function cancelGroupEdit(): void {
    editingGroup = null;
    groupDraft = '';
  }
  function deleteGroup(cell: { start: number; span: number }): void {
    if (!editable) return;
    persistGroups(
      setGroup(readGroups(doc.directives), cell.start, cell.start + cell.span - 1, ''),
    );
    if (editingGroup) cancelGroupEdit();
  }
  function onGroupKeydown(event: KeyboardEvent): void {
    event.stopPropagation();
    if (event.key === 'Enter') {
      event.preventDefault();
      commitGroupEdit();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      cancelGroupEdit();
    }
  }
  // 選択中の列範囲に新規グループを張る。既定ラベルで即 setGroup 永続化し、
  // そのまま改名モードへ入れる（既定ラベルは選択済みなのでタイプで置換できる）。単一セル
  // 選択なら 1 列グループ。重なる既存は setGroup が置き換える。取消は × 削除で。
  // 既定ラベルは作った時点の表示言語で入る。中身はファイルへ書かれる値なので、
  // 後から言語を切り替えても書き換わらない（利用者が付けた名前と同じ扱い）。
  const DEFAULT_GROUP_LABEL = t('grid.defaultGroupLabel');
  function createGroupFromSelection(): void {
    if (!editable) return;
    const b = rangeBounds(selection);
    persistGroups(setGroup(readGroups(doc.directives), b.c0, b.c1, DEFAULT_GROUP_LABEL));
    editingGroup = { start: b.c0, end: b.c1 };
    groupDraft = DEFAULT_GROUP_LABEL;
  }

  // sticky 段組みの固定高（px）。座標バー→補足行→（肉厚グループ）→型付きヘッダを上から積む。
  // 補足行数とグループ有無で押し下げ量が変わるので、CSS 変数で各行の top を供給し重なりを防ぐ。
  const COORD_ROW_H = 20;
  const NOTE_ROW_H = 24;
  const GROUP_ROW_H = 30;
  const notesBottom = $derived(COORD_ROW_H + noteRowCount * NOTE_ROW_H);
  const headTop = $derived(notesBottom + (hasGroupHeader ? GROUP_ROW_H : 0));

  // ── レイアウト（列幅 px / 行高 px / 列表示モード / 列寄せ）。列幅・行高・改行時の表示・
  //    寄せを変えられるようにし、それらの状態を tsv 側に記憶するため、これらは
  //    `#@ colwidth|rowheight|colmode|align` ディレクティブとして doc に永続化する。読み書きは
  //    gridLayoutDirectives の純ロジック、リサイズ実測と永続タイミングだけが薄いグルー。
  //    編集のたび doc は再パースされ列/directives 参照が変わるが、レイアウトは directives
  //    から読み直すので、調整幅・行高・表示モードがセル入力で既定へ戻らない。 ──
  const ROWNUM_WIDTH = 44; // 行番号列の固定幅（px・.rownum の 2.75rem 相当）

  // 列型から決まる既定レイアウト（doc.columns の変化に追従して算出）。
  function layoutDefaults(): LayoutDefaults {
    return {
      colWidths: defaultColWidths(doc.columns),
      colModes: defaultColModes(doc.columns),
      colAligns: defaultColAligns(doc.columns),
      rowHeight: DEFAULT_ROW_HEIGHT,
    };
  }

  // 初期レイアウトは directives から復元（untrack で「初期値キャプチャ」を明示）。
  const initLayout = untrack(() => readLayout(doc.directives, doc.rowIds, layoutDefaults()));
  let colWidths = $state<number[]>(initLayout.colWidths);
  let rowHeights = $state<number[]>(initLayout.rowHeights);
  let colModes = $state<ColOverflowMode[]>(initLayout.colModes);
  let colAligns = $state<ColAlign[]>(initLayout.colAligns);

  // ── 空パッド行（「行を追加しても増えない」不具合の対処）。
  //    カスタム TSV は全セルが空の行をテキスト化できない（round-trip で消える）ため、
  //    「行追加」直後の空行はファイルに焼けない。スプレッドシート同様、値が入るまでは
  //    ローカルの pad 行として画面に出し、値が入った時点で実データ行へ実体化する。
  //    表示行数・実体化・空行判定は gridBlankRows の純ロジックへ委譲。 ──
  let padRows = $state(0);
  const displayRows = $derived(displayRowCount(doc.rows.length, padRows));

  // ── 行の間引き。見えている範囲だけを DOM へ出す。
  //    表は 1 セル確定するたびに組み直されるので、全行を出していると行数に比例して
  //    確定が重くなる（2,000 行で 1 回 0.5 秒超）。窓の計算は gridWindow の純ロジック。 ──
  let scrollTop = $state(restored?.scrollTop ?? 0);
  let viewportHeight = $state(0);
  // 表示領域を測れるのは 1 フレーム後。それまでに描く高さの当て（画面に出るぶんは
  // 足りる大きさ）。測れたら実測へ置き換わる。
  const VIEWPORT_FALLBACK = 720;
  // 折り返す列を持つ行は宣言した高さより実際は高く出る（tr の height は最小高）。描いた
  // 行を測って控え、窓と詰め物の計算へ返す。これをしないと窓がずれるたび表全体の高さが
  // 変わり、スクロールががたつき表が震える。控えの出し入れは gridRowMeasure の純ロジック。
  let measuredHeights = $state<number[]>([]);
  const winHeights = $derived(
    effectiveRowHeights(rowHeights, measuredHeights, displayRows, DEFAULT_ROW_HEIGHT),
  );
  // 表そのものの高さ（見出しを含む）。最後の行の下に空きが要るかの判断に使う。
  let tableHeight = $state(0);
  // 最後の行でも候補リストが下へ開けるよう、表の下に空きを付ける（短い表には付けない）。
  const tailPad = $derived(
    tailSpace({
      contentHeight: tableHeight,
      viewportHeight: viewportHeight || VIEWPORT_FALLBACK,
      gap: PICKER_BOTTOM_GAP,
    }),
  );
  const win = $derived(
    perf.measure('layout', () =>
      rowWindow({
        heights: winHeights,
        total: displayRows,
        defaultHeight: DEFAULT_ROW_HEIGHT,
        scrollTop,
        viewportHeight: viewportHeight || VIEWPORT_FALLBACK,
      }),
    ),
  );
  const visibleRows = $derived(
    Array.from({ length: win.end - win.start }, (_unused, i) => win.start + i),
  );

  // 表を組み直し終えた目印。effect は DOM を書き換えたあとに走るので、ここまでが
  // 「表を描く」ぶんになる。画面反映の合計との差が、表の外に消えている時間。
  $effect(() => {
    // 本文と窓のどちらが変わっても表は組み直される。両方を読んで目印を打ち直す。
    doc.rows;
    visibleRows;
    perf.markGrid();
  });

  // 描いた行を測って控える。控えが動かなければ同じ並びが返るので、ここで描き直しは
  // 起きない（＝測る→描く→測る の堂々巡りにならない）。
  $effect(() => {
    // 窓・行高・列幅・列モード・本文のどれが変わっても行の高さは変わりうる。
    visibleRows;
    rowHeights;
    colWidths;
    colModes;
    doc.rows;
    if (!gridEl) return;
    const samples: MeasuredSample[] = [];
    for (const tr of gridEl.querySelectorAll<HTMLTableRowElement>('tbody tr[data-row]')) {
      samples.push({ row: Number(tr.dataset.row), height: tr.getBoundingClientRect().height });
    }
    untrack(() => {
      measuredHeights = mergeMeasuredHeights(measuredHeights, samples);
    });
  });

  // 行が増減すると控えの行番号がずれ、列幅・列モードが変わると折り返し位置ごと変わる。
  // どちらも控えを捨てて測り直す（測り直しは次に描いたときに走る）。
  let lastMeasureKey = untrack(
    () => `${doc.rows.length}|${colWidths.join(',')}|${colModes.join(',')}`,
  );
  $effect(() => {
    const key = `${doc.rows.length}|${colWidths.join(',')}|${colModes.join(',')}`;
    if (key === lastMeasureKey) return;
    lastMeasureKey = key;
    untrack(() => {
      measuredHeights = [];
    });
  });

  function onGridScroll(): void {
    if (gridEl) scrollTop = gridEl.scrollTop;
  }

  // 表が組み上がってから 1 度だけスクロール量を戻す。器ができる前には書けない。
  let scrollRestored = false;
  $effect(() => {
    if (scrollRestored || restored === null || !gridEl) return;
    scrollRestored = true;
    gridEl.scrollTop = restored.scrollTop;
  });

  // 見ていた位置を親へ返す。ここは読むだけで、返した値が戻ってくることはない
  // （`view` は組み立て時にしか読まないため、往復して人の操作を巻き戻すことがない）。
  $effect(() => {
    const { anchor, focus } = selection;
    const top = scrollTop;
    onViewChange?.({
      anchorRow: anchor.row,
      anchorCol: anchor.col,
      focusRow: focus.row,
      focusCol: focus.col,
      scrollTop: top,
    });
  });

  /**
   * 窓の外にある行を表示領域へ入れる（間引き中は DOM に無いので焦点を当てられない）。
   * `bottomGap` を渡すと、その行の下へその高さぶんの余白ができるところまで送る。
   */
  function revealRow(row: number, bottomGap = 0): void {
    if (!gridEl) return;
    gridEl.scrollTop = scrollToRow({
      heights: winHeights,
      defaultHeight: DEFAULT_ROW_HEIGHT,
      row,
      scrollTop: gridEl.scrollTop,
      viewportHeight: gridEl.clientHeight,
      bottomGap,
    });
    scrollTop = gridEl.scrollTop;
  }

  // doc（別ファイル or 再パース）に追従してレイアウトを directives から読み直す。列参照は
  // 毎編集で変わるので ref 比較では「別ファイル」を判定できない。構造シグネチャ（列名:型:
  // 必須）で本当に列構成が変わったときだけ pad 行をリセットする（同一ファイルの再パースは維持）。
  function columnSignature(): string {
    return doc.columns.map((c) => `${c.name}:${c.type}:${c.required ? 1 : 0}`).join('\t');
  }
  let lastSignature = untrack(() => columnSignature());
  $effect(() => {
    // readLayout / columnSignature が doc.directives・doc.columns・doc.rowIds を読むので、
    // それらの変化でこの effect が再走する（明示的な依存宣言は不要）。
    const layout = perf.measure('layout', () =>
      readLayout(doc.directives, doc.rowIds, layoutDefaults()),
    );
    colWidths = layout.colWidths;
    rowHeights = layout.rowHeights;
    colModes = layout.colModes;
    colAligns = layout.colAligns;
    const sig = columnSignature();
    if (sig !== lastSignature) {
      lastSignature = sig;
      padRows = 0; // 別ファイルを開いたら空パッド行はリセット
    }
  });

  // レイアウト変更（幅/行高/モード）を #@ ディレクティブへ焼いて親へ通知＝tsv に永続化。
  // pad 行の高さはファイルに焼けない（実データ行でない）ため data 行ぶんに切り詰める。
  function persistLayout(): void {
    if (!onChange) return;
    const layout: GridLayout = {
      colWidths,
      colModes,
      colAligns,
      rowHeights: rowHeights.slice(0, doc.rows.length),
    };
    const directives = layoutDirectivesToPersist(doc.directives, layout, layoutDefaults(), doc.rowIds);
    if (directives === null) return;
    onChange({ ...doc, directives });
  }
  // テーブル全幅＝行番号列 + 各列幅の合計（fixed レイアウトで横スクロール可能に）。
  const tableWidth = $derived(ROWNUM_WIDTH + colWidths.reduce((sum, w) => sum + w, 0));

  // ヘッダ境界ドラッグでの列幅リサイズ（pointer capture でカーソルが外れても追従）。
  let resizing: { col: number; startX: number; startW: number } | null = null;
  function onResizeStart(col: number, event: PointerEvent): void {
    event.preventDefault();
    event.stopPropagation();
    resizing = { col, startX: event.clientX, startW: colWidths[col] ?? MIN_COL_WIDTH };
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  }
  function onResizeMove(event: PointerEvent): void {
    if (!resizing) return;
    const dx = event.clientX - resizing.startX;
    colWidths = setColWidth(colWidths, resizing.col, resizeColWidth(resizing.startW, dx));
  }
  function onResizeEnd(event: PointerEvent): void {
    if (!resizing) return;
    try {
      (event.currentTarget as HTMLElement).releasePointerCapture(event.pointerId);
    } catch {
      // pointer capture 非対応環境でも無視（リサイズは終了扱い）
    }
    resizing = null;
    persistLayout(); // 調整幅を tsv へ焼く
  }

  // 列境界のダブルクリック＝内容に合わせた自動幅（スプレ同様）。ヘッダ名と各セルの
  // テキストをオフスクリーン span で実測し、fitColWidth（純ロジック）で幅を決める。
  // 実測は DOM 依存の薄いグルー（manual-verify）。改行セルは行ごとに測り最長を採る。
  function autoFitColumn(col: number): void {
    if (!gridEl) return;
    const sampleCell =
      gridEl.querySelector<HTMLElement>('tbody .cell-view') ??
      gridEl.querySelector<HTMLElement>('thead .colname');
    const sampleHeader = gridEl.querySelector<HTMLElement>('thead .colname') ?? sampleCell;
    const span = document.createElement('span');
    span.style.cssText =
      'position:absolute;visibility:hidden;white-space:pre;top:-9999px;left:-9999px';
    gridEl.appendChild(span);
    const widthOf = (text: string, sample: HTMLElement | null): number => {
      if (sample) {
        const cs = getComputedStyle(sample);
        span.style.fontSize = cs.fontSize;
        span.style.fontFamily = cs.fontFamily;
        span.style.fontWeight = cs.fontWeight;
        span.style.letterSpacing = cs.letterSpacing;
      }
      let max = 0;
      for (const line of text.split(/\r?\n/)) {
        span.textContent = line;
        max = Math.max(max, span.getBoundingClientRect().width);
      }
      return max;
    };
    const measured: number[] = [widthOf(doc.columns[col]?.name ?? '', sampleHeader)];
    for (let r = 0; r < doc.rows.length; r++) {
      const value = cellValue(r, col);
      if (value !== '') measured.push(widthOf(value, sampleCell));
    }
    span.remove();
    colWidths = setColWidth(colWidths, col, fitColWidth(measured));
    persistLayout(); // 自動幅も tsv へ焼く
  }

  // つまみをキーで動かす（マウスを使えない人の道）。1 段ごとに tsv へ焼く。
  function onResizeKey(col: number, event: KeyboardEvent): void {
    const plan = planResizeKey(event.key, 'column', event.shiftKey);
    if (plan === null) return;
    event.preventDefault();
    event.stopPropagation();
    if (plan.kind === 'fit') {
      autoFitColumn(col);
      return;
    }
    colWidths = setColWidth(colWidths, col, resizeColWidth(colWidths[col] ?? MIN_COL_WIDTH, plan.delta));
    persistLayout();
  }

  // ── 行高（px）。列幅と対称。行境界のドラッグで可変。tr の height は
  //    最小高として効くので、折り返し内容がそれより高ければ内容が伸びる。状態は上のレイアウト
  //    セクションで rowHeights として宣言済み（directives から復元・変更で永続化）。 ──
  let rowResizing: { row: number; startY: number; startH: number } | null = null;
  function onRowResizeStart(row: number, event: PointerEvent): void {
    event.preventDefault();
    event.stopPropagation();
    rowResizing = { row, startY: event.clientY, startH: rowHeights[row] ?? DEFAULT_ROW_HEIGHT };
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  }
  function onRowResizeMove(event: PointerEvent): void {
    if (!rowResizing) return;
    const dy = event.clientY - rowResizing.startY;
    rowHeights = setRowHeight(rowHeights, rowResizing.row, resizeRowHeight(rowResizing.startH, dy));
  }
  function onRowResizeEnd(event: PointerEvent): void {
    if (!rowResizing) return;
    try {
      (event.currentTarget as HTMLElement).releasePointerCapture(event.pointerId);
    } catch {
      // pointer capture 非対応環境でも無視
    }
    rowResizing = null;
    persistLayout(); // 行高を tsv へ焼く
  }
  // 行境界のダブルクリック＝既定高へ戻す（内容＝折り返しに応じた自然な高さに任せる）。
  function autoFitRow(row: number): void {
    rowHeights = setRowHeight(rowHeights, row, DEFAULT_ROW_HEIGHT);
    persistLayout(); // 既定へ戻した行高も tsv へ焼く（既定なら sparse で行が消える）
  }

  function onRowResizeKey(row: number, event: KeyboardEvent): void {
    const plan = planResizeKey(event.key, 'row', event.shiftKey);
    if (plan === null) return;
    event.preventDefault();
    event.stopPropagation();
    if (plan.kind === 'fit') {
      autoFitRow(row);
      return;
    }
    rowHeights = setRowHeight(rowHeights, row, resizeRowHeight(rowHeights[row] ?? DEFAULT_ROW_HEIGHT, plan.delta));
    persistLayout();
  }

  // ── 列の表示モード（clip / wrap / overflow）と寄せ（left / center / right）。右クリック
  //    メニューで列ごとに「折り返す／突き抜ける／見切れる」と「左／中央／右寄せ」を切替。
  //    選択肢生成・状態は gridColumnMode / gridColumnAlign の純ロジック、メニュー描画・座標
  //    だけ Svelte 側の薄いグルー。状態は上のレイアウトセクションで colModes / colAligns と
  //    して宣言済み（directives から復元・変更で永続化）。 ──
  // 右クリックで開く列メニュー。対象列と画面座標を持つ（null＝非表示）。
  // 行はセルから開いたときだけ入る（見出しから開いた場合は null＝注釈の段を出さない）。
  let colMenu = $state<{ col: number; row: number | null; x: number; y: number } | null>(null);
  const colMenuItems = $derived(
    colMenu ? colModeMenuItems(colModes[colMenu.col] ?? 'clip') : [],
  );
  const colAlignItems = $derived(
    colMenu ? colAlignMenuItems(colAligns[colMenu.col] ?? 'left') : [],
  );
  function openColMenu(col: number, event: MouseEvent, row: number | null = null): void {
    event.preventDefault(); // WebView2 ネイティブメニューを抑止しカスタムメニューを出す
    colMenu = { col, row, x: event.clientX, y: event.clientY };
  }
  function chooseColMode(mode: ColOverflowMode): void {
    if (colMenu) {
      colModes = setColMode(colModes, colMenu.col, mode);
      persistLayout(); // 表示モードを tsv へ焼く
    }
    colMenu = null;
  }
  function chooseColAlign(align: ColAlign): void {
    if (colMenu) {
      colAligns = setColAlign(colAligns, colMenu.col, align);
      persistLayout(); // 寄せを tsv へ焼く
    }
    colMenu = null;
  }
  function closeColMenu(): void {
    colMenu = null;
  }

  /** 列メニューの注釈の段から書き札を開く。 */
  function chooseAnnot(target: PlacedAnnotation | null): void {
    const menu = colMenu;
    colMenu = null;
    if (menu === null || menu.row === null) return;
    openAnnotEdit(menu.row, menu.col, target);
  }

  /** 開いた瞬間に書ける状態にする（開いてから枠を押させない）。 */
  function focusOnOpen(node: HTMLTextAreaElement): void {
    node.focus();
    node.select();
  }

  // ── 行の右クリックメニュー。行操作バーは窓を狭めると後ろから「…」へ畳まれるので、
  //    よく使う 5 つを行番号セルの右クリックからも出す（バーは残す＝発見しやすさ）。 ──
  let rowMenu = $state<{ row: number; x: number; y: number } | null>(null);
  const rowMenuList = $derived(
    rowMenu ? rowMenuItems(rowMenu.row < doc.rows.length && isHiddenRow(doc, rowMenu.row)) : [],
  );
  function openRowMenu(row: number, event: MouseEvent): void {
    // 読み取り専用と、まだファイルに無い pad 行には出す中身が無い。既定メニューの抑止は
    // グリッド全体の右クリックハンドラが引き受けるので、ここは何もせず戻ってよい。
    if (!editable || row >= doc.rows.length) return;
    event.preventDefault(); // WebView2 ネイティブメニューを抑止しカスタムメニューを出す
    // 対象は右クリックした 1 行。選択をそこへ寄せ、どの行に効くかを押す前に見せる。
    selection = rowMenuSelection(row, doc.columns.length);
    rowMenu = { row, x: event.clientX, y: event.clientY };
  }
  function closeRowMenu(): void {
    rowMenu = null;
  }
  function chooseRowAction(action: RowMenuAction): void {
    rowMenu = null;
    // 対象行は選択済み（openRowMenu で寄せてある）ので、バーと同じ関数をそのまま使う。
    switch (action) {
      case 'duplicate':
        duplicateActiveRow();
        return;
      case 'copy':
        void copyActiveRow();
        return;
      case 'clear':
        clearActiveRow();
        return;
      case 'toggleHidden':
        toggleActiveRowHidden();
        return;
      case 'delete':
        deleteActiveRow();
        return;
    }
  }

  /**
   * 独自メニューを持たない場所（行番号列・座標バーの隅・補足行・余白）の右クリック。
   * WebView 既定のメニューはブラウザの操作を並べるだけなので、文字入力中を除いて抑止する。
   */
  function onGridContextMenu(event: MouseEvent): void {
    const target = event.target;
    const keep =
      target instanceof HTMLElement
        ? keepsNativeContextMenu({
            tagName: target.tagName,
            isContentEditable: target.isContentEditable,
          })
        : false;
    if (!keep) event.preventDefault();
  }

  // 型検査。セル位置ごとの最初の違反メッセージを引けるようにする。
  // このシートの中にあるリンク違反（参照先に無い値）も、型の違反と同じ場所へ出す。
  // 利用者から見れば「そのセルの値が通らない」で同じことなので、見え方を分けない。
  const validation = $derived.by(() =>
    perf.measure('validate', () => {
      const issues = validateTsv(doc, choices);
      const map = new Map<string, string>();
      for (const issue of issues) {
        const key = `${issue.row}:${issue.column}`;
        if (!map.has(key)) map.set(key, issue.message);
      }
      for (const issue of linkIssues) {
        if (issue.side !== 'source') continue;
        const key = `${issue.row}:${issue.column}`;
        if (!map.has(key)) map.set(key, issue.message);
      }
      // 指摘の往復の食い違いも同じ場所へ出す。状態を書いた本人にしか見えない表なので、
      // 別の場所に置くと気づかれない。
      for (const issue of reviewIssues) {
        const key = `${issue.row}:${issue.column}`;
        if (!map.has(key)) map.set(key, issue.message);
      }
      return { map, split: splitRows(issues) };
    }),
  );
  const issueByCell = $derived(validation.map);

  // セル内の生改行で割れた行。空セルが並ぶだけなので、セルの赤に任せると目が滑る。
  // 開いた直後に上へ出して、割れ目まで送れるようにする。
  const splitAt = $derived(validation.split);
  let splitDismissed = $state<string | null>(null);
  const splitNotice = $derived(showsSplitNotice(splitAt, sheetKey, splitDismissed));

  function goToSplit(): void {
    const row = nextSplitRow(splitAt, activeCell.row);
    if (row === null) return;
    engaged = true;
    // 割れ目は最後のセルの続きなので、行の先頭ではなくそこへ寄せる。
    const col = Math.min(doc.rows[row]?.length ?? 0, doc.columns.length - 1);
    selection = { anchor: { row, col }, focus: { row, col } };
    mode = 'nav';
    revealRow(row);
  }

  // 参照先の側にあるもの（取りこぼした行・読めなかった参照先）。相手ファイルの中なので
  // このグリッドには赤が出ない。件数を出さないと、見えていないことが「無い」に化ける。
  const targetLinkIssues = $derived(linkIssues.filter((issue) => issue.side === 'target'));

  // 下部バーの吹き出し。どのファイルの何かが分からないと開きに行けない。
  const targetLinkDetail = $derived(
    targetLinkIssues.map((issue) => `${issue.targetPath}: ${issue.message}`).join('\n'),
  );

  function cellValue(row: number, col: number): string {
    return doc.rows[row]?.[col] ?? '';
  }

  function issueOf(row: number, col: number): string | undefined {
    return issueByCell.get(`${row}:${col}`);
  }

  // 操作の結果を短く知らせる一行（下部バー）。落とした件数のように、黙っていると
  // 「入ったつもり」で先へ進まれるものだけに使う。次の通知か時間経過で消える。
  let notice = $state('');
  let noticeTimer: ReturnType<typeof setTimeout> | undefined;

  function notify(message: string): void {
    notice = message;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => (notice = ''), 6000);
  }

  // 絞り込み中・並べ替え中は計算列を触らない。表に出ている並びで採番すると、外している行を
  // 飛ばした番号や、並べ替えた順の番号がそのままファイルへ焼かれる（行は保存時にファイルの
  // 並びへ戻るので、番号だけがずれて残る）。解いた時点で下の $effect が採番し直す。
  const filtering = $derived(filteredCount > 0);
  const rearranged = $derived(filtering || sort !== null);

  // 親へ通知する唯一の出口。計算列をここで算出値へ揃える。書き込み経路ごとにガードを
  // 置くと、経路が増えたときに漏れる（行の複製・一括埋め・貼り付けは列を選ばない）。
  function emit(next: IdentifiedTsv, edit?: string): void {
    onChange?.(rearranged ? next : applyComputed(next, computed, counts), edit);
  }

  // 開いたファイルの計算列がずれていれば直す。算出値と一致していれば applyComputed が
  // 同じ参照を返すので、整ったファイルを開いただけでは変更扱いにならない。
  $effect(() => {
    if (rearranged) return;
    const healed = applyComputed(doc, computed, counts);
    if (healed !== doc) onChange?.(healed);
  });

  function commit(row: number, col: number, value: string, coalesce = true): void {
    if (isLocked(col)) return;
    // 打鍵ごとに呼ばれるので、同じセルにいる間は 1 手として親へ伝える。1 文字ずつ別の手に
    // すると、一言打ち直すだけで undo を何度も押すことになる。まとめてよいのは打鍵だけで、
    // 消去のような一撃の操作は前の打鍵に飲み込ませない。
    const edit = coalesce ? `${row}:${col}` : undefined;
    // 実データ行はそのまま setCell（挙動不変）。pad 行（実データ末尾より下）への入力は
    // gridBlankRows で実体化し、pad 数を詰め直してから通知する。
    if (row < doc.rows.length) {
      emit(setCell(doc, row, col, value), edit);
      return;
    }
    const res = editPaddedCell(doc.rows, doc.rowIds, padRows, row, col, value);
    padRows = res.padRows;
    emit({ ...doc, rows: res.rows, rowIds: res.rowIds }, edit);
  }

  // datetime-local 入力は `YYYY-MM-DDTHH:MM`（T 区切り）を期待する。正本セルは
  // 空白区切りもあり得るため、表示用に T へ寄せる（保存値は入力が返す T 形式のまま）。
  function toDatetimeInput(value: string): string {
    return value.replace(' ', 'T');
  }

  // 複数行セルの textarea を内容に合わせて縦に伸ばす（スプレッドシート同様に行高が
  // 増える・折り返す）。field-sizing 非対応の WebView でも効くよう scrollHeight で調整。
  function autogrow(node: HTMLTextAreaElement) {
    const resize = () => {
      node.style.height = 'auto';
      node.style.height = `${node.scrollHeight}px`;
    };
    resize();
    node.addEventListener('input', resize);
    return {
      destroy() {
        node.removeEventListener('input', resize);
      },
    };
  }

  // ── nav ⇄ edit 二モードのキーボード操作（決定は gridMode の純ロジックに委譲） ──
  let gridEl: HTMLDivElement | undefined;
  // nav / 範囲選択は pad 行も含めた表示行数を上限にする（矢印で空行へ入れる）。
  const dims = $derived({ rows: displayRows, cols: doc.columns.length });

  // 選択範囲（anchor＝起点固定・focus＝伸長先＝アクティブセル）と現在モード。
  // 単一セル選択は anchor === focus。Shift+矢印 / Shift+クリックで矩形に広げる。
  let selection = $state<CellRange>(
    restored === null
      ? { anchor: { row: 0, col: 0 }, focus: { row: 0, col: 0 } }
      : {
          anchor: { row: restored.anchorRow, col: restored.anchorCol },
          focus: { row: restored.focusRow, col: restored.focusCol },
        },
  );
  // アクティブセル＝範囲の focus 角（input 化・フォーカス・行操作の対象はここ）。
  const activeCell = $derived(selection.focus);
  $effect(() => {
    const { row, col } = activeCell;
    untrack(() => onActiveCell?.({ row, col }));
  });
  let mode = $state<GridMode>('nav');
  // ユーザーが一度でもグリッドに触れたか。マウント時にフォーカスを勝手に奪わないためのガード。
  let engaged = $state(false);
  // nav で印字キーを打って edit へ入るときに、生成直後の入力へ流し込む「置換用の1文字」。
  // 意図的に $state にしない＝フォーカス effect の依存に載せず、種を消す代入で effect を
  // 再実行させないため（プレーンな変数。イベント→effect の 1 回の受け渡しにだけ使う）。
  let pendingSeed: string | null = null;
  // 候補リストを開く要求。編集へ入るときに立て、開いたら降ろす 1 回きりの受け渡し。
  // pendingSeed と同じ理由で $state にしない（降ろす代入で effect を再実行させない）。
  let pendingPicker = false;

  const isActive = (row: number, col: number): boolean =>
    activeCell.row === row && activeCell.col === col;
  // 範囲内かつ focus セルでない＝範囲ハイライト（focus は選択リングで示す）。
  const inSelection = (row: number, col: number): boolean =>
    isInRange(selection, row, col) && !isActive(row, col);
  // 矢印キー → 範囲拡張の移動量。
  const ARROW_DELTA: Record<string, { dr: number; dc: number }> = {
    ArrowUp: { dr: -1, dc: 0 },
    ArrowDown: { dr: 1, dc: 0 },
    ArrowLeft: { dr: 0, dc: -1 },
    ArrowRight: { dr: 0, dc: 1 },
  };

  const editable = $derived(onChange !== undefined);

  // 候補リストを開く。showPicker は WebView によって未実装のことがあり、ユーザー操作から
  // 離れた呼び出しでも例外になる。開けなくてもフォーカスは当たっていて ↑↓ で選べるので、
  // 失敗はそのまま許す（検証作業を止めない）。
  function tryShowPicker(el: HTMLElement): void {
    const showPicker = (el as Partial<{ showPicker: () => void }>).showPicker;
    if (typeof showPicker !== 'function') return;
    try {
      showPicker.call(el);
    } catch {
      // 非対応 / 呼び出し条件外。フォーカス済みなのでキー操作で選べる。
    }
  }

  // いま焦点がどこにあるか。グリッドの外＝利用者が別の場所（エディター等）を触っている。
  function focusWhere(): FocusWhere {
    const el = document.activeElement;
    if (el === null || el === document.body) return 'none';
    return gridEl?.contains(el) ? 'grid' : 'outside';
  }

  // 編集ウィジェットへ同期で焦点を移す。移せたら true。
  // 打鍵を止めずに入力へ渡すときは、キーの既定動作が走る前に焦点が移っている必要がある。
  function focusEditInput(row: number, col: number): boolean {
    const input = gridEl
      ?.querySelector(`[data-cell="${row}-${col}"]`)
      ?.querySelector<HTMLElement>('input, select, textarea');
    if (!input) return false;
    if (document.activeElement !== input) input.focus();
    return document.activeElement === input;
  }

  // キャレットの位置へ改行を差し込む（複数行の列のみ。表計算ソフトの Alt+Enter に相当）。
  // 値の確定と高さの追従は入力イベントの受け手（oninput / autogrow）に任せる。
  function insertBreak(target: EventTarget | null): void {
    if (!(target instanceof HTMLTextAreaElement)) return;
    const start = target.selectionStart ?? target.value.length;
    const end = target.selectionEnd ?? start;
    target.setRangeText('\n', start, end, 'end');
    target.dispatchEvent(new Event('input', { bubbles: true }));
  }

  // テキスト系のみ全選択できる（date/number/select に select() すると例外の環境がある）。
  function trySelectAll(el: HTMLElement): void {
    try {
      if (el instanceof HTMLTextAreaElement) el.select();
      else if (el instanceof HTMLInputElement && (el.type === 'text' || el.type === 'url')) el.select();
    } catch {
      // 一部の input 型は select() 非対応。フォーカスだけで十分。
    }
  }

  // アクティブセルへフォーカスを寄せる。
  // - nav: セルは静的表示（実ウィジェットは出さない）。キーボード操作のため静的セル自体へ
  //   フォーカスする（選択リングは td.active のクラスで描くのでフォーカス非依存）。
  // - edit: 実ウィジェットへフォーカス。印字キーで入ったとき（種あり）はその文字で値を置換、
  //   ダブルクリック / Enter / F2 で入ったとき（種なし）は既存値を全選択する。
  //
  // この効果は activeCell / mode 以外の理由でも走り直す。本文はセルを 1 つ確定するたびに
  // 組み直され、行の高さも列の型もそこから導き直すためで、スクロールや別シートの
  // 選択肢読み込みでも同じことが起きる。何をしてよいかは planCellFocus に決めさせる
  // （やり直すと打鍵ごとに全選択され、エディター側の焦点も奪ってしまう）。
  let preparedSpot: string | null = null;
  // 「寄せる」を選択の変化だけに絞るための持ち越し。窓は scrollTop から導かれるので、
  // 人がホイールを回すだけでもこの効果は走り直す。判断は planRowReveal に決めさせる
  // （毎回寄せると scrollTop が書き戻され、人の操作と引き合って表示が揺れる）。
  let revealState: RevealState = { revealed: null, releasedSpot: null };
  $effect(() => {
    const { row, col } = activeCell;
    const editing = mode === 'edit';
    if (!engaged || !gridEl) return;
    const spot = focusSpotKey({ row, col, editing });
    const inWindow = row >= win.start && row < win.end;
    const revealPlan = planRowReveal({ spot, inWindow, ...revealState });
    revealState = { revealed: revealPlan.revealed, releasedSpot: revealPlan.releasedSpot };
    // 間引きの外へ出たら、まず表示領域へ入れる。窓が動くとこの効果がもう一度走り、
    // そこで焦点を当てる（窓の中にある行は焦点を当てれば自動で寄る）。
    if (revealPlan.reveal) {
      revealRow(row);
      return;
    }
    if (!inWindow) return; // 人がスクロールして外した。焦点は手放したままにする。
    const td = gridEl.querySelector<HTMLElement>(`[data-cell="${row}-${col}"]`);
    if (!td) return;
    const plan = planCellFocus(
      { row, col, editing },
      preparedSpot,
      focusWhere(),
      revealPlan.releasedSpot === spot,
    );
    preparedSpot = plan.spot;
    if (!editing) {
      // 編集から出たら要求は失効させる（次に編集へ入るときに立て直す）。
      pendingPicker = false;
      const cell = td.querySelector<HTMLElement>('.cell-active');
      if (plan.takeFocus && cell && document.activeElement !== cell) cell.focus();
      return;
    }
    const input = td.querySelector<HTMLElement>('input, select, textarea');
    if (!input) return;
    if (plan.takeFocus && document.activeElement !== input) input.focus();
    if (!plan.prepare) return;
    // 種の受け渡しは 1 回きり。untrack で読み、消す代入で effect を再実行させない。
    const seed = untrack(() => pendingSeed);
    if (
      seed !== null &&
      (input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement)
    ) {
      input.value = seed; // number 等は代入時にサニタイズされる
      const seeded = input.value;
      commit(row, col, seeded);
      try {
        input.setSelectionRange(seeded.length, seeded.length);
      } catch {
        // date/number 等は setSelectionRange 非対応。キャレット位置は諦めてよい。
      }
      pendingSeed = null;
    } else if (takePickerRequest(widgets[col]?.kind, untrack(() => pendingPicker))) {
      // enum は編集へ入った時点で候補リストまで開く。クリック / Enter / Space / Alt+↓ の
      // どの入口でも、そこで一度手が止まらないようにする。
      // 値を確定すると本文が変わりこの effect が走り直すので、開くのは 1 回きりにする。
      pendingPicker = false;
      // 開く向きは WebView 任せなので、下へ開いても画面から出ないよう先に余白を作る。
      revealRow(row, PICKER_BOTTOM_GAP);
      tryShowPicker(input);
    } else {
      trySelectAll(input);
    }
  });

  // ── 表の中を探す（共通の検索バーから呼ばれる）──
  // エディターやプレビューと違い、当たりの単位はセル。同じセルに何度出てきても行き先は
  // 1 箇所なので、件数もセル数で数える。
  let searchRegex = $state<RegExp | null>(null);
  let searchAt = $state(-1); // 0 始まり。当たり無しは -1。
  const searchHits = $derived(findGridMatches(doc, searchRegex));
  // 描画側の判定を O(1) にする鍵の集合（1 セルずつ配列を走査すると行数ぶん効いてくる）。
  const searchHitKeys = $derived(new Set(searchHits.map((m) => `${m.row}:${m.col}`)));
  const isHit = (row: number, col: number): boolean =>
    searchRegex !== null && searchHitKeys.has(`${row}:${col}`);

  // 当たりへ選択を移す。焦点は検索窓に置いたままにする（打っている途中で取り返すと
  // 次の 1 文字がセルへ入る）。移す先の鍵を先に控えておけば planCellFocus は
  // 「動いていない」と見なし、寄せるところまでで止まる。
  function moveToMatch(index: number): void {
    const hit: CellMatch | undefined = searchHits[index];
    if (!hit) return;
    const spot = { row: hit.row, col: hit.col };
    selection = { anchor: spot, focus: spot };
    mode = 'nav';
    engaged = true;
    preparedSpot = focusSpotKey({ ...spot, editing: false });
  }

  function runSearch(query: string, options: SearchOptions): void {
    searchRegex = buildSearchRegex(query, options);
    const hits = findGridMatches(doc, searchRegex);
    searchAt = matchIndexFrom(hits, { row: activeCell.row, col: activeCell.col });
    if (searchAt >= 0) moveToMatch(searchAt);
    search.report(hits.length, searchAt);
  }

  const searchBinding: SearchBinding = {
    run: runSearch,
    step(direction) {
      const next = stepMatchIndex(searchAt, searchHits.length, direction);
      searchAt = next;
      if (next >= 0) moveToMatch(next);
      search.report(searchHits.length, next);
    },
    clear() {
      searchRegex = null;
      searchAt = -1;
    },
  };

  $effect(() => {
    search.register('grid', searchBinding);
    return () => search.unregister('grid');
  });

  // マウスでの範囲選択。押したセルをアンカーに、ボタンを押したまま通ったセルまで広げる。
  // 押下 → 通過 → 離す の 3 点だけを見て、範囲の計算は gridDrag / gridRange に任せる。
  let dragging = false;

  function onCellPointerDown(row: number, col: number, event: PointerEvent): void {
    const intent = {
      button: event.button,
      shift: event.shiftKey,
      editing: isActive(row, col) && mode === 'edit',
    };
    // 右クリック（列メニュー）と編集中のウィジェット操作は、選択に奪わせない。
    if (!canStartDrag(intent)) return;
    // ドラッグ中にセルの文字が範囲選択されると、掴んだものが分からなくなる。
    // 既定の選択開始を止める（セルへのフォーカスは選択反映後の effect が行う）。
    event.preventDefault();
    dragging = true;
    engaged = true;
    selection = beginDrag(selection, { row, col }, intent, dims);
    mode = 'nav';
  }

  function onCellPointerEnter(row: number, col: number): void {
    if (!dragging) return;
    selection = extendRangeTo(selection, { row, col }, dims);
  }

  // enum セルはシングルクリックで編集（＝候補リスト表示）へ入る。押下ではなく離した時点で
  // 見るのは、ドラッグでの範囲選択を先に成立させてから判断するため。click ではなく pointerup
  // を使うのは、上の onCellPointerDown が preventDefault しており click が発火しないため。
  function onCellPointerUp(row: number, col: number, event: PointerEvent): void {
    const intent = {
      button: event.button,
      shift: event.shiftKey,
      ctrl: event.ctrlKey || event.metaKey,
      collapsed: isSingleCell(selection),
      active: isActive(row, col),
      editable: editable && !isLocked(col),
      mode,
    };
    if (opensOnSingleClick(widgets[col]?.kind, intent)) enterEdit();
  }

  // 離すのはグリッドの外かもしれないので window で受ける（掴んだままになるのを防ぐ）。
  function endDrag(): void {
    dragging = false;
  }

  // 行番号クリック＝その行全体（先頭列〜末尾列）を範囲選択。
  function selectWholeRow(row: number): void {
    engaged = true;
    selection = rowRange(row, doc.columns.length);
    mode = 'nav';
  }

  // セルのリンクを押したとき。表の中で完結する移動はここで、外へ出るものは親へ渡す。
  /**
   * 自由文のセルに書かれた URL。`url` 型の列（followableLink）と違い、押せるのは URL の
   * 部分だけで、残りはただの字のまま。1 本も無ければ null を返す（大半のセルはこちら）ので、
   * 呼ぶ側はそのまま字として描ける。
   *
   * 走るのは描画のときだけ。セルを確定するたびに全行を解析すると編集が重くなるが、
   * 見えている行だけを描く作りなので、描画時なら窓の中の行数で収まる。
   */
  function inlineUrls(text: string): UrlSpan[] | null {
    // 受け取る相手がいないなら押せる形にしない（押しても何も起きないリンクを作らない）。
    if (onFollowLink === undefined) return null;
    const spans = splitUrlSpans(text);
    return spans.some((span) => span.url !== null) ? spans : null;
  }

  function followLink(link: CellLink): void {
    if (link.kind === 'row' && link.path === null) {
      jumpToRow(link.column, link.value);
      return;
    }
    onFollowLink?.(link);
  }

  // 同じシートの中で、列の値が一致する行へ移動する。
  // 見つからないときに黙って動かないと、リンクが壊れているのか値がまだ無いのか分からない。
  function jumpToRow(column: string, value: string): void {
    const found = findJumpRows(doc, column, value);
    if (found.column < 0) {
      notify(t('grid.jumpNoColumn', { column }));
      return;
    }
    const row = found.rows[0];
    if (row === undefined) {
      notify(t('grid.jumpNoRow', { column, value }));
      return;
    }
    engaged = true;
    selection = { anchor: { row, col: found.column }, focus: { row, col: found.column } };
    mode = 'nav';
    // 一致が複数あるときも動く（動かないほうが困る）。件数だけ知らせる。
    if (found.rows.length > 1) notify(t('grid.jumpMultiple', { count: found.rows.length }));
  }

  // 外から指定された移動先へ寄せる（別ファイルのリンクを開いた直後）。
  // doc は先に差し替わっているので、ここで引けば新しいファイルの中を探すことになる。
  let lastJumpSeq = -1;
  $effect(() => {
    if (jump === null || jump.seq === lastJumpSeq) return;
    lastJumpSeq = jump.seq;
    jumpToRow(jump.column, jump.value);
  });

  // 直前にコピーした範囲。表計算と同じく点線で囲んで「どこを控えたか」を残す。
  // 控えが見えないと、貼り付ける前にコピーできたのかを確かめる手立てが無い。
  let copied = $state<CellRange | null>(null);
  const copiedEdges = (row: number, col: number) => marqueeEdges(copied, row, col);

  // 本文が変わったら控えの枠は消す（表計算と同じ）。控えた中身と表の中身がずれた枠を
  // 残すと、貼り付け先を確かめる手がかりにならない。
  $effect(() => {
    void doc;
    copied = null;
  });

  // 選択ブロックを TSV（タブ区切り × 改行）でクリップボードへ。失敗は握り潰す。
  async function copySelection(): Promise<void> {
    try {
      await navigator.clipboard.writeText(rangeToTsv(doc, selection));
      copied = { anchor: selection.anchor, focus: selection.focus };
    } catch {
      // クリップボード API 不許可の環境では無視（検証作業を止めない）
    }
  }

  // 候補を選んだら選択状態へ戻す。編集中のままだと矢印キーが候補送りになり、
  // 下のセルへ移動したつもりで値が書き換わる。選び直したければもう一度クリックすればよい。
  function pickOption(row: number, col: number, value: string): void {
    commit(row, col, value);
    mode = 'nav';
  }

  function enterEdit(): void {
    // 計算列は編集へ入れない。ダブルクリック / Enter / F2 / 印字キー / Alt+↓ /
    // シングルクリックの入口はすべてここを通るので、塞ぐのは 1 か所で足りる。
    if (!editable || isLocked(activeCell.col)) return;
    mode = 'edit';
    pendingPicker = true;
  }

  function onGridKeydown(row: number, col: number, event: KeyboardEvent): void {
    engaged = true;
    const multiline = event.target instanceof HTMLTextAreaElement;
    // nav 中の範囲操作は planGridKey より先に横取り（Excel 同様の Shift+矢印 / Ctrl+C）。
    if (mode === 'nav') {
      const delta = ARROW_DELTA[event.key];
      if (event.shiftKey && delta) {
        event.preventDefault();
        selection = extendRange(selection, delta, dims);
        return;
      }
      // Shift+Home / Shift+End は行頭・行末まで一気に伸長（Ctrl 併用で表の隅まで）。
      // 移動先は修飾なしの移動と同じ nextCell に決めさせ、伸長との差を anchor 固定だけにする。
      if (event.shiftKey && (event.key === 'Home' || event.key === 'End')) {
        const to = nextCell(
          selection.focus,
          { key: event.key, ctrl: event.ctrlKey || event.metaKey },
          dims,
        );
        if (to !== null) {
          event.preventDefault();
          selection = extendRangeTo(selection, to, dims);
          return;
        }
      }
      // Esc は控えの枠だけ消す（表計算と同じ。選択やモードは動かさない）。
      if (event.key === 'Escape' && copied !== null) {
        event.preventDefault();
        copied = null;
        return;
      }
      // Shift+Space は今の行を丸ごと選ぶ（表計算と同じ）。行番号のクリックのキー版。
      if (event.shiftKey && event.key === ' ' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        selectWholeRow(row);
        return;
      }
      // Ctrl+A は表全体を選択（nav 中のみ。編集中はセル入力側の全選択に譲る）。
      if ((event.ctrlKey || event.metaKey) && (event.key === 'a' || event.key === 'A')) {
        event.preventDefault();
        selection = wholeRange(dims);
        return;
      }
      if ((event.ctrlKey || event.metaKey) && (event.key === 'c' || event.key === 'C')) {
        event.preventDefault();
        void copySelection();
        return;
      }
      // Ctrl+D は選択範囲を下へ埋める（表計算と同じ）。WebView 既定のブックマーク登録は
      // 検証中に出ても邪魔にしかならないので、編集不可のときも既定動作だけは止める。
      if ((event.ctrlKey || event.metaKey) && (event.key === 'd' || event.key === 'D')) {
        event.preventDefault();
        fillSelectionDown();
        return;
      }
      // Ctrl+Alt+M はアクティブセルへ注釈を足す。印（Ctrl+M）と隣り合わせのキーにするのは、
      // 「この値が気になる」から入って「なぜこの値か」を書く、という順で使われるため。
      // 修飾の多いほうを先に見ないと、下の Ctrl+M に飲み込まれる。
      if (
        editable &&
        event.altKey &&
        (event.ctrlKey || event.metaKey) &&
        (event.key === 'm' || event.key === 'M' || event.code === 'KeyM')
      ) {
        event.preventDefault();
        addAnnotToActive();
        return;
      }
      // Ctrl+M は選択範囲の印（#@ mark）の付け外し。付けるより外せることのほうが大事なので、
      // 同じキーで往復できる形にする（別々のキーにすると外し方だけ忘れられる）。
      if ((event.ctrlKey || event.metaKey) && (event.key === 'm' || event.key === 'M')) {
        event.preventDefault();
        toggleSelectionMarks();
        return;
      }
    }
    const action = planGridKey(
      {
        key: event.key,
        shift: event.shiftKey,
        ctrl: event.ctrlKey || event.metaKey,
        alt: event.altKey,
      },
      { row, col },
      dims,
      { mode, multiline },
    );
    switch (action.kind) {
      case 'move':
        event.preventDefault();
        // 修飾なし移動＝選択を移動先セルへ畳む（mode は nav のまま）。
        selection = { anchor: action.to, focus: action.to };
        break;
      case 'edit': {
        const ctrl = event.ctrlKey || event.metaKey;
        // 日付系だけは打鍵を止めない。値を文字列で組み立てられないので種にできず、
        // 止めると 1 文字目が消えて「2026-08-11」が「0026-08-11」になる。入力を先に
        // 作って焦点を移し、その文字を日付入力自身の年欄に受け取らせる。
        // 入力が出来ていなければ従来どおり止める（打鍵は静的セルへ落ちるだけで害はない）。
        if (!isLocked(col) && handsOffKey(widgets[col]?.kind, event.key, ctrl)) {
          enterEdit();
          flushSync();
          if (focusEditInput(row, col)) break;
        }
        // 既定動作は必ず抑止し、静的セルへ生の文字が落ちないようにする。印字1文字で入った
        // 場合はその文字を種として控え、ウィジェット生成後の effect で置換して流し込む。
        // Enter / F2 は種なし＝既存値を全選択して編集へ入る。
        event.preventDefault();
        // 計算列は種も控えない（控えたまま入れないと、次に別の列へ入ったとき流れ込む）。
        if (isLocked(col)) break;
        pendingSeed = seedFromKey(widgets[col]?.kind, event.key, ctrl);
        enterEdit();
        break;
      }
      case 'commit-move':
        event.preventDefault();
        mode = 'nav';
        selection = { anchor: action.to, focus: action.to };
        break;
      case 'break':
        event.preventDefault();
        if (editable) insertBreak(event.target);
        break;
      case 'cancel':
        event.preventDefault();
        mode = 'nav'; // 同セルに留まり、effect が全選択し直す
        break;
      case 'clear':
        event.preventDefault();
        if (editable) commit(row, col, '', false);
        break;
      case 'undo':
        event.preventDefault();
        // 編集中に戻すと、入力に残った古い値が次の打鍵で書き戻る。選択へ抜けてから渡す。
        mode = 'nav';
        onUndo?.();
        break;
      case 'redo':
        event.preventDefault();
        mode = 'nav';
        onRedo?.();
        break;
      case 'pass':
        break;
    }
  }

  // Excel / Sheets からの矩形貼り付け。複数セル（タブ/改行を含む）だけ横取りし、
  // 単一値は通常どおりフォーカス中の入力へ委ねる。
  function onGridPaste(event: ClipboardEvent): void {
    if (!editable) return;
    const text = event.clipboardData?.getData('text/plain') ?? '';
    const matrix = parseClipboardMatrix(text);
    const isBlock = matrix.length > 1 || matrix.some((cells) => cells.length > 1);
    if (!isBlock) {
      // 単一値: 編集中はフォーカス中の入力へ委ねる。nav（静的セルで入力が無い）は
      // アクティブセルへ直接流し込む（Excel の Ctrl+V 同様、選択セルを置換）。
      if (mode === 'nav') {
        event.preventDefault();
        commit(activeCell.row, activeCell.col, matrix[0]?.[0] ?? '');
      }
      return;
    }
    event.preventDefault();
    // 範囲選択中は左上を起点に流し込む（単一セル選択では focus と同じ）。
    const { r0, c0 } = rangeBounds(selection);
    // 計算列へ入ってきたぶんは emit の applyComputed が算出値へ戻す＝結果として落ちる。
    // 黙って落とすと貼れたつもりのまま先へ進むので、件数だけ出す。
    const dropped = countLockedPasteCells(
      parseClipboardMatrix(text),
      { row: r0, col: c0 },
      locked,
      doc.columns.length,
    );
    emit(applyPaste(doc, { row: r0, col: c0 }, text));
    if (dropped > 0) notify(t('grid.pasteDroppedComputed', { count: dropped }));
  }

  // ── 行操作（下部アクションバー）。対象は「選択中の行」＝アンカーセルの行。 ──
  const hasRows = $derived(doc.rows.length > 0);
  const activeRowLabel = $derived(hasRows ? t('grid.rowLabel', { row: activeCell.row + 1 }) : '—');
  const modeLabel = $derived(t(mode === 'edit' ? 'grid.modeEditing' : 'grid.modeSelecting'));
  // 複数セル選択時だけ「行×列」を出す（単一セルは空＝ノイズにしない）。
  const selectionLabel = $derived.by(() => {
    if (isSingleCell(selection)) return '';
    const b = rangeBounds(selection);
    return t('grid.selectionSize', { rows: b.r1 - b.r0 + 1, cols: b.c1 - b.c0 + 1 });
  });
  // 選んだ範囲の数を足元で数える。表計算で列を選んだときに見えるものと同じ。
  // 数として読めるセルが 2 つ未満なら出さない（1 セル移動しただけで騒がしくならない）。
  const selectionSummaryLabel = $derived.by(() => {
    const summary = summarizeRange(doc, selection);
    if (!summary) return '';
    const show = (value: number) => formatSummaryValue(value, i18n.locale);
    return t('grid.selectionSummary', {
      count: summary.count,
      sum: show(summary.sum),
      average: show(summary.average),
      min: show(summary.min),
      max: show(summary.max),
    });
  });

  // 実データ末尾より下＝pad 行（まだファイルに焼けない空行）。複製/削除/クリア/コピーは
  // 実データ行にだけ意味があるので pad 行では抑止する。
  const activeIsData = $derived(activeCell.row < doc.rows.length);

  // ── 下へ埋める（Ctrl+D）。検証は `結果` `実施日` `担当` を同じ値で何十行も埋めるので、
  //    列ごとの専用機能ではなく表計算と同じ 1 本で足す。 ──
  const fillableDown = $derived(canFillDown(doc, rangeBounds(selection)));

  function fillSelectionDown(): void {
    if (!editable) return;
    emit(fillDown(doc, rangeBounds(selection)));
  }

  function addRow(): void {
    // ファイルに焼けない空行なので onChange せず、ローカル pad を 1 増やして即座に見せる。
    padRows += 1;
  }
  function duplicateActiveRow(): void {
    if (activeIsData) emit(duplicateRow(doc, activeCell.row));
  }
  function deleteActiveRow(): void {
    if (activeIsData) emit(deleteRow(doc, activeCell.row));
    else if (padRows > 0) padRows -= 1; // pad 行の削除はローカル pad を 1 減らす
  }
  function clearActiveRow(): void {
    if (activeIsData) emit(clearRow(doc, activeCell.row));
  }

  // ── 控え行（`#@ hidden`）。書き直した元の文言を、消していいか悩まずに残しておくための
  //    退避先。表からは外れるが件数は常に出し、外したこと自体は見えるようにする。 ──
  const hiddenCount = $derived(hiddenRowCount(doc));
  // 控えを表示中は、選択行がすでに控えかどうかでボタンの意味が変わる。
  const activeIsHidden = $derived(activeIsData && isHiddenRow(doc, activeCell.row));

  function toggleActiveRowHidden(): void {
    if (!activeIsData) return;
    emit(
      activeIsHidden ? unhideRow(doc, activeCell.row) : hideRow(doc, activeCell.row),
    );
  }

  // ── 絞り込み。控えと違い**ファイルには何も残らない**（開き直せば戻る）。外した行は
  //    親が預かり、保存時に元の位置へ戻る。`#@ export` にも効かせない。 ──
  // 押した時点の「外す行」を親へ渡す。すでに外れている行はこの doc に居ないので、
  // 押すたびに絞り込みが深くなる（戻すのは解除だけ）。
  // 列の条件を置ける親には条件として渡す。見出しに印が付き、その列だけ外せるようになる。
  function filterByActiveCell(): void {
    if (!activeIsData) return;
    const value = cellValue(activeCell.row, activeCell.col);
    if (onColumnFilter) {
      onColumnFilter(activeCell.col, { kind: 'values', values: [value.trim()] });
      return;
    }
    onFilter?.(unlikeRowIds(doc, activeCell.col, value));
  }

  // ── 見出しの並べ替え・絞り込みメニュー。どちらも見せ方だけで、ファイルには残さない。 ──
  let sortFilterMenu = $state<{ col: number; x: number; y: number } | null>(null);
  function openSortFilterMenu(col: number, event: MouseEvent): void {
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    sortFilterMenu = { col, x: box.left, y: box.bottom + 2 };
  }
  function closeSortFilterMenu(): void {
    sortFilterMenu = null;
  }
  function chooseSort(col: number, dir: SortDirection | null): void {
    onSort?.(dir === null ? null : sortSpecFor(col, dir, widgets[col]));
    sortFilterMenu = null;
  }
  // 一覧に並べる値。いま外れている行の値は表に居ないので、選んでいる値は条件から補う。
  function menuChoices(col: number): string[] {
    const condition = conditions.get(col);
    const values = doc.rows.map((row) => row[col] ?? '');
    if (condition?.kind === 'values') values.push(...condition.values);
    return valueChoicesOf(widgets[col], values);
  }
  function filterBySearch(): void {
    if (searchRegex === null) return;
    onFilter?.(unmatchedRowIds(doc, searchRegex));
  }

  // 選択行を TSV（タブ区切り）でクリップボードへ。失敗（権限・非対応）は握り潰す。
  async function copyActiveRow(): Promise<void> {
    if (!activeIsData) return;
    try {
      await navigator.clipboard.writeText(rowToTsv(doc, activeCell.row));
      copied = rowRange(activeCell.row, doc.columns.length);
    } catch {
      // クリップボード API 不許可の環境では無視（検証作業を止めない）
    }
  }
</script>

<svelte:window
  onkeydown={(e) => {
    if (e.key === 'Escape' && colMenu) closeColMenu();
    if (e.key === 'Escape' && sortFilterMenu) closeSortFilterMenu();
    if (e.key === 'Escape' && annotEdit) closeAnnotEdit();
    if (e.key === 'Escape' && rowMenu) closeRowMenu();
  }}
  onpointerup={endDrag}
  onpointercancel={endDrag}
/>

<div class="grid-shell">
  {#if splitNotice}
    <!-- 直せるのは書いた本人なので、押しつけない。見たら閉じられる（別のシートでは出し直す）。 -->
    <div class="split-notice" role="status">
      <span class="split-mark" aria-hidden="true">!</span>
      <span class="split-text">{t('grid.splitRows', { count: splitAt.length })}</span>
      <button type="button" class="split-go" onclick={goToSplit}>{t('grid.splitGo')}</button>
      <button
        type="button"
        class="split-close"
        aria-label={t('grid.splitDismiss')}
        title={t('grid.splitDismiss')}
        onclick={() => (splitDismissed = sheetKey ?? '')}
      >
        ×
      </button>
    </div>
  {/if}
  <div
    class="tsv-grid"
    role="region"
    aria-label={t('grid.regionLabel')}
    bind:this={gridEl}
    bind:clientHeight={viewportHeight}
    onscroll={onGridScroll}
    onpaste={onGridPaste}
    style={`padding-bottom:${tailPad}px`}
    onpointerdown={() => (engaged = true)}
    oncontextmenu={onGridContextMenu}
  >
    {#if doc.columns.length === 0}
      <p class="empty">{t('grid.emptyColumns')}</p>
    {:else}
      <table
        bind:clientHeight={tableHeight}
        style={`width:${tableWidth}px; --head-top:${headTop}px`}
      >
      <colgroup>
        <col style={`width:${ROWNUM_WIDTH}px`} />
        {#each doc.columns as _col, ci (ci)}
          <col style={`width:${colWidths[ci] ?? MIN_COL_WIDTH}px`} />
        {/each}
      </colgroup>
      <thead>
        <!-- スプレッドシート列座標バー（A,B,C…）。型付きヘッダの上に重ねる位置参照レイヤー。
             フォーマット不変・描画専用。列を右クリックする場所として自然なので、型付き
             ヘッダと同じ表示モードメニューをここでも開く。 -->
        <tr class="coord-row">
          <th class="rownum coord-corner" scope="col" aria-hidden="true"></th>
          {#each colLetters as letter, ci (ci)}
            <th
              class="coord-cell"
              scope="col"
              oncontextmenu={(e) => openColMenu(ci, e)}
            >{letter}</th>
          {/each}
        </tr>
        <!-- 表の上の補足行（#@ note …）。座標バーの下・型付きヘッダの上に全幅で敷く。
             行ごとに sticky top を積み上げて座標バー・上の補足と重ならないようにする。 -->
        {#if foldable}
          <!-- 畳む口。畳んでいる間は補足そのものを出さないので、消す操作も手の届く場所に
               残らない（読まない状態のときに × が並んでいる必要はない）。 -->
          <tr class="note-row">
            <th class="rownum note-corner" scope="row" aria-hidden="true" style={`top:${noteTop(0)}px`}
            ></th>
            <th
              class="note-cell"
              colspan={doc.columns.length}
              scope="colgroup"
              style={`top:${noteTop(0)}px; height:${NOTE_ROW_H}px`}
            >
              <div class="note-body">
                <button
                  type="button"
                  class="note-fold"
                  aria-expanded={notesShown}
                  title={notesShown ? t('grid.noteFoldClose') : t('grid.noteFoldOpen')}
                  onclick={toggleNoteFold}
                >
                  <span class="note-fold-mark" aria-hidden="true">{notesShown ? '▾' : '▸'}</span>
                  {t('grid.noteFolded', { count: String(notes.length) })}
                </button>
              </div>
            </th>
          </tr>
        {/if}
        {#each notesShown ? notes : [] as note, ni (ni)}
          <tr class="note-row">
            <th
              class="rownum note-corner"
              scope="row"
              aria-hidden="true"
              style={`top:${noteTop((foldable ? 1 : 0) + ni)}px`}
            ></th>
            <th
              class="note-cell"
              colspan={doc.columns.length}
              scope="colgroup"
              style={`top:${noteTop((foldable ? 1 : 0) + ni)}px; height:${NOTE_ROW_H}px`}
            >
              <!-- 横並びは内側で組む。th 自身を flex にすると表セルでなくなり colspan が
                   無効化される（全幅のはずの補足が 1 列目の幅に潰れる）。 -->
              <div class="note-body">
                {#if editable && editingNote === ni}
                  <!-- 編集中: input 化。Enter 確定・Esc 取消・blur で確定（グリッド nav へ非伝播）。 -->
                  <input
                    class="note-input"
                    value={noteDraft}
                    use:noteAutofocus
                    oninput={(e) => (noteDraft = e.currentTarget.value)}
                    onblur={commitNoteEdit}
                    onkeydown={onNoteKeydown}
                  />
                {:else if editable}
                  <!-- クリックで編集（セル同様の 1 クリック→編集は補足では過剰なので即編集）。× で削除。 -->
                  <button
                    type="button"
                    class="note-text"
                    title={t('grid.noteEdit')}
                    onclick={() => startNoteEdit(ni)}
                  >{note}</button>
                  <button
                    type="button"
                    class="note-del"
                    title={t('grid.noteDelete')}
                    aria-label={t('grid.noteDelete')}
                    onclick={() => deleteNote(ni)}
                  >×</button>
                {:else}
                  <span class="note-text-ro" title={note}>{note}</span>
                {/if}
              </div>
            </th>
          </tr>
        {/each}
        {#if editable && editingNote === notes.length}
          <!-- 新規追加中の下書き行（まだ directives に無い）。確定で writeNotes へ焼く。 -->
          <tr class="note-row">
            <th
              class="rownum note-corner"
              scope="row"
              aria-hidden="true"
              style={`top:${noteTop(noteRowCount - 1)}px`}
            ></th>
            <th
              class="note-cell"
              colspan={doc.columns.length}
              scope="colgroup"
              style={`top:${noteTop(noteRowCount - 1)}px; height:${NOTE_ROW_H}px`}
            >
              <div class="note-body">
                <input
                  class="note-input"
                  value={noteDraft}
                  use:noteAutofocus
                  placeholder={t('grid.notePlaceholder')}
                  oninput={(e) => (noteDraft = e.currentTarget.value)}
                  onblur={commitNoteEdit}
                  onkeydown={onNoteKeydown}
                />
              </div>
            </th>
          </tr>
        {/if}
        <!-- 肉厚グループヘッダ（#@ group …）。型付きヘッダの上に大分類を敷く。隙間セルは
             空ラベルで全列を覆う。補足行の下・型付きヘッダの上に sticky で載せる。 -->
        {#if hasGroupHeader}
          <tr class="group-row">
            <th class="rownum group-corner" scope="col" aria-hidden="true" style={`top:${notesBottom}px`}></th>
            {#each groupHeaderCells as cell, gi (gi)}
              <!-- 大分類の寄せは所属列の指定に従う（割れていれば中央）。 -->
              {@const gAlign = alignStyle(groupAlign(colAligns, cell.start, cell.span))}
              <th
                class="group-cell"
                class:group-filled={cell.label !== ''}
                colspan={cell.span}
                scope="colgroup"
                title={cell.label}
                style={`top:${notesBottom}px; height:${GROUP_ROW_H}px; ${gAlign}`}
              >
                <!-- ラベルの横並びは内側で組む（th を flex にすると colspan が効かず、
                     列をまたぐはずの大分類が 1 列目へ潰れる）。 -->
                <div class="group-body" style={gAlign}>
                  {#if editable && cell.label !== '' && editingGroup?.start === cell.start}
                    <!-- 改名中: input 化。Enter 確定・Esc 取消・blur 確定（グリッド nav へ非伝播）。 -->
                    <input
                      class="group-input"
                      value={groupDraft}
                      use:noteAutofocus
                      oninput={(e) => (groupDraft = e.currentTarget.value)}
                      onblur={commitGroupEdit}
                      onkeydown={onGroupKeydown}
                    />
                  {:else if editable && cell.label !== ''}
                    <!-- クリックで大分類を改名。× で削除（下の型付きヘッダ/列は保持）。 -->
                    <button
                      type="button"
                      class="group-text"
                      title={t('grid.groupRename')}
                      onclick={() => startGroupRename(cell)}
                    >{cell.label}</button>
                    <button
                      type="button"
                      class="group-del"
                      title={t('grid.groupDelete')}
                      aria-label={t('grid.groupDelete')}
                      onclick={() => deleteGroup(cell)}
                    >×</button>
                  {:else}<span class="group-text-ro">{cell.label}</span>{/if}
                </div>
              </th>
            {/each}
          </tr>
        {/if}
        <tr class="head-row">
          <th class="rownum" scope="col" aria-label={t('grid.rowNumber')}></th>
          {#each doc.columns as column, col (col)}
            <th
              scope="col"
              class:required={column.required}
              class:diff-added={isAddedColumn(col)}
              title={isAddedColumn(col) ? t('grid.diffAddedColumn') : undefined}
              style={alignStyle(colAligns[col] ?? 'left')}
              oncontextmenu={(e) => openColMenu(col, e)}
            >
              <span class="colname">{column.name}</span>
              {#if column.required}<span class="req" aria-label={t('grid.required')}>*</span>{/if}
              <!-- 改行を持てる列の目印。どの列で Alt+Enter が効くかは打ってみないと分からず、
                   効かない列では確定して下へ落ちてしまうので、見出しで先に見せる。 -->
              {#if acceptsLineBreak(widgets[col]?.kind)}<span
                  class="wrapmark"
                  title={t('grid.multiline')}
                  aria-label={t('grid.multiline')}
                >↵</span>{/if}
              {#if onSort || onColumnFilter}
                <!-- 並べ替え・絞り込みの口。条件の付いた列は色で、並べ替えは向きの矢印で見せる。
                     見出しに出ていないと、行が減った・順が変わった理由が分からない。 -->
                <button
                  type="button"
                  class="sf-toggle"
                  class:on={sort?.col === col || conditions.has(col)}
                  title={t('grid.columnMenu', { name: column.name })}
                  aria-label={t('grid.columnMenu', { name: column.name })}
                  aria-haspopup="dialog"
                  onclick={(e) => openSortFilterMenu(col, e)}
                >
                  {#if sort?.col === col}<span aria-hidden="true"
                      >{sort.dir === 'asc' ? '↑' : '↓'}</span
                    >{/if}
                  <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true">
                    {#if conditions.has(col)}
                      <path d="M1 2h10L7 6.5V11L5 10V6.5z" fill="currentColor" />
                    {:else}
                      <path d="M3 4.5l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.4" />
                    {/if}
                  </svg>
                </button>
              {/if}
              <!-- 列幅リサイズのグリップ。掴んで左右ドラッグで列幅を変える（スプレ同様）。
                   ダブルクリック / Enter で内容に合わせた自動幅、左右の矢印で 1 段ずつ。
                   Tab で止まるのは今いる列のつまみだけ（全列に止まると表を抜けるまでが長い）。 -->
              <!-- フォーカスできる separator は WAI-ARIA では操作部品だが、検査はそれを知らない。 -->
              <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
              <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
              <span
                class="col-resize"
                role="separator"
                tabindex={col === selection.focus.col ? 0 : -1}
                aria-orientation="vertical"
                aria-valuenow={colWidths[col] ?? MIN_COL_WIDTH}
                aria-valuemin={MIN_COL_WIDTH}
                aria-valuemax={MAX_COL_WIDTH}
                aria-label={t('grid.colResizeLabel', { name: column.name })}
                title={t('grid.colResizeTitle')}
                onkeydown={(e) => onResizeKey(col, e)}
                onpointerdown={(e) => onResizeStart(col, e)}
                onpointermove={onResizeMove}
                onpointerup={onResizeEnd}
                ondblclick={() => autoFitColumn(col)}
              ></span>
            </th>
          {/each}
        </tr>
      </thead>
      <tbody>
        <!-- 実データ行 + pad 空行を通し番号で描く。pad 行のセルは cellValue が '' を返す。
             描くのは見えている範囲だけで、上下の残りは高さだけの詰め物で埋める。詰め物は
             実測を混ぜた高さで積むので、表全体の高さは間引きの有無で変わらない＝スクロール
             バーの長さも掴んだ位置も動かない。 -->
        {#if win.topPad > 0}
          <tr class="pad-row" aria-hidden="true" style={`height:${win.topPad}px`}>
            <td colspan={doc.columns.length + 1}></td>
          </tr>
        {/if}
        {#each visibleRows as r (r)}
          {@const tint = rowTintOf(rowTints, doc.rows[r] ?? [])}
          <tr
            data-row={r}
            class:hidden-row={reveal && r < doc.rows.length && isHiddenRow(doc, r)}
            class:diff-added={isAddedRow(r)}
            style={`height:${rowHeights[r] ?? DEFAULT_ROW_HEIGHT}px${tint ? `; --row-tint:${tint}` : ''}`}
          >
            <!-- 行番号クリックで行全体を選択（スプレ同様）。キーでは表の中で Shift+Space。
                 下端のグリップは行高リサイズ。 -->
            <!-- svelte-ignore a11y_click_events_have_key_events -->
            <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
            <th
              class="rownum rownum-select"
              class:has-blame={blameOn && blameLabel(r) !== undefined}
              scope="row"
              title={blameOn ? blameLabel(r) : undefined}
              onclick={() => selectWholeRow(r)}
              oncontextmenu={(e) => openRowMenu(r, e)}
            >
              {r + 1}
              <!-- 行高リサイズのグリップ（行番号セル下端）。ドラッグで高さ変更、
                   ダブルクリック / Enter で既定高に戻す、上下の矢印で 1 段ずつ。
                   Tab で止まるのは今いる行のつまみだけ。 -->
              <!-- フォーカスできる separator は WAI-ARIA では操作部品だが、検査はそれを知らない。 -->
              <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
              <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
              <span
                class="row-resize"
                role="separator"
                tabindex={r === selection.focus.row ? 0 : -1}
                aria-orientation="horizontal"
                aria-valuenow={rowHeights[r] ?? DEFAULT_ROW_HEIGHT}
                aria-valuemin={MIN_ROW_HEIGHT}
                aria-label={t('grid.rowResizeLabel', { row: r + 1 })}
                title={t('grid.rowResizeTitle')}
                onkeydown={(e) => onRowResizeKey(r, e)}
                onpointerdown={(e) => onRowResizeStart(r, e)}
                onpointermove={onRowResizeMove}
                onpointerup={onRowResizeEnd}
                ondblclick={() => autoFitRow(r)}
              ></span>
            </th>
            {#each doc.columns as _column, c (c)}
              {@const widget = widgets[c]}
              {@const value = cellValue(r, c)}
              {@const issue = issueOf(r, c)}
              {@const active = isActive(r, c)}
              {@const cellAlign = alignStyle(colAligns[c] ?? 'left')}
              {@const link = followableLink(widget?.kind, value, onFollowLink !== undefined)}
              {@const spill =
                colModes[c] === 'clip' &&
                widget?.kind !== 'number' &&
                spillsRight(doc.rows[r] ?? [], c, doc.columns.length)}
              {@const annots = cellAnnots(r, c)}
              {@const here = peersAt(r, c)}
              <td
                class:invalid={issue !== undefined}
                class:active
                class:hit={isHit(r, c)}
                class:selected={inSelection(r, c)}
                class:mq={copiedEdges(r, c).top ||
                  copiedEdges(r, c).right ||
                  copiedEdges(r, c).bottom ||
                  copiedEdges(r, c).left}
                class:mq-t={copiedEdges(r, c).top}
                class:mq-r={copiedEdges(r, c).right}
                class:mq-b={copiedEdges(r, c).bottom}
                class:mq-l={copiedEdges(r, c).left}
                class:editing={active && mode === 'edit'}
                class:computed={isLocked(c)}
                class:diff-changed={isChangedCell(r, c) || isMarkedCell(r, c)}
                class:annotated={annots.length > 0}
                class:peer-here={here !== undefined}
                class:peer-faded={here !== undefined && here.every((p) => p.faded)}
                class:peer-other-branch={here !== undefined && here.every((p) => p.otherBranch)}
                style={here === undefined ? undefined : `--peer-hue: ${here[0]?.hue ?? 0}`}
                title={issue ?? (isLocked(c) ? t('grid.computedCell') : diffTitle(r, c))}
                data-cell={`${r}-${c}`}
                onkeydown={(e) => onGridKeydown(r, c, e)}
                onpointerdown={(e) => onCellPointerDown(r, c, e)}
                onpointerenter={() => onCellPointerEnter(r, c)}
                onpointerup={(e) => onCellPointerUp(r, c, e)}
                oncontextmenu={(e) => openColMenu(c, e, r)}
                ondblclick={enterEdit}
              >
                {#if active && editable && mode === 'edit'}
                  <!-- アクティブかつ編集モード＝実ウィジェット。ダブルクリック / Enter / F2 /
                       文字入力で入る（単一クリックは選択のまま＝静的表示のブランチへ）。 -->
                  <div class="cell-edit" style={cellAlign} role="presentation">
                    {#if widget === undefined}
                      <span class="plain">{value}</span>
                    {:else if widget.kind === 'checkbox'}
                      <input
                        type="checkbox"
                        checked={cellToCheckbox(value)}
                        onchange={(e) => commit(r, c, checkboxToCell(e.currentTarget.checked))}
                      />
                    {:else if widget.kind === 'select'}
                      <select value={value} onchange={(e) => pickOption(r, c, e.currentTarget.value)}>
                        <option value=""></option>
                        {#each widget.options ?? [] as opt (opt)}
                          <option value={opt}>{opt}</option>
                        {/each}
                      </select>
                    {:else if widget.kind === 'radio'}
                      <div class="radio-group" role="radiogroup" aria-label={doc.columns[c]?.name}>
                        {#each widget.options ?? [] as opt (opt)}
                          <label class="radio">
                            <input
                              type="radio"
                              name={`cell-${r}-${c}`}
                              value={opt}
                              checked={value === opt}
                              onchange={() => commit(r, c, opt)}
                            />
                            <span>{opt}</span>
                          </label>
                        {/each}
                      </div>
                    {:else if widget.kind === 'multiline'}
                      <textarea
                        class="multiline"
                        rows="1"
                        value={value}
                        use:autogrow
                        oninput={(e) => commit(r, c, e.currentTarget.value)}
                      ></textarea>
                    {:else if widget.kind === 'date'}
                      <input
                        type="date"
                        max={dateInputMax('date')}
                        value={value}
                        oninput={(e) => commit(r, c, e.currentTarget.value)}
                      />
                    {:else if widget.kind === 'datetime'}
                      <input
                        type="datetime-local"
                        max={dateInputMax('datetime')}
                        value={toDatetimeInput(value)}
                        oninput={(e) => commit(r, c, e.currentTarget.value)}
                      />
                    {:else if widget.kind === 'number'}
                      <input
                        type="number"
                        value={value}
                        oninput={(e) => commit(r, c, e.currentTarget.value)}
                      />
                    {:else if widget.kind === 'url'}
                      <input
                        type="url"
                        value={value}
                        oninput={(e) => commit(r, c, e.currentTarget.value)}
                      />
                    {:else}
                      <input
                        type="text"
                        value={value}
                        oninput={(e) => commit(r, c, e.currentTarget.value)}
                      />
                    {/if}
                  </div>
                {:else}
                  <!-- 静的表示。選択（nav）は td の onpointerdown が持つ（クリックと
                       ドラッグを 1 か所で受けるため）。キーボード操作は td の onkeydown
                       （nav⇄edit）。アクティブなら focus 可能にし、選択リングは td.active。
                       アクティブかどうかで枝を分けないのは、分けると押している最中に
                       この要素が差し替わり、リンクのクリックが成立しなくなるため。 -->
                  <div
                    class="cell-view"
                    class:cell-active={active}
                    class:num={widget?.kind === 'number'}
                    class:wrap={colModes[c] === 'wrap'}
                    class:overflow={colModes[c] === 'overflow'}
                    class:spill
                    style={cellAlign}
                    tabindex="-1"
                  >
                    {#if link !== null}
                      <!-- a ではなく button。webview がそのまま遷移すると、アプリの画面が
                           リンク先で上書きされて戻れなくなる（中クリックや Ctrl+クリックが
                           特に危ない）。行き先は followLink が振り分ける。 -->
                      <button
                        type="button"
                        class="cell-link"
                        tabindex="-1"
                        title={value}
                        onclick={(e) => {
                          // 素早く 2 回押しても 2 枚開かない。
                          if (e.detail > 1) return;
                          followLink(link);
                        }}
                        ondblclick={(e) => e.stopPropagation()}
                      >
                        {cellDisplayText(widget?.kind, value)}
                      </button>
                    {:else}
                      {@const text = cellDisplayText(widget?.kind, value)}
                      {@const spans = inlineUrls(text)}
                      <!-- 文の中の URL も押せるようにする。前後の字は字のまま残すので、
                           空白を入れずに続けて描く。 -->
                      {#if spans === null}{text}{:else}<span class="cell-text"
                          >{#each spans as span, i (i)}{@const url = span.url}{#if url === null}{span.text}{:else}<button
                                type="button"
                                class="cell-link cell-url"
                                tabindex="-1"
                                title={url}
                                onclick={(e) => {
                                  if (e.detail > 1) return;
                                  followLink({ kind: 'external', href: url });
                                }}
                                ondblclick={(e) => e.stopPropagation()}>{span.text}</button
                              >{/if}{/each}</span
                        >{/if}
                    {/if}
                  </div>
                {/if}
                {#if here !== undefined}
                  <!-- 相手の名前札。セルの左上に出す。押してもセルの選択として届く（td が受ける）。 -->
                  <span class="peer-names">
                    {#each here as peer (peer.who)}
                      <span
                        class="peer-name"
                        class:faded={peer.faded}
                        class:other-branch={peer.otherBranch}
                        style={`--peer-hue: ${peer.hue}`}
                        title={peerTitle(peer)}>{peer.shifts ? `≈ ${peer.label}` : peer.label}</span
                      >
                    {/each}
                  </span>
                {/if}
                {#if annots.length > 0}
                  <!-- 注釈の印と本文。印だけ出して本文はホバー / フォーカスで開く。常に出すと
                       表が読めなくなり、押さないと出ない形にすると付いていること自体に
                       気づかれない。本文は DOM に残したまま透明にしてある（読み上げに乗せる）。 -->
                  <span
                    class="annot-flag"
                    title={t('grid.annotFlag', { no: annotationFlagText(annots.map((a) => a.number)) })}
                    >{annotationFlagText(annots.map((a) => a.number))}</span
                  >
                  <div class="annot-pop" role="note">
                    {#each annots as annotation (annotation.index)}
                      <p class="annot-line">
                        <span class="annot-no">{annotation.number}</span>{annotation.body}
                      </p>
                    {/each}
                  </div>
                {/if}
              </td>
            {/each}
          </tr>
        {/each}
        {#if win.bottomPad > 0}
          <tr class="pad-row" aria-hidden="true" style={`height:${win.bottomPad}px`}>
            <td colspan={doc.columns.length + 1}></td>
          </tr>
        {/if}
      </tbody>
    </table>
    {/if}
  </div>

  {#if editable && doc.columns.length > 0}
    <!-- 行操作バー。対象は「選択中の行」＝アクティブセルの行。 -->
    <div class="grid-actions">
      <!-- 足す位置・複製先を label に書く。「行を追加」だけだと選択行の隣に入ると読まれる。 -->
      <button type="button" class="row-btn" onclick={addRow} title={t('grid.addRowTitle')}>
        {t('grid.addRow')}
      </button>
      <button
        type="button"
        class="row-btn"
        onclick={duplicateActiveRow}
        disabled={!activeIsData}
        title={t('grid.duplicateRowTitle')}
      >
        {t('grid.duplicateRow')}
      </button>
      <button
        type="button"
        class="row-btn"
        onclick={copyActiveRow}
        disabled={!activeIsData}
        title={t('grid.copyRowTitle')}
      >
        {t('grid.copyRow')}
      </button>
      <button
        type="button"
        class="row-btn"
        onclick={clearActiveRow}
        disabled={!activeIsData}
        title={t('grid.clearRowTitle')}
      >
        {t('grid.clearRow')}
      </button>
      <!-- 結果・実施日・担当を同じ値で何十行も埋める作業を 1 操作にする（Ctrl+D）。 -->
      <button
        type="button"
        class="row-btn"
        onclick={fillSelectionDown}
        disabled={!fillableDown}
        title={t('grid.fillDownTitle')}
      >
        {t('grid.fillDown')}
      </button>
      <button
        type="button"
        class="row-btn danger"
        onclick={deleteActiveRow}
        disabled={!activeIsData && padRows === 0}
        title={t('grid.deleteRowTitle')}
      >
        {t('grid.deleteRow')}
      </button>
      <!-- 書き直した元の文言を、消していいか悩まずに退避する（#@ hidden …）。
           表示中なら同じボタンが戻す側になる。 -->
      <button
        type="button"
        class="row-btn"
        onclick={toggleActiveRowHidden}
        disabled={!activeIsData}
        title={activeIsHidden ? t('grid.unhideRowTitle') : t('grid.hideRowTitle')}
      >
        {activeIsHidden ? t('grid.unhideRow') : t('grid.hideRow')}
      </button>
      <!-- 表の上の補足行を 1 本追加（#@ note …）。「表の上に補足」の編集導線。 -->
      <button type="button" class="row-btn" onclick={startNewNote} title={t('grid.addNoteTitle')}>
        {t('grid.addNote')}
      </button>
      <!-- 選択中の列範囲に肉厚グループ（大分類）を張る（#@ group …）。既定名で作って即改名。 -->
      <button
        type="button"
        class="row-btn"
        onclick={createGroupFromSelection}
        title={t('grid.addGroupTitle')}
      >{t('grid.addGroup')}</button>
      <!-- 控えを預かっていることは常に見えるようにする。件数を出さないと、外した行が
           あること自体を忘れて「消えた」と受け取られる。 -->
      {#if hiddenCount > 0 && onToggleReveal}
        <button
          type="button"
          class="row-btn"
          class:on={reveal}
          onclick={onToggleReveal}
          title={reveal ? t('grid.revealHideTitle') : t('grid.revealShowTitle')}
        >
          {reveal
            ? t('grid.revealHide', { count: hiddenCount })
            : t('grid.revealShow', { count: hiddenCount })}
        </button>
      {/if}
      <!-- 見たい行だけにする。控えと違いファイルには何も残らないので、外していること自体は
           件数で出しておく（出さないと「行が消えた」と受け取られる）。 -->
      {#if onFilter}
        <button
          type="button"
          class="row-btn"
          onclick={filterByActiveCell}
          disabled={!activeIsData}
          title={t('grid.filterByCellTitle')}
        >
          {t('grid.filterByCell')}
        </button>
        {#if searchRegex !== null}
          <button
            type="button"
            class="row-btn"
            onclick={filterBySearch}
            title={t('grid.filterBySearchTitle')}
          >
            {t('grid.filterBySearch')}
          </button>
        {/if}
      {/if}
      {#if filtering}
        <span class="row-count" aria-live="polite">
          {t('grid.rowCount', { shown: doc.rows.length, total: doc.rows.length + filteredCount })}
        </span>
      {/if}
      {#if rearranged && onClearFilter}
        <button type="button" class="row-btn on" onclick={onClearFilter} title={t('grid.clearAllTitle')}>
          {t('grid.clearAll')}
        </button>
      {/if}
      <!-- 行の履歴。git を毎回叩くので、出すと決めたときだけ読む。 -->
      {#if onToggleBlame}
        <button
          type="button"
          class="row-btn"
          class:on={blameOn}
          onclick={onToggleBlame}
          aria-pressed={blameOn}
          title={t('grid.blameTitle')}
        >
          {t('grid.blame')}
        </button>
      {/if}
      <span class="active-row" aria-live="polite">
        {modeLabel}: {activeRowLabel}{#if selectionLabel} · {selectionLabel}{/if}{#if selectionSummaryLabel}
          · {selectionSummaryLabel}{/if}
      </span>
      {#if blameOn}
        <!-- 行番号セルの tooltip と同じ中身。選択中の行の分だけは、当てなくても見える所に出す。 -->
        <span class="blame-line" aria-live="polite" title={blameLabel(activeCell.row)}
          >{blameLabel(activeCell.row) ?? ''}</span
        >
      {/if}
      {#if targetLinkIssues.length > 0}
        <!-- 参照先の取りこぼしは相手ファイルの中にあり、この画面のどこにも赤が出ない。
             消える通知にすると見逃されるので、直るまで出したままにする。 -->
        <span
          class="link-gaps"
          title={`${t('grid.linkGapsTitle')}\n${targetLinkDetail}`}
          aria-live="polite"
        >
          {t('grid.linkGaps', { count: targetLinkIssues.length })}
        </span>
      {/if}
      <!-- 落とした件数のように、黙っていると気づかれない結果だけをここへ出す。 -->
      <span class="notice" aria-live="polite">{notice}</span>
    </div>
  {/if}

  {#if sortFilterMenu}
    {@const col = sortFilterMenu.col}
    <ColumnSortFilterMenu
      x={sortFilterMenu.x}
      y={sortFilterMenu.y}
      name={doc.columns[col]?.name ?? ''}
      mode={filterModeOf(widgets[col])}
      choices={menuChoices(col)}
      sortDir={sort?.col === col ? sort.dir : null}
      condition={conditions.get(col) ?? null}
      onSort={(dir) => chooseSort(col, dir)}
      onCondition={(condition) => onColumnFilter?.(col, condition)}
      onClose={closeSortFilterMenu}
    />
  {/if}

  {#if colMenu}
    <!-- 列の表示モード / 寄せのカスタム右クリックメニュー。背後クリック /
         右クリック / Esc で閉じる。ネイティブ WebView2 メニューは openColMenu で抑止済み。 -->
    <button
      type="button"
      class="menu-backdrop"
      aria-label={t('grid.menuClose')}
      onclick={closeColMenu}
      oncontextmenu={(e) => { e.preventDefault(); closeColMenu(); }}
    ></button>
    <ul class="col-menu" role="menu" style={`left:${colMenu.x}px; top:${colMenu.y}px`}>
      {#if editable && colMenu.row !== null}
        <!-- 注釈はセルに付くので、見出しから開いたメニューには出さない。 -->
        <li class="col-menu-head" role="presentation">{t('grid.annotHead')}</li>
        {#each cellAnnots(colMenu.row, colMenu.col) as annotation (annotation.index)}
          <li role="none">
            <button
              type="button"
              role="menuitem"
              class="col-menu-item"
              onclick={() => chooseAnnot(annotation)}
            >
              <span class="check annot-no" aria-hidden="true">{annotation.number}</span>
              {annotationLabel(annotation.body, 24)}
            </button>
          </li>
        {/each}
        <li role="none">
          <button
            type="button"
            role="menuitem"
            class="col-menu-item"
            title={t('grid.annotAddTitle')}
            onclick={() => chooseAnnot(null)}
          >
            <span class="check" aria-hidden="true">＋</span>
            {t('grid.annotAdd')}
          </button>
        </li>
      {/if}
      <li class="col-menu-head" role="presentation">
        {t('grid.colMenuText', { name: doc.columns[colMenu.col]?.name ?? '' })}
      </li>
      {#each colMenuItems as item (item.mode)}
        <li role="none">
          <button
            type="button"
            role="menuitemradio"
            aria-checked={item.checked}
            class="col-menu-item"
            class:checked={item.checked}
            onclick={() => chooseColMode(item.mode)}
          >
            <span class="check" aria-hidden="true">{item.checked ? '✓' : ''}</span>
            {t(item.labelKey)}
          </button>
        </li>
      {/each}
      <!-- 寄せは型付きヘッダ・データセル・大分類（所属列の指定に従う）へ同時に効く。 -->
      <li class="col-menu-head" role="presentation">{t('grid.colMenuAlign')}</li>
      {#each colAlignItems as item (item.align)}
        <li role="none">
          <button
            type="button"
            role="menuitemradio"
            aria-checked={item.checked}
            class="col-menu-item"
            class:checked={item.checked}
            onclick={() => chooseColAlign(item.align)}
          >
            <span class="check" aria-hidden="true">{item.checked ? '✓' : ''}</span>
            {t(item.labelKey)}
          </button>
        </li>
      {/each}
    </ul>
  {/if}

  {#if annotEdit}
    <!-- 注釈の書き札。対象セルの左下に開く。空にして保存すれば消える（消し方を別に
         覚えなくてよい）。背後クリック / Esc で閉じ、Ctrl+Enter で保存。 -->
    <button
      type="button"
      class="menu-backdrop"
      aria-label={t('grid.menuClose')}
      onclick={closeAnnotEdit}
      oncontextmenu={(e) => { e.preventDefault(); closeAnnotEdit(); }}
    ></button>
    <div class="annot-edit" style={`left:${annotEdit.x}px; top:${annotEdit.y}px`}>
      <p class="col-menu-head">
        {annotEdit.index === null ? t('grid.annotAdd') : t('grid.annotRewrite')}
      </p>
      <textarea
        class="annot-input"
        rows="3"
        placeholder={t('grid.annotPlaceholder')}
        bind:value={annotEdit.body}
        use:focusOnOpen
        onkeydown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            saveAnnotEdit();
          }
        }}
      ></textarea>
      <div class="annot-actions">
        <button type="button" class="row-btn" onclick={saveAnnotEdit}>{t('grid.annotSave')}</button>
        {#if annotEdit.index !== null}
          <button type="button" class="row-btn" onclick={deleteAnnotEdit}>
            {t('grid.annotDelete')}
          </button>
        {/if}
        <button type="button" class="row-btn" onclick={closeAnnotEdit}>
          {t('grid.annotCancel')}
        </button>
      </div>
    </div>
  {/if}

  {#if rowMenu}
    <!-- 行の右クリックメニュー。中身は行操作バーと同じ 5 つで、ラベルも共用する。 -->
    <button
      type="button"
      class="menu-backdrop"
      aria-label={t('grid.menuClose')}
      onclick={closeRowMenu}
      oncontextmenu={(e) => { e.preventDefault(); closeRowMenu(); }}
    ></button>
    <ul class="col-menu" role="menu" style={`left:${rowMenu.x}px; top:${rowMenu.y}px`}>
      <li class="col-menu-head" role="presentation">
        {t('grid.rowMenuHead', { row: rowMenu.row + 1 })}
      </li>
      {#each rowMenuList as item (item.action)}
        <li role="none">
          <button
            type="button"
            role="menuitem"
            class="col-menu-item"
            class:danger={item.danger}
            onclick={() => chooseRowAction(item.action)}
          >
            <span class="check" aria-hidden="true"></span>
            {t(item.labelKey)}
          </button>
        </li>
      {/each}
    </ul>
  {/if}
</div>

<style>
  /* グリッド本体（スクロール）＋下部の行操作バーを縦に積む器。ペイン高さいっぱい。 */
  .grid-shell {
    height: 100%;
    display: flex;
    flex-direction: column;
    min-height: 0;
  }
  /* DESIGN §5.8: 検証グリッドはスプレッドシート（Excel / Sheets）調。罫線＝セル境界、
     アクティブセルのみ入力ウィジェット化、選択枠（リング）で今どこかを示す。DESIGN §5.3 の
     読み取り表とは別仕様。 */
  .tsv-grid {
    flex: 1;
    min-height: 0;
    overflow: auto;
    background: var(--bg-app);
  }

  /* 行操作バー: グリッド下端に固定（スクロールしない）。控えめな地で罫線で区切る。 */
  .grid-actions {
    flex: none;
    display: flex;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-2) var(--space-3);
    border-top: 1px solid var(--border);
    background: var(--bg-subtle);
  }

  .row-btn {
    height: 26px;
    padding: 0 var(--space-3);
    /* 幅が足りないときは折り返さず「…」で詰める。2 行になるとバーの高さが動き、
       グリッドの見える行数が変わってしまう。全文は title（ホバー）で読める。
       min-width は既定の auto（＝内容幅）だと縮まないので、明示して床を与える。 */
    min-width: 3.5em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--bg-app);
    color: var(--text-secondary);
    font-size: var(--text-sm-size);
    cursor: pointer;
    transition:
      background var(--dur-fast) var(--ease),
      color var(--dur-fast) var(--ease),
      border-color var(--dur-fast) var(--ease);
  }

  .row-btn:hover:not(:disabled) {
    background: var(--bg-hover);
    color: var(--text-primary);
    border-color: var(--border-strong);
  }

  .row-btn.danger:hover:not(:disabled) {
    color: var(--danger-fg);
    border-color: var(--danger-fg);
  }

  .row-btn:focus-visible {
    outline: none;
    box-shadow: 0 0 0 3px var(--accent-subtle);
    color: var(--text-primary);
  }

  .row-btn:disabled {
    opacity: 0.45;
    cursor: default;
  }

  /* 控えを表示中であることを、押している側のボタンで示す。 */
  .row-btn.on {
    background: var(--accent-subtle);
    color: var(--text-primary);
    border-color: var(--accent);
  }

  .notice {
    font-size: var(--text-2xs-size, var(--text-sm-size));
    color: var(--text-secondary);
  }

  /* 消えない表示なので、通知より弱く出す。赤にすると常時警告の見た目になり、
     セルの違反（本当に直せるもの）が埋もれる。 */
  .link-gaps {
    font-size: var(--text-2xs-size, var(--text-sm-size));
    color: var(--text-secondary);
    border: 1px solid var(--border-subtle, var(--border));
    border-radius: 999px;
    padding: 0 0.5em;
    cursor: help;
  }

  /* 履歴を出しているとき、当てれば出ることを行番号に控えめに示す。 */
  .rownum.has-blame {
    text-decoration: underline dotted;
    text-underline-offset: 2px;
  }

  /* 選択中の行の履歴。長い要約でバーを押し広げないよう、はみ出しは畳む（全文は tooltip）。 */
  .blame-line {
    max-width: 32ch;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--text-2xs-size, var(--text-sm-size));
    color: var(--text-secondary);
  }

  .active-row {
    margin-left: auto;
    font-size: var(--text-2xs-size, var(--text-sm-size));
    color: var(--text-tertiary);
    font-variant-numeric: tabular-nums;
  }

  table {
    border-collapse: collapse;
    /* 列幅は colgroup の px（table-layout:fixed）で確定。選択（input 化）で列が広がらない。
       テーブル全幅は列幅合計を inline style で与える＝多列時は横スクロールで縦罫が途切れない。 */
    table-layout: fixed;
    min-width: 100%;
    font-size: var(--text-sm-size);
  }

  /* 縦横の罫線＝セル境界（スプレッドシート）。全セルの右・下に 1px。 */
  th,
  td {
    border-right: 1px solid var(--border);
    border-bottom: 1px solid var(--border);
  }

  thead th {
    position: sticky;
    top: 0;
    z-index: 2;
    text-align: left;
    padding: var(--space-1) var(--space-3);
    height: 30px;
    white-space: nowrap;
    font-weight: var(--text-2xs-weight);
    color: var(--text-secondary);
    background: var(--bg-subtle);
    border-bottom: 1px solid var(--border-strong);
  }

  /* 列幅リサイズのグリップ（ヘッダ右端の当たり判定）。thead th は sticky = 位置指定済み
     なので absolute はこの th を基準に載る。掴んで左右ドラッグで列幅を変える。 */
  .col-resize {
    position: absolute;
    top: 0;
    right: 0;
    width: 7px;
    height: 100%;
    cursor: col-resize;
    z-index: 4;
    touch-action: none;
    user-select: none;
  }

  .col-resize:hover,
  .col-resize:active {
    background: var(--accent);
    opacity: 0.5;
  }

  /* 行高リサイズのグリップ（行番号セル下端の当たり判定）。.rownum は sticky = 位置指定済み
     なので absolute はこの th を基準に載る。掴んで上下ドラッグで行高を変える（列幅と対称）。 */
  .row-resize {
    position: absolute;
    left: 0;
    bottom: 0;
    width: 100%;
    height: 6px;
    cursor: row-resize;
    z-index: 2;
    touch-action: none;
    user-select: none;
  }

  .row-resize:hover,
  .row-resize:active {
    background: var(--accent);
    opacity: 0.5;
  }

  tbody td {
    padding: 0; /* 入力ウィジェット / 静的表示がセルいっぱいに敷くので td 自身は余白ゼロ */
    height: 30px;
    vertical-align: middle;
  }

  /* 条件付き書式（#@ style）の行背景。--row-tint は行ごとにインラインで入るので、
     色の組み立てはこの行側でしか成立しない（テーマ側の変数に組んでも、そこでは
     --row-tint が未設定のまま「色なし」に確定し、その結果が全行へ継承される）。
     選択・編集中のセルは td 側の背景が上に乗るので、色付き行でも現在位置は見失わない。 */
  tbody tr {
    /* ライトは tsv の色をそのまま敷く（濃度 100%）。相対色が使えないエンジンでは
       ダークもここに落ちる（濃度を下げるので色味は薄れるが、明度差だけは付く）。 */
    background: color-mix(in srgb, var(--row-tint, transparent) var(--row-tint-strength), transparent);
  }

  @supports (background: oklch(from red l c h)) {
    /* ダークは明度を暗い地に合わせて置き換え、彩度は逆に持ち上げて色の違いだけを残す
       （数値の意図はテーマトークン側のコメント参照）。元が透明な行は透明のまま。 */
    :global(:root[data-theme='dark']) tbody tr {
      background: oklch(
        from var(--row-tint, #0000) var(--row-tint-dark-l) min(c * 3, var(--row-tint-dark-c-max)) h
      );
    }
  }

  /* 控えを表示中の行。文字を落として左端に印を付け、表の本体でないことを見た目で分ける。
     背景は条件付き書式（--row-tint）が使っているので触らない。文字を薄くするのは表示側
     （.cell-view）だけにして、編集に入った入力欄はそのまま読める濃さを保つ。 */
  tbody tr.hidden-row .cell-view {
    opacity: 0.5;
  }

  tbody tr.hidden-row .rownum {
    color: var(--accent);
    box-shadow: inset 3px 0 0 var(--accent);
  }

  /* 間引いた行のぶんの詰め物。高さだけを持ち、罫線も地も出さない
     （出すと表の途中に太い一本線が入って見える）。 */
  .pad-row td {
    padding: 0;
    border: none;
    background: none;
  }

  /* 行番号列＝横スクロールでも固定（sticky left）。左上隅も固定。 */
  .rownum {
    width: 2.75rem;
    min-width: 2.75rem;
    text-align: center;
    color: var(--text-tertiary);
    font-variant-numeric: tabular-nums;
    font-weight: var(--text-2xs-weight);
    background: var(--bg-subtle);
    position: sticky;
    left: 0;
    z-index: 1;
  }

  thead .rownum {
    z-index: 3; /* 隅は行番号（left sticky）とヘッダ（top sticky）の交点で最前面 */
  }

  /* ── スプレッドシート列座標バー（A,B,C…）。thead 最上段に薄く敷く位置参照レイヤー。
     座標行を top:0 で固定し、型付きヘッダ行はその高さぶん下げて二段 sticky にする。 ── */
  .coord-row th {
    top: 0;
    height: 20px;
    padding: 0;
    text-align: center;
    color: var(--text-tertiary);
    font-weight: var(--text-2xs-weight);
    font-variant-numeric: tabular-nums;
    letter-spacing: 0.02em;
  }

  .coord-cell {
    font-size: var(--text-2xs-size, var(--text-sm-size));
  }

  /* 型付きヘッダ行は座標行（20px）＋補足行のぶん下げて重ならないよう sticky する。
     補足行数は可変なので押し下げ量は --head-top（table に inline 供給）で受ける。 */
  .head-row th {
    top: var(--head-top, 20px);
  }

  /* ── 表の上の補足行（#@ note …）。座標バーと型付きヘッダの間に全幅で敷く注記帯。
     top は行ごとに inline（座標バー + 上の補足の積み上げ）。 ── */
  .split-notice {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 10px;
    border-bottom: 1px solid var(--warn-border, #e0b24a);
    background: var(--warn-bg, #fdf5e2);
    color: var(--warn-fg, #6b4a06);
    font-size: 12px;
  }

  .split-mark {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 16px;
    height: 16px;
    flex: 0 0 auto;
    border-radius: 50%;
    background: var(--warn-border, #e0b24a);
    color: #fff;
    font-weight: 700;
    font-size: 11px;
  }

  .split-text {
    flex: 1 1 auto;
  }

  .split-go,
  .split-close {
    flex: 0 0 auto;
    border: 1px solid var(--warn-border, #e0b24a);
    border-radius: 4px;
    background: transparent;
    color: inherit;
    cursor: pointer;
    font: inherit;
    padding: 2px 8px;
  }

  .split-close {
    border-color: transparent;
    padding: 2px 6px;
    font-size: 14px;
    line-height: 1;
  }

  .split-go:hover,
  .split-close:hover {
    background: rgb(0 0 0 / 6%);
  }

  .note-row th {
    height: 24px;
    padding: 0 var(--space-3);
    text-align: left;
    font-weight: var(--text-2xs-weight);
    color: var(--text-secondary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  /* 補足セルは全列にまたがる 1 セル（colspan）。表セルのまま置くことが幅の条件なので、
     display は触らない。 */
  .note-cell {
    font-size: var(--text-2xs-size, var(--text-sm-size));
  }

  /* 「本文（伸長）＋削除ボタン」/ 編集 input の横並びはセルの内側で組む。 */
  .note-body {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    height: 100%;
    min-width: 0;
  }

  /* 補足本文はボタンだが地に溶かして「クリックで編集できるテキスト」に見せる。 */
  .note-text {
    flex: 1;
    min-width: 0;
    padding: 0;
    border: none;
    background: transparent;
    color: var(--text-secondary);
    font: inherit;
    text-align: left;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    cursor: text;
  }

  .note-text:hover {
    color: var(--text-primary);
  }

  .note-text-ro {
    display: block;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  /* 削除 × は控えめ。ホバーで危険色に。 */
  .note-del {
    flex: none;
    width: 18px;
    height: 18px;
    padding: 0;
    border: none;
    border-radius: var(--radius-sm, 4px);
    background: transparent;
    color: var(--text-tertiary);
    font: inherit;
    line-height: 1;
    cursor: pointer;
  }

  .note-del:hover {
    background: var(--bg-hover);
    color: var(--danger-fg);
  }

  /* 畳む口。補足の並びの一部なので、見た目は補足行に寄せて左端から始める。 */
  .note-fold {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: var(--space-1, 4px);
    padding: 0;
    border: none;
    background: transparent;
    color: var(--text-tertiary);
    font: inherit;
    cursor: pointer;
  }

  .note-fold:hover {
    color: var(--text-primary);
  }

  .note-fold-mark {
    font-size: var(--text-2xs-size, 0.6875rem);
    line-height: 1;
  }

  /* 補足の編集 input はセル地に馴染ませる（罫線なし・全幅）。 */
  .note-input {
    width: 100%;
    height: 100%;
    box-sizing: border-box;
    padding: 0;
    border: none;
    background: transparent;
    color: var(--text-primary);
    font: inherit;
  }

  .note-input:focus {
    outline: none;
  }

  .note-corner {
    z-index: 4; /* 補足行の左端（行番号列との交点）も両 sticky の最前面 */
  }

  /* ── 肉厚グループヘッダ（#@ group …）。大分類を型付きヘッダの上に載せる。ラベルを持つ
     セルは太字・中央寄せで「肉厚」に、隙間の空セルは地に馴染ませる。 ── */
  .group-row th {
    height: 30px;
    padding: 0 var(--space-3);
    text-align: center;
    font-weight: var(--text-sm-weight);
    color: var(--text-secondary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    border-bottom: 1px solid var(--border-strong);
  }

  /* ラベルを持つセルの地と仕切り。列をまたぐ幅は colspan で決まるので display は触らない。 */
  .group-filled {
    color: var(--text-primary);
    background: var(--bg-muted, var(--bg-subtle));
    border-right: 1px solid var(--border-strong);
  }

  /* ラベル＋削除ボタン / 改名 input の横並びはセルの内側で組む（寄せは inline 指定）。 */
  .group-body {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: var(--space-1);
    height: 100%;
    min-width: 0;
  }

  /* 大分類ラベルはボタンだが地に溶かして「クリックで改名できる見出し」に見せる。 */
  .group-text {
    min-width: 0;
    padding: 0;
    border: none;
    background: transparent;
    color: inherit;
    font: inherit;
    font-weight: var(--text-sm-weight);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    cursor: text;
  }

  /* 読み取り専用の大分類。ellipsis は flex コンテナでは効かないので、テキスト側に持たせる。 */
  .group-text-ro {
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .group-del {
    flex: none;
    width: 18px;
    height: 18px;
    padding: 0;
    border: none;
    border-radius: var(--radius-sm, 4px);
    background: transparent;
    color: var(--text-tertiary);
    font: inherit;
    line-height: 1;
    cursor: pointer;
  }

  .group-del:hover {
    background: var(--bg-hover);
    color: var(--danger-fg);
  }

  /* 改名 input はセル地に馴染ませる（罫線なし・中央寄せ・全幅）。 */
  .group-input {
    flex: 1;
    min-width: 0;
    width: 100%;
    height: 100%;
    box-sizing: border-box;
    padding: 0;
    border: none;
    background: transparent;
    color: var(--text-primary);
    font: inherit;
    font-weight: var(--text-sm-weight);
    text-align: inherit;
  }

  .group-input:focus {
    outline: none;
  }

  .group-corner {
    z-index: 4; /* グループ行の左端（行番号列との交点）も両 sticky の最前面 */
  }

  /* 左上隅（座標×行番号の交点）は両 sticky の最前面。座標バーと地を揃える。 */
  .coord-corner {
    z-index: 4;
  }

  /* 行番号セルはクリックで行全体を選択できる＝ポインタカーソルで示す。 */
  .rownum-select {
    cursor: pointer;
  }

  .rownum-select:hover {
    color: var(--text-secondary);
    background: var(--bg-hover);
  }

  .req {
    color: var(--danger-fg);
    margin-left: 2px;
  }

  /* 改行を持てる列の目印。列名より弱く出す（読む順は列名が先）。 */
  .wrapmark {
    color: var(--text-tertiary);
    margin-left: 3px;
    font-size: 0.85em;
    cursor: help;
  }

  /* 見出しの並べ替え・絞り込みの口。普段は控えめに、条件の付いた列だけ色で目立たせる。 */
  .sf-toggle {
    display: inline-flex;
    align-items: center;
    gap: 1px;
    margin-left: 4px;
    padding: 0 3px;
    height: 16px;
    border: 1px solid transparent;
    border-radius: var(--radius-sm, 4px);
    background: transparent;
    color: var(--text-tertiary);
    font-size: 0.85em;
    line-height: 1;
    vertical-align: middle;
    cursor: pointer;
  }

  .sf-toggle:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
  }

  .sf-toggle.on {
    color: var(--accent);
    border-color: var(--accent);
  }

  .row-count {
    color: var(--text-secondary);
    font-size: var(--text-sm-size);
    white-space: nowrap;
  }

  /* 計算列＝人が打たない列。地を沈めて「打つ場所ではない」ことを見た目で先に伝える。
     選択・エラーの地は下の規則が上書きする（塞がれていても選択位置は見えるべき）。 */
  td.computed {
    background: var(--bg-sunken);
  }

  td.computed .cell-view {
    color: var(--text-tertiary);
  }

  /* 検証エラー: 左内側マーカー + 淡い赤地。選択枠とは併存する。 */
  td.invalid {
    background: var(--danger-subtle, rgba(220, 38, 38, 0.08));
    box-shadow: inset 3px 0 0 var(--danger-fg);
  }

  /* 前の版から変わったセル。提出様式で直した箇所を赤字にする慣習に合わせて文字を赤くする。
     地は条件付き書式（--row-tint）と検証エラーが使っているので触らない。 */
  td.diff-changed .cell-view {
    color: var(--danger-fg);
    font-weight: 600;
  }

  /* 前の版に無かった行・列。セルを 1 つずつ赤くすると表が一面赤くなり、どこを直したかが
     かえって読めなくなる。行番号と見出しの端だけに印を付ける。 */
  tbody tr.diff-added .rownum {
    color: var(--danger-fg);
    box-shadow: inset 3px 0 0 var(--danger-fg);
  }

  thead th.diff-added {
    box-shadow: inset 0 3px 0 var(--danger-fg);
  }

  thead th.diff-added .colname {
    color: var(--danger-fg);
  }

  /* コピーした範囲の枠。選択の実線リングと区別するため点線で描く。
     セルごとに外周へ接する辺だけを引く（行を間引いているので範囲全体を覆う図形は置けない）。 */
  td.mq {
    position: relative;
  }

  td.mq::before {
    content: '';
    position: absolute;
    inset: 0;
    border: 2px dashed transparent;
    pointer-events: none;
    z-index: 2;
  }

  td.mq-t::before {
    border-top-color: var(--accent);
  }
  td.mq-r::before {
    border-right-color: var(--accent);
  }
  td.mq-b::before {
    border-bottom-color: var(--accent);
  }
  td.mq-l::before {
    border-left-color: var(--accent);
  }

  /* 検索で当たったセル。今いる当たりは選択リングで分かるので、地の色は当たり全体で同じ。 */
  td.hit {
    background: var(--warning-bg);
  }

  /* 範囲選択のセル（focus 以外）＝淡いアクセント地。focus セルは選択リングで示す。
     Shift+矢印 / Shift+クリックで広げたブロックを Ctrl+C でコピーできる。 */
  td.selected {
    background: var(--accent-subtle);
  }

  /* アクティブセル＝選択リング（Excel の選択枠相当）。編集中は地を少し変える。 */
  td.active {
    position: relative;
    background: var(--accent-subtle);
  }

  td.active.editing {
    background: var(--bg-elevated);
  }

  /* 選択リングはセル全体を囲むオーバーレイで描く。border-collapse 下では
     box-shadow inset が背の高い折り返しセルだと下辺しか出ない。
     ::after を inset:0 で四辺 border にすれば行高に依らず全周を囲める。 */
  td.active::after {
    content: '';
    position: absolute;
    inset: 0;
    border: 2px solid var(--accent);
    pointer-events: none;
    z-index: 3;
  }

  /* 非アクティブの静的表示。1 行で省略、セルいっぱいに敷く。 */
  .cell-view {
    display: flex;
    align-items: center;
    height: 100%;
    padding: var(--space-1) var(--space-3);
    color: var(--text-primary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    cursor: cell;
    outline: none;
  }

  .cell-view.num {
    justify-content: flex-end;
    font-variant-numeric: tabular-nums;
  }

  /* 複数行セル（非アクティブ）: 固定列幅内で折り返し、行高が内容に応じて伸びる
     （省略だけでなく折り返して全文を見せる）。 */
  .cell-view.wrap {
    display: block;
    white-space: pre-wrap;
    overflow: hidden;
    height: auto;
    min-height: 30px;
    line-height: 1.5;
    word-break: break-word;
  }

  /* 突き抜けモード: 折り返さず、セル幅を超えた分は省略せず
     隣セル方向へはみ出して全文を見せる（スプレの既定挙動）。改行は無視して 1 行に。 */
  .cell-view.overflow {
    white-space: nowrap;
    overflow: visible;
    text-overflow: clip;
  }

  /* clip 列の空セルへの自動突き抜け（スプレ既定）。右隣が空のときだけ overflow の見せ方を
     借りて長文を隣へ流す（spillsRight が判定）。列モードを overflow に切り替えなくても、
     既定表示のまま右が空いていれば全文を読める。右隣に中身がある列は clip のまま省略。 */
  .cell-view.spill {
    overflow: visible;
    text-overflow: clip;
  }

  /* セルの中のリンク。文字の幅だけを占める（余白を押したときは今までどおりセル選択）。
     見た目はリンク、実体はボタン（webview ごと遷移させないため）。 */
  /* 文の中に URL が混じるセルだけ、まとめて 1 つの箱にしてから並べる。
     .cell-view は flex なので、字とボタンを直に置くと切れ目ごとに別の箱になる。 */
  .cell-text {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: inherit;
  }

  /* 文の中の 1 本ぶん。ここで切ると前後の字と行が揃わなくなるので、切るのはセルに任せる。 */
  .cell-url {
    max-width: none;
    overflow: visible;
    text-overflow: clip;
  }

  .cell-link {
    max-width: 100%;
    padding: 0;
    border: none;
    background: none;
    font: inherit;
    color: var(--accent);
    text-align: inherit;
    text-decoration: underline;
    text-underline-offset: 2px;
    cursor: pointer;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: inherit;
  }

  .cell-link:hover {
    text-decoration-thickness: 2px;
  }

  /* アクティブセルの入力コンテナ。 */
  .cell-edit {
    display: block;
    height: 100%;
  }

  /* 入力ウィジェットは枠なし・角丸なし・透明でセルいっぱい（罫線がセルを区切る）。
     min-width は付けない＝選択（input 化）で列幅が広がらない（静的表示と同じ幅）。 */
  input[type='text'],
  input[type='url'],
  input[type='number'],
  input[type='date'],
  input[type='datetime-local'],
  select,
  textarea {
    width: 100%;
    height: 100%;
    box-sizing: border-box;
    padding: var(--space-1) var(--space-3);
    border: none;
    border-radius: 0;
    background: transparent;
    color: var(--text-primary);
    font: inherit;
  }

  input:focus,
  select:focus,
  textarea:focus {
    outline: none;
  }

  /* ダークテーマでネイティブ dropdown が白背景＋白文字で消えないよう、option を明示配色。
     select 自体はセルに溶け込む透明のまま、開いた候補リストだけテーマ地に載せる。 */
  option {
    background: var(--bg-elevated);
    color: var(--text-primary);
  }

  /* 入力中の文字位置は静的表示と同じ寄せに揃える（編集へ入った瞬間に文字が飛ばない）。
     寄せは .cell-edit の inline 指定を親から受け取る。 */
  .cell-edit input,
  .cell-edit select,
  .cell-edit textarea {
    text-align: inherit;
  }

  /* 数値列はスピナー矢印を隠す（列幅を食う・スプレにない）。寄せは列指定（既定は右）に従う。 */
  input[type='number'] {
    font-variant-numeric: tabular-nums;
    appearance: textfield;
    -moz-appearance: textfield;
  }

  input[type='number']::-webkit-outer-spin-button,
  input[type='number']::-webkit-inner-spin-button {
    -webkit-appearance: none;
    margin: 0;
  }

  /* 複数行セル（編集中）: 折り返し + 内容に応じて行高が伸びる（autogrow が height を実値に）。
     非アクティブの折り返し表示は .cell-view.wrap が担う。 */
  textarea.multiline {
    resize: none;
    line-height: 1.5;
    overflow: hidden;
    white-space: pre-wrap;
    height: auto;
    min-height: 30px;
    background: var(--bg-elevated);
  }

  /* チェックボックス / ラジオも列の寄せに従う（横位置は .cell-edit の inline 指定が決める）。 */
  .cell-edit:has(> input[type='checkbox']),
  .cell-edit:has(> .radio-group) {
    display: flex;
    align-items: center;
  }

  input[type='checkbox'] {
    margin: 0;
  }

  .radio-group {
    display: flex;
    flex-wrap: wrap;
    gap: 2px var(--space-3);
    justify-content: inherit;
    padding: 0 var(--space-2);
  }

  .radio {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    white-space: nowrap;
  }

  .plain {
    display: block;
    padding: var(--space-1) var(--space-3);
    color: var(--text-primary);
  }

  .empty {
    padding: var(--space-6);
    text-align: center;
    color: var(--text-tertiary);
    font-size: var(--text-sm-size);
  }

  /* ── 列表示モードのカスタム右クリックメニュー ── */
  /* 背後クリックを拾う透明バックドロップ。メニュー外クリックで閉じる。 */
  .menu-backdrop {
    position: fixed;
    inset: 0;
    z-index: 50;
    background: transparent;
    border: none;
    padding: 0;
    cursor: default;
  }

  /* 注釈があるセル。角に番号だけ出し、本文はホバー / フォーカスで開く。常に本文を出すと
     表が読めなくなり、押さないと出ない形にすると付いていること自体に気づかれない。 */
  td.annotated {
    position: relative;
  }

  /* 相手の居場所。色相は名前から決まる（--peer-hue）。選択リングと重ならないよう内側に引く。 */
  td.peer-here {
    position: relative;
    box-shadow: inset 0 0 0 2px hsl(var(--peer-hue) 70% 50%);
  }

  /* 45 秒届いていない相手は薄く。落ちたのか、ただ止まっているのかは分からないため消さない。 */
  td.peer-faded {
    box-shadow: inset 0 0 0 2px hsl(var(--peer-hue) 70% 50% / 0.45);
  }

  /* 別のブランチを見ている相手は、同じセルでも中身が違いうる。点線にして区別する。 */
  td.peer-other-branch {
    box-shadow: none;
    outline: 2px dashed hsl(var(--peer-hue) 70% 50%);
    outline-offset: -2px;
  }

  .peer-names {
    position: absolute;
    top: 0;
    left: 0;
    z-index: 1;
    display: flex;
    gap: 2px;
    max-width: 100%;
    overflow: hidden;
  }

  .peer-name {
    padding: 0 4px;
    border-bottom-right-radius: var(--radius-sm, 4px);
    font-size: var(--text-2xs-size, 10px);
    line-height: 1.4;
    white-space: nowrap;
    color: #fff;
    background: hsl(var(--peer-hue) 70% 42%);
  }

  .peer-name.faded {
    opacity: 0.45;
  }

  .peer-name.other-branch {
    color: hsl(var(--peer-hue) 70% 42%);
    background: var(--bg-app);
    outline: 1px dashed hsl(var(--peer-hue) 70% 42%);
    outline-offset: -1px;
  }

  .annot-flag {
    position: absolute;
    top: 0;
    right: 0;
    z-index: 1;
    padding: 0 3px;
    border-bottom-left-radius: var(--radius-sm, 4px);
    background: var(--accent);
    color: var(--bg-app);
    font-size: var(--text-2xs-size, var(--text-sm-size));
    font-weight: 600;
    line-height: 1.5;
    font-variant-numeric: tabular-nums;
    pointer-events: none;
  }

  /* 表示 / 非表示に display を使わない。消すと読み上げからも消え、注釈が付いていることが
     画面を見ない利用者に伝わらなくなる。 */
  .annot-pop {
    position: absolute;
    top: calc(100% - 1px);
    right: 0;
    z-index: 40;
    width: max-content;
    max-width: 320px;
    padding: var(--space-2);
    background: var(--bg-elevated);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-lg, 0 8px 24px rgba(0, 0, 0, 0.28));
    color: var(--text-primary);
    font-size: var(--text-2xs-size, var(--text-sm-size));
    font-weight: 400;
    white-space: pre-wrap;
    text-align: left;
    opacity: 0;
    pointer-events: none;
    transition: opacity var(--dur-fast, 80ms) var(--ease, ease-out);
  }

  td.annotated:hover .annot-pop,
  td.annotated:focus-within .annot-pop {
    opacity: 1;
  }

  .annot-line {
    display: flex;
    gap: var(--space-2);
    margin: 0;
  }

  .annot-line + .annot-line {
    margin-top: var(--space-1);
  }

  .annot-no {
    flex: none;
    color: var(--text-tertiary);
    font-variant-numeric: tabular-nums;
  }

  .annot-edit {
    position: fixed;
    z-index: 51;
    width: 280px;
    padding: var(--space-2);
    background: var(--bg-elevated);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-lg, 0 8px 24px rgba(0, 0, 0, 0.28));
  }

  .annot-input {
    box-sizing: border-box;
    width: 100%;
    padding: var(--space-1) var(--space-2);
    resize: vertical;
    background: var(--bg-app);
    color: var(--text-primary);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-sm, 4px);
    font: inherit;
    font-size: var(--text-sm-size);
  }

  .annot-actions {
    display: flex;
    gap: var(--space-1);
    margin-top: var(--space-2);
  }

  .col-menu {
    position: fixed;
    z-index: 51;
    min-width: 172px;
    margin: 0;
    padding: var(--space-1);
    list-style: none;
    background: var(--bg-elevated);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-lg, 0 8px 24px rgba(0, 0, 0, 0.28));
    font-size: var(--text-sm-size);
  }

  .col-menu-head {
    padding: var(--space-1) var(--space-2);
    color: var(--text-tertiary);
    font-size: var(--text-2xs-size, var(--text-sm-size));
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  /* 2 つ目以降の見出し（寄せ）は罫線で区切り、上のまとまりと混ざらないようにする。 */
  .col-menu-head:not(:first-child) {
    margin-top: var(--space-1);
    padding-top: var(--space-2);
    border-top: 1px solid var(--border);
  }

  .col-menu-item {
    display: flex;
    align-items: center;
    gap: var(--space-1);
    width: 100%;
    padding: var(--space-1) var(--space-2);
    border: none;
    border-radius: var(--radius-sm, 4px);
    background: transparent;
    color: var(--text-primary);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .col-menu-item:hover {
    background: var(--bg-hover);
  }

  .col-menu-item.checked {
    color: var(--accent);
  }

  /* 戻せない操作だけ色を変える（行操作バーの danger と同じ扱い）。 */
  .col-menu-item.danger {
    color: var(--danger, #c0392b);
  }

  .col-menu-item .check {
    display: inline-block;
    width: 1em;
    text-align: center;
  }
</style>
