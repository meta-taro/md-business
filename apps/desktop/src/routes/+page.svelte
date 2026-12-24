<script lang="ts">
  import { untrack, onMount, onDestroy, tick } from 'svelte';
  import { themeController } from '$lib/theme.svelte';
  import BrowserOpenButtons from '$lib/components/BrowserOpenButtons.svelte';
  import { browserPreview } from '$lib/preview/browserPreviewController.svelte';
  import { livePreviewUrl, paneOrigin, sitePartView } from '$lib/preview/livePreview';
  import { previewRenderer } from '$lib/preview/previewRenderer.svelte';
  import type { PreviewResult } from '$lib/preview/previewFactory';
  import type { DocumentEdition, RevisionView } from '@md-business/core';
  import type { TestSpecTsvOrientation } from '@md-business/renderer-pdf';
  import { frontmatterMessage } from '$lib/preview/frontmatterMessage';
  import { pdfExport } from '$lib/preview/pdfExport.svelte';
  import { directPdfName, pdfSaveName, printWithTitle } from '$lib/preview/printTitle';
  import { htmlExport } from '$lib/preview/htmlExportController.svelte';
  import { imageExport } from '$lib/preview/imageExportController.svelte';
  import { previewReady, previewVisible, shouldRenderPreview } from '$lib/preview/previewGate';
  import { resolvePreviewLink } from '$lib/preview/previewLink';
  import { MAX_ZOOM, MIN_ZOOM, formatZoom, matchZoomShortcut } from '$lib/preview/previewZoom';
  import { previewZoom } from '$lib/preview/previewZoomState.svelte';
  import { bookMode } from '$lib/preview/bookModeState.svelte';
  import { attachBookReader, type BookReader } from '$lib/preview/bookReader';
  import type { LemmaMarkLayer } from '$lib/preview/lemmaMarkLayer';
  import { parseLemmaTable } from '$lib/preview/lemmaTable';
  import type { BookInkOptions } from '$lib/preview/bookInk';
  import {
    frameWidth,
    nextViewport,
    needsResetForPrint,
    type ViewportName,
  } from '$lib/preview/viewport';
  import { findHeadingOffset } from '$lib/editor/headingAnchor';
  import { resolveShareJump } from '$lib/workspace/shareJump';
  import { debounce } from '$lib/util/debounce';
  import type {
    CellLink,
    ComputedCounts,
    EnumChoices,
    IdentifiedTsv,
    ReviewIssue,
  } from '@md-business/schema-test-spec-tsv';
  import {
    findExportProfile,
    readExpandRules,
    type ImportBackPlan,
  } from '@md-business/schema-test-spec-tsv';
  import { openUrl } from '@tauri-apps/plugin-opener';
  import { isTsvSource } from '$lib/tsv/detect';
  import { loadGridDoc, saveGridDoc } from '$lib/tsv/gridDoc';
  import { excludedByConditions, type ColumnCondition } from '$lib/tsv/gridColumnFilter';
  import { sortedRowIds, type SortSpec } from '$lib/tsv/gridSort';
  import { checkSheetLinks, type SheetLinkIssue, type SheetReader } from '$lib/tsv/linkCheck';
  import { createSheetCache } from '$lib/tsv/sheetCache';
  import { readSheetEnums } from '$lib/tsv/sheetEnums';
  import { parseRowBlame, type RowBlame } from '$lib/tsv/rowBlame';
  import { compareWithVersion, type SheetComparison } from '$lib/tsv/sheetCompare';
  import { sourceToRender } from '$lib/preview/compareSource';
  import { changedRowPositions, checkSheetReview } from '$lib/tsv/reviewCheck';
  import { countSheetReferences } from '$lib/tsv/sheetCounts';
  import { exportProfileText, readSheetExportProfiles } from '$lib/tsv/sheetExport';
  import { applyImportBack, planSheetImportBack } from '$lib/tsv/sheetImportBack';
  import { appendRows } from '$lib/tsv/gridRows';
  import { planSheetExpansion, type SheetExpansion } from '$lib/tsv/sheetExpand';
  import { shortHash, type GitLogEntry } from '$lib/git/gitStatus';
  import { invoke } from '@tauri-apps/api/core';
  import { git } from '$lib/git/git.svelte';
  import { createPagePresence } from '$lib/presence/pagePresence';
  import { connectDesk } from '$lib/presence/deskBridge';
  import { inkPayloadBudget } from '$lib/presence/deskLine';
  import { tauriDeskBridge } from '$lib/presence/tauriDeskBridge';
  import { documentName, type GitRemote } from '$lib/presence/documentName';
  import { loadRemotes } from '$lib/presence/gitRemotes';
  import { markdownPlace, repoRelativePath, tsvPlace, type GridCell } from '$lib/presence/pageBinding';
  import { lineMarks } from '$lib/presence/lineMarks';
  import { cellMarks } from '$lib/presence/cellMarks';
  import { sourceAfterRemote, tableOfSource } from '$lib/presence/tableSource';
  import type { TableSession } from '$lib/presence/tableSession';
  import type * as Y from 'yjs';
  import TsvGrid from '$lib/tsv/TsvGrid.svelte';
  import DataTreeView from '$lib/data/DataTreeView.svelte';
  import ImageView from '$lib/image/ImageView.svelte';
  import { imageKindLabel, nextFitMode, type ImageFitMode } from '$lib/image/imageView';
  import { replaceChartBlocks } from '$lib/chart/chartBlocks';
  import { CHART_INK } from '$lib/chart/chartInk';
  import { chartMessage } from '$lib/chart/chartMessage';
  import { loadCharts } from '$lib/chart/loadCharts';
  import { replaceDataBlocks } from '$lib/dataBlock/dataBlocks';
  import { dataMessage } from '$lib/dataBlock/dataMessage';
  import { loadDataBlocks } from '$lib/dataBlock/loadData';
  import { inlineImages } from '$lib/image/inlineImages';
  import { replaceFencedBlocks } from '$lib/markdown/fencedBlocks';
  import { loadZumenImages } from '$lib/preview/zumenBlocks';
  import { renderZumenSvg } from '$lib/preview/renderZumen';
  import { loadAbcImages } from '$lib/preview/abcBlocks';
  import { renderAbcSvg } from '$lib/preview/renderAbc';
  import { loadInlineImages, type InlineImageFailure } from '$lib/image/loadInlineImages';
  import { formatSize } from '$lib/components/fileInfo';
  import { isDataFile, readDataDocument } from '$lib/data/dataDocument';
  import { perf } from '$lib/diagnostics/perf.svelte';
  import {
    initHistory,
    pushHistory,
    undo as undoHistory,
    redo as redoHistory,
    historyChars,
    type GridHistory,
  } from '$lib/tsv/gridHistory';
  import { autosave } from '$lib/workspace/autosave.svelte';
  import { browser } from '$app/environment';
  import { workspace } from '$lib/workspace/workspace.svelte';
  import { resolveRelPath } from '$lib/workspace/relPath';
  import { isSitePart } from '$lib/workspace/siteFile';
  import { diffView } from '$lib/git/diffView.svelte';
  import { timelineView } from '$lib/logs/timelineView.svelte';
  import TimelineView from '$lib/components/TimelineView.svelte';
  import TabBar from '$lib/components/TabBar.svelte';
  import DiffView from '$lib/components/DiffView.svelte';
  import SearchBar from '$lib/search/SearchBar.svelte';
  import { search, type SearchTarget } from '$lib/search/search.svelte';
  import { t } from '$lib/i18n/i18n.svelte';
  import { createPreviewSearchBinding } from '$lib/preview/previewSearchBinding';
  import {
    DEFAULT_SPLIT_RATIO,
    ratioFromPointer,
    parseStoredRatio,
    stepRatio,
  } from '$lib/layout/splitRatio';
  import {
    candidateLines,
    extractSearchTokens,
    pickNearestY,
    scrollFraction,
    type EditorFocusInfo,
  } from '$lib/layout/scrollSync';

  // エディタ一式（CodeMirror + 構文解析）は起動時に読むものの中で最も大きい。
  // 静的に読むと、まだ何も開いていない段階でこれを読み終わるまで窓が出ない。
  // 読み始めるのはここ（画面を組み立てる前）だが、待たずに先へ進む点が静的 import と違う。
  const editorComponent = import('$lib/editor/CodeMirrorEditor.svelte').then((m) => m.default);
  // 部屋の選択は最初の描画に要らないので後から読む（起動時の読み込み量に入れない）。
  const roomPicker = import('$lib/presence/RoomPicker.svelte').then((m) => m.default);

  // 中央 = 左右 2 分割（DESIGN §6）。左＝Markdown エディター（CodeMirror 6）、
  // 右＝ビューワー（renderer-pdf の HTML を iframe 隔離）。
  //
  // source は共有 workspace ストアが唯一の真実。左レールで開いたファイルも、
  // ここでの編集も同じ source を指す。ファイル未オープン時は seed テンプレ。
  const source = $derived(workspace.source);
  // debounce 後の値。プレビューはこちらから描画し、タイプ中の再描画連打を抑える。
  let debouncedSource = $state(workspace.source);

  // DESIGN §6.2 既定 200ms。最後の入力から 200ms 静止で 1 回だけプレビューへ反映。
  const pushToPreview = debounce((value: string) => {
    debouncedSource = value;
  }, 200);

  // グリッド編集専用の undo/redo 履歴（正本＝TSV ソース）。エディタは CodeMirror の
  // 独自 undo を使うため、この履歴はグリッドがアクティブなときだけ動かす。
  let gridHistory = $state<GridHistory>(initHistory(workspace.source));

  // ファイルを開いた瞬間（loadSeq 変化）はプレビューへ即反映する。source を untrack して
  // 依存を loadSeq だけに絞り、タイプ中の debounce を壊さない。開き直し・外部再読込では
  // グリッド履歴も新しい内容で作り直す（別ファイルの undo が混ざらないように）。
  $effect(() => {
    workspace.loadSeq;
    const next = untrack(() => workspace.source);
    debouncedSource = next;
    gridHistory = initHistory(next);
    revealHidden = false;
    clearArrangement();
    sheetPreview = false;
  });

  // 編集（source 変化）と設定変更を受けて、デバウンス保存を予約する。実際の発火可否は
  // autosave 側の純ロジックが判定する（既定オン・無効化で予約解除）。
  $effect(() => {
    workspace.source;
    autosave.enabled;
    autosave.schedule();
  });

  function handleEditorChange(value: string): void {
    workspace.setSource(value);
    pushToPreview(value);
  }

  // ── エディター → プレビューのフォーカス追従（scrollSync）──
  // 見出しアンカー方式はデータ駆動スキーマ（本文に見出しが無い）で破綻したので破棄。
  // 代わりに「フォーカス行（カーソル行／スクロール時は先頭可視行）の文言をプレビュー内で
  // 検索し、その位置へ合わせる」。行の値がプレビューにも逐語で現れる（フィールド名・ID 等）
  // 性質を使うため、全スキーマで対応が取れる。行の語がプレビューに無ければ近傍行へ順に
  // フォールバックし、どれも無ければ割合同期へ退避する。
  let lastFocus: EditorFocusInfo | null = null;
  let scrollRaf = 0;
  // プレビューを目標位置へ滑らかに寄せるフォローループの状態。
  let followRaf = 0;
  let scrollTarget = 0;

  // preview 内で token に一致する text node の内容座標 Y を集める（複数ヒットは後で絞る）。
  function findPreviewYs(doc: Document, token: string, limit = 16): number[] {
    // documentElement の getBoundingClientRect().top は -scrollTop なので、これを基準に
    // 引くと一致位置のスクロール込み絶対 Y（内容座標）になる。
    const base = doc.documentElement.getBoundingClientRect().top;
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    const ys: number[] = [];
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const text = node.nodeValue ?? '';
      const idx = text.indexOf(token);
      if (idx < 0) continue;
      const range = doc.createRange();
      range.setStart(node, idx);
      range.setEnd(node, Math.min(idx + token.length, text.length));
      ys.push(range.getBoundingClientRect().top - base);
      if (ys.length >= limit) break;
    }
    return ys;
  }

  function applyPreviewScroll(): void {
    // 本のように読んでいる間は縦に送る先が無い。読む位置は bookReader が持つ。
    if (bookReader) return;
    const info = lastFocus;
    const doc = viewerFrame?.contentDocument;
    const win = viewerFrame?.contentWindow;
    const scroller = doc?.scrollingElement;
    if (!info || !doc || !win || !scroller) return;

    const previewMax = scroller.scrollHeight - scroller.clientHeight;
    if (previewMax <= 0) return;

    // 割合位置＝当たりが無いときのフォールバック、かつ複数ヒットの絞り込み基準。
    const expectedY =
      scrollFraction(info.scrollTop, info.scrollHeight, info.clientHeight) * previewMax;

    const lines = source.split('\n');
    let targetY: number | null = null;
    for (const lineNo of candidateLines(info.focusLine, lines.length)) {
      for (const token of extractSearchTokens(lines[lineNo - 1] ?? '')) {
        const y = pickNearestY(findPreviewYs(doc, token), expectedY);
        if (y !== null) {
          targetY = y;
          break;
        }
      }
      if (targetY !== null) break;
    }

    // フォーカス行の文言をプレビュー上端付近へ（先頭行にフォーカスがある前提・少し余白）。
    const finalY = Math.max(0, Math.min((targetY ?? expectedY) - 8, previewMax));
    followTo(finalY);
  }

  // 目標位置へ即ジャンプすると毎フレーム段差＝「かくかく」する。代わりにイージングで
  // 現在位置から目標へ滑らかに寄せる（にゅーん）。目標はスクロール中に更新され続けるので、
  // ループは常に最新の scrollTarget を追い、追い付いたら止める。iframe は毎フレーム引き直す
  // ので srcdoc 再生成後も破綻しない。
  function followTo(target: number): void {
    scrollTarget = target;
    if (followRaf !== 0) return; // 既に追従中（更新後の目標をそのまま追う）
    const step = (): void => {
      const win = viewerFrame?.contentWindow;
      const scroller = viewerFrame?.contentDocument?.scrollingElement;
      if (!win || !scroller) {
        followRaf = 0;
        return;
      }
      const current = scroller.scrollTop;
      const delta = scrollTarget - current;
      if (Math.abs(delta) < 1) {
        win.scrollTo(0, scrollTarget); // 端数を詰めて停止
        followRaf = 0;
        return;
      }
      win.scrollTo(0, current + delta * 0.18); // 毎フレーム残差の一定割合だけ寄せる
      followRaf = requestAnimationFrame(step);
    };
    followRaf = requestAnimationFrame(step);
  }

  function handleEditorSync(info: EditorFocusInfo): void {
    lastFocus = info;
    // 目標の再計算は 1 フレーム 1 回に間引く（追従アニメーションは followTo が別途回す）。
    if (scrollRaf !== 0) return;
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = 0;
      applyPreviewScroll();
    });
  }

  // 追従グライドを中断する（プレビューをユーザーが操作したとき用）。次のエディター操作で
  // 再び followTo が呼ばれれば追従は再開する＝ドライバはあくまでエディター側。
  function cancelFollow(): void {
    if (followRaf !== 0) {
      cancelAnimationFrame(followRaf);
      followRaf = 0;
    }
  }

  /**
   * プレビュー内のリンクを親側で受ける。
   *
   * iframe をそのまま遷移させると、プレビュー枠の中が指し先で上書きされて
   * 戻る手段が無くなる。押されたものが何かを resolvePreviewLink で決めてから、
   * ブラウザで開く / アプリで開く / 何もしない を親側で選ぶ。
   */
  function handlePreviewLinkClick(event: MouseEvent): void {
    const target = event.target as Element | null;
    // iframe は別レルムなので instanceof は使えない（コンストラクタが別物）。
    if (!target || typeof target.closest !== 'function') return;
    const anchor = target.closest('a[href]');
    if (!anchor) return;
    const link = resolvePreviewLink(anchor.getAttribute('href') ?? '');
    // null は同じ文書の中の移動。既定の動きがそのまま正しいので横取りしない。
    if (link === null) return;
    event.preventDefault();
    if (link.kind === 'blocked') {
      workspace.reportError(t('page.linkNotOpenable', { href: link.href }));
      return;
    }
    if (link.kind === 'external') {
      // webview 内で遷移させない（アプリの画面がリンク先で上書きされる）。
      void openUrl(link.href).catch(() => {
        // Tauri 外（素の vite プレビュー）。何もしない。
      });
      return;
    }
    void openRelativeDocument(link.path);
  }

  // 倍率は iframe の中の文書へ入れる（枠ごと拡大すると、幅が足りずに横へはみ出す）。
  // 文書は描き直すたびに入れ替わるので、読み込みのたびと倍率が変わったときに入れ直す。
  function applyPreviewZoom(): void {
    viewerFrame?.contentDocument?.documentElement.style.setProperty(
      '--preview-zoom',
      String(previewZoom.value),
    );
    bookReader?.refresh(previewZoom.value);
  }

  // 本のように読む画面。文書は編集のたびに組み直されるので、そのたびに付け直す。
  // 読んでいたページは組み直しをまたいで持ち越す（書きながら読み返すとき、毎回 1 ページ目へ戻らない）。
  let bookReader: BookReader | null = null;
  let lastBookPage = 0;

  function syncBookReader(): void {
    lemmaLayer?.detach();
    lemmaLayer = null;
    bookReader?.destroy();
    bookReader = null;
    const doc = viewerFrame?.contentDocument;
    if (!bookMode.value || !doc?.body) return;
    bookReader = attachBookReader(doc, {
      zoom: previewZoom.value,
      initialPage: lastBookPage,
      hint: t('page.bookHint'),
      onPage: (state) => (lastBookPage = state.page),
      ink: bookInkOptions(),
    });
    void attachLemmas(doc, bookReader);
  }

  // 辞典とのつなぎ。フォルダの .md-business/lemmas.json（語 → 見出し語）があれば、本文の語に印を付け、
  // 押された語を .md-business/lemma-picks.jsonl へ 1 行ずつ足す（辞典側がそこから拾う）。
  // 表が無いフォルダでは何もしない。印を付ける処理は core を使うので、表があるときだけ読み込む。
  let lemmaLayer: LemmaMarkLayer | null = null;

  async function attachLemmas(doc: Document, reader: BookReader): Promise<void> {
    const root = workspace.root;
    const docRelPath = workspace.activePath;
    if (root === null || docRelPath === null) return;
    let table: Record<string, string>;
    try {
      const raw = await invoke<string | null>('read_lemmas', { root });
      if (raw === null) return;
      table = parseLemmaTable(raw);
    } catch {
      return;
    }
    if (Object.keys(table).length === 0) return;
    const { attachLemmaMarks } = await import('$lib/preview/lemmaMarkLayer');
    // 読み込みを待つ間に文書が組み直されていたら、古い文書へは付けない。
    if (bookReader !== reader || viewerFrame?.contentDocument !== doc) return;
    lemmaLayer = attachLemmaMarks(doc.body, table, ({ lemma, word }) => {
      const line = JSON.stringify({ lemma, word, from: 'mark', doc: docRelPath, at: new Date().toISOString() });
      void invoke('append_lemma_pick', { root, line }).catch(() => {});
    });
  }

  // 書き込みは文書ごとに、本文の外（フォルダの .md-business/ink/）へ保存する。
  // フォルダを開いていない文書は置き場所が決まらないので、ペンを出さない。
  function bookInkOptions(): BookInkOptions | undefined {
    const root = workspace.root;
    const docRelPath = workspace.activePath;
    if (root === null || docRelPath === null) return undefined;
    return {
      store: {
        load: () => invoke<string | null>('read_ink', { root, docRelPath }),
        save: (content) => invoke<void>('write_ink', { root, docRelPath, content }),
      },
      labels: {
        pen: t('page.inkPen'),
        highlighter: t('page.inkHighlighter'),
        eraser: t('page.inkEraser'),
        keep: t('page.inkKeep'),
        words: t('page.inkWords'),
      },
      // 残すを押したら、ページの線を段落に結び付けて本文の末尾へ書き足す（.md だけで持ち運べるように）。
      // 書き出しは core を使うので、起動時に載せず押したときに読み込む。
      keep: async (pages) => {
        const { keepInk } = await import('$lib/preview/inkKeep');
        const next = keepInk(workspace.source, pages);
        if (next === workspace.source) return;
        workspace.setSource(next);
        debouncedSource = next;
      },
      // 本文に残した注記の英単語を、語の印を押したときと同じ置き場へ 1 語 1 行で足す（辞典側が拾う）。
      sendWords: async () => {
        const { noteWordPicks } = await import('$lib/preview/noteWordPicks');
        const lines = noteWordPicks(workspace.source, docRelPath, new Date().toISOString());
        if (lines.length === 0) {
          workspace.reportError(t('page.inkWordsNone'));
          return;
        }
        try {
          for (const line of lines) await invoke('append_lemma_pick', { root, line });
        } catch (e) {
          workspace.reportError(String(e));
        }
      },
      // 部屋を選んでいれば、書いている線を同じ部屋・文書の相手へ流し、相手の線を重ねる。
      share: presence
        ? {
            sender: presence.ink,
            peerStrokes: (sheet) => presence.peerStrokes(sheet),
            onChange: (listener) => presence.onInk(listener),
          }
        : undefined,
    };
  }

  $effect(() => {
    void bookMode.value;
    syncBookReader();
  });

  $effect(() => {
    void previewZoom.value;
    applyPreviewZoom();
  });

  // iframe ロード時: プレビュー側のユーザースクロールを検知して追従を止めるリスナーを張り、
  // 直近フォーカスへ 1 度だけ位置合わせする。srcdoc 再生成のたびに document が入れ替わり
  // リスナーも一緒に消えるので、毎ロードで張り直す（リーク無し）。
  function onPreviewLoad(): void {
    const win = viewerFrame?.contentWindow;
    if (win) {
      // wheel / タッチ / スクロールバー掴み / スクロール系キー＝ユーザーの操作意図。
      // プログラムの scrollTo はこれらを発火しないので誤検知しない。
      win.addEventListener('wheel', cancelFollow, { passive: true });
      win.addEventListener('touchstart', cancelFollow, { passive: true });
      win.addEventListener('pointerdown', cancelFollow, { passive: true });
      win.addEventListener('keydown', cancelFollow);
      win.addEventListener('click', handlePreviewLinkClick);
    }
    applyPreviewZoom();
    syncBookReader();
    applyPreviewScroll();
    // srcdoc 再生成でハイライト（CSS.highlights）が失われるため、プレビュー検索が開いたまま
    // なら新しいドキュメントへ貼り直す（開いていない／別対象なら refresh は no-op）。
    if (search.open && search.target === 'preview') search.refresh();
    // 図（Mermaid）は本文の組み立てとは別に、出来上がった文書を書き換える形で描く。
    // 本文側を同期のまま保つため。図が無ければ何も読み込まないので待たない。
    const doc = viewerFrame?.contentDocument;
    if (doc) {
      const theme = themeController.value;
      void import('$lib/preview/renderMermaid').then((module) =>
        module.renderMermaidInDocument(doc, { theme }),
      );
    }
  }

  // frontmatter を registry で振り分け、該当スキーマのビューワーで描画する（6 スキーマ
  // 自動判定）。テーマ変更に追従して iframe 内 <html data-theme> も一致させる
  // （別ドキュメントなのでアプリの data-theme は継承されない）。debouncedSource / theme の
  // 変化で即再描画。
  // 描画一式（検証器・文書 CSS・Markdown 組み立て）は起動時には読まず、プレビューを
  // 出す用ができた時点で読む。読み終わるまで preview は null＝まだ描けない状態。
  //
  // 描画が非同期なのは、スキーマごとの検証器を「開いた文書のぶんだけ」読むため。
  // 打つたびに走るので、先に始めた描画が後から返ることがある。世代を数えて、
  // 最後に始めたものの結果だけを採る（古い結果で今の本文を上書きしない）。
  // 本文が指している画像（`![](./領収書.png)`）を読み、描く前に data URL へ置き換える。
  // プレビューは中身を持たない枠なので、相対パスのままでは届かない。
  // 一度読んだものは同じ文書を開いている間だけ覚えておく（打つたびに読み直さない）。
  const imageCache = new Map<string, string>();
  let imageCacheKey = '';
  let inlineUrls = $state<ReadonlyMap<string, string>>(new Map());
  let inlineFailures = $state<InlineImageFailure[]>([]);
  let inlineGeneration = 0;
  $effect(() => {
    const root = workspace.root;
    const relPath = workspace.activePath;
    const source = debouncedSource;
    if (root === null || relPath === null || !shouldRenderPreview(paneState)) {
      inlineUrls = new Map();
      inlineFailures = [];
      return;
    }
    const key = `${root}\n${relPath}`;
    if (key !== imageCacheKey) {
      imageCache.clear();
      imageCacheKey = key;
    }
    const generation = ++inlineGeneration;
    void loadInlineImages(source, relPath, async (path) => {
      const cached = imageCache.get(path);
      if (cached !== undefined) return cached;
      const image = await invoke<{ dataUrl: string }>('read_image', { root, relPath: path });
      imageCache.set(path, image.dataUrl);
      return image.dataUrl;
    }).then((result) => {
      if (generation !== inlineGeneration) return;
      inlineUrls = result.urls;
      inlineFailures = result.failures;
    });
  });

  // 本文の `chart` の囲みは、指した表を読んで図に描き替える。描き替えは本文の段階でやる
  // （出来上がった画面を後から書き替えない）。プレビューも PDF も書き出しも同じ本文を通るので、
  // 画面には出るのに PDF には出ない、が起きない。
  let chartMarkup = $state<ReadonlyMap<string, string>>(new Map());
  let chartGeneration = 0;
  $effect(() => {
    const root = workspace.root;
    const relPath = workspace.activePath;
    const source = debouncedSource;
    const theme = themeController.value;
    if (root === null || relPath === null || !shouldRenderPreview(paneState)) {
      chartMarkup = new Map();
      return;
    }
    const generation = ++chartGeneration;
    void loadCharts(source, {
      docPath: relPath,
      read: (path) => invoke<string>('read_document', { root, relPath: path }),
      describe: (problem) => chartMessage(problem, t),
      ink: CHART_INK[theme],
    }).then((result) => {
      if (generation === chartGeneration) chartMarkup = result;
    });
  });

  // 本文の `data` の囲みも同じく、指した表を読んで Markdown の表に差し替える。
  // 画面は生の HTML を落とすので、中身をそのまま渡す囲みはここでは添えない（書き出し側で添う）。
  let dataMarkup = $state<ReadonlyMap<string, string>>(new Map());
  let dataGeneration = 0;
  $effect(() => {
    const root = workspace.root;
    const relPath = workspace.activePath;
    const source = debouncedSource;
    if (root === null || relPath === null || !shouldRenderPreview(paneState)) {
      dataMarkup = new Map();
      return;
    }
    const generation = ++dataGeneration;
    void loadDataBlocks(source, {
      docPath: relPath,
      read: (path) => invoke<string>('read_document', { root, relPath: path }),
      describe: (problem) => dataMessage(problem, t),
    }).then((result) => {
      if (generation === dataGeneration) dataMarkup = result;
    });
  });

  // 構成図（`zumen`）の囲みも同じ段で図に替える。こちらは指す先が無く、囲みの中身だけで
  // 描けるので、フォルダを開いていなくても描ける。
  let zumenMarkup = $state<ReadonlyMap<string, string>>(new Map());
  let zumenGeneration = 0;
  $effect(() => {
    const source = debouncedSource;
    const theme = themeController.value;
    if (!shouldRenderPreview(paneState)) {
      zumenMarkup = new Map();
      return;
    }
    const generation = ++zumenGeneration;
    void loadZumenImages(source, {
      theme,
      render: renderZumenSvg,
      describe: (message) => t('zumen.failed', { detail: message }),
    }).then((result) => {
      if (generation === zumenGeneration) zumenMarkup = result;
    });
  });

  // 楽譜（`abc`）も同じ。組版の部品は大きいので、囲みが現れたときに初めて読む（renderAbc 側）。
  let abcMarkup = $state<ReadonlyMap<string, string>>(new Map());
  let abcGeneration = 0;
  $effect(() => {
    const source = debouncedSource;
    const theme = themeController.value;
    if (!shouldRenderPreview(paneState)) {
      abcMarkup = new Map();
      return;
    }
    const generation = ++abcGeneration;
    void loadAbcImages(source, {
      theme,
      render: renderAbcSvg,
      describe: (message) => t('abc.failed', { detail: message }),
    }).then((result) => {
      if (generation === abcGeneration) abcMarkup = result;
    });
  });

  // 前の版との突き合わせ。提出様式では直した箇所を赤字にする慣習があり、いまは人が手で塗って
  // いる。塗り忘れた行は「変えていない行」として相手へ渡るので、履歴から導き出して出す。
  // git を叩くので、比べると決めたときだけ読む。
  let compareOn = $state(false);
  let compareCommit = $state('');
  let fileLog = $state<GitLogEntry[]>([]);
  let previousText = $state<string | null>(null);
  let previousLoaded = $state(false);
  let fileLogSeq = 0;
  let previousSeq = 0;

  // 地の文の文書は、前の版との違いを改版の印として本文へ書き込んで描く。印は「印あり」と
  // 同じ経路で出るので、PDF も書き出しもプレビューと同じ絵になる。
  // 読み終わるまでは比べない（出しかけの赤字は嘘になる）。
  const proseCompareWith = $derived(compareOn && previousLoaded && !isTsvSource(debouncedSource) ? previousText : null);
  const proseCompareMessage = $derived(
    compareOn && previousLoaded && !isTsvSource(debouncedSource) && previousText === null ? t('page.compareMissing') : '',
  );

  // 描くのは画像と図と表を埋めた本文。読めたものが 1 つも無ければ元の本文がそのまま返る。
  const previewSource = $derived(
    replaceFencedBlocks(
      replaceFencedBlocks(
        replaceDataBlocks(
          replaceChartBlocks(inlineImages(sourceToRender(debouncedSource, proseCompareWith), inlineUrls), chartMarkup),
          dataMarkup,
        ),
        zumenMarkup,
      ),
      abcMarkup,
    ),
  );

  let preview = $state<PreviewResult | null>(null);
  let previewGeneration = 0;
  // 社内版・提出版。印刷はプレビューをそのまま刷るので、版はプレビューの段階で切り替える。
  let edition = $state<DocumentEdition>('internal');
  // 改版の印を見せるか清書にするか。版とは別の軸で、これもプレビューの段階で切り替える。
  let revisions = $state<RevisionView>('marked');
  // 用紙の縦横。検証シートだけが読む。表は横に長いことが多いので既定は横。
  let orientation = $state<TestSpecTsvOrientation>('landscape');
  $effect(() => {
    const render = previewRenderer.render;
    const source = previewSource;
    const theme = themeController.value;
    const currentEdition = edition;
    const currentRevisions = revisions;
    const currentOrientation = orientation;
    // 組み立て一式は一度読み込むと面を切り替えても残る。残っているだけで組み直しが動くと、
    // 検証グリッドで 1 文字打つたびに誰も見ない HTML を本文全体から組み直すことになる。
    if (render === null || !shouldRenderPreview(paneState)) {
      preview = null;
      return;
    }
    const generation = ++previewGeneration;
    void render(source, {
      theme,
      edition: currentEdition,
      revisions: currentRevisions,
      orientation: currentOrientation,
      fileName: workspace.activePath ?? undefined,
    }).then((result) => {
      if (generation === previewGeneration) preview = result;
    });
  });

  // PDF 出力（DESIGN §6.4）。プレビューの中身と、iframe を印刷する関数を共有コントローラへ
  // 登録し、Top bar の [PDF] から起動する。srcdoc は renderer-pdf の @page CSS を内包するので、
  // どちらの道でも画面と 1:1 の A4 正本になる。
  let viewerFrame = $state<HTMLIFrameElement | undefined>(undefined);
  // プレビュー枠の幅。狭い幅での折り返しを見るための切り替えで、アプリを開き直すと PC に戻る。
  let viewport = $state<ViewportName>('pc');
  onMount(() => {
    pdfExport.register({
      source: () =>
        preview?.ok ? { html: preview.srcdoc, name: directPdfName(preview) } : null,
      print: async () => {
      const win = viewerFrame?.contentWindow;
      if (!win) return;
      // 狭い表示のまま印刷すると、版面が変わっていても出来た PDF を開くまで気づけない。
      // 戻してから印刷し、何が印刷されるのかを画面に出す。
      if (needsResetForPrint(viewport)) {
        viewport = 'pc';
        await tick();
        // 幅を戻した中身が組み直されるまで待つ（枠の幅は次の描画で効く）。
        await new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve(undefined))),
        );
      }
      // 「PDF として保存」の既定名はアプリの外枠の題名から付く。印刷のあいだだけ文書の保存名にする。
      const name = preview?.ok ? pdfSaveName(preview) : '';
      printWithTitle(document, win, name);
      },
    });
    // プレビュー iframe の検索を共通ストアへ登録（getter で現在の iframe を都度取り直す＝
    // srcdoc 再生成で contentDocument が差し替わっても最新へ届く）。
    search.register(
      'preview',
      createPreviewSearchBinding(
        () => viewerFrame,
        search.report,
        (el) => {
          if (!bookReader) return false;
          bookReader.showElement(el);
          return true;
        },
      ),
    );
    // 文書の形は診断タブを開いたときだけ取りに行く（毎編集で数えると計測へ混ざるため）。
    perf.setProbe(() => ({
      rows: tsvDoc?.rows.length ?? 0,
      columns: tsvDoc?.columns.length ?? 0,
      historyChars: historyChars(gridHistory),
      // グリッド全画面ではエディターを畳んでいる＝エディター側の作業は起きていない。
      // 数字を読む側がそこを取り違えないよう、画面の状態も一緒に持ち出す。
      view: { grid: isTsv && tsvDoc !== null, editor: !gridFullscreen },
    }));
  });
  onDestroy(() => {
    presence?.dispose();
    pdfExport.unregister();
    search.unregister('preview');
    bookReader?.destroy();
    if (scrollRaf !== 0) cancelAnimationFrame(scrollRaf);
    if (followRaf !== 0) cancelAnimationFrame(followRaf);
  });
  // カスタム TSV 検証シートは読み取りプレビューでなく編集グリッドで開く。
  // 先頭マジック行で判定し、TSV なら表として見せる分だけをグリッドへ渡す。
  // 行 ID 列と控え行（`#@ hidden`）は読み込みで外し、保存で戻す（gridDoc）。
  // ID を持たない既存ファイルはここで採番され、保存した時点でファイルへ焼かれる。
  // 控えを表に出しているか。戻す操作のための一時的な見せ方なので、ファイルには残さず
  // 開き直しで既定（外す）へ戻す。
  let revealHidden = $state(false);
  // 絞り込みで表から外している行 ID。**外す側**を持つ（残す側で持つと、絞り込み中に
  // 足した行と、直して当たらなくなった行が黙って消える）。ファイルには何も書かないので、
  // 控えと違い開き直しで戻る。
  let filteredIds = $state<ReadonlySet<string>>(new Set());
  // 表から外した行の出どころ。検索・選択セルから外した分（列を持たない）と、列ごとの条件。
  // 条件は置いた時点の値で外す行を決める。値を直すたびに当て直すと、直した行が目の前で消える。
  let adhocIds = $state<ReadonlySet<string>>(new Set());
  let columnConditions = $state<ReadonlyMap<number, ColumnCondition>>(new Map());
  // 並べ替え。並びは押した時点の行 ID で持つ（同じ理由で、直すたびに並べ直さない）。
  let sortSpec = $state<SortSpec | null>(null);
  let sortOrder = $state<readonly string[] | undefined>(undefined);

  // 絞り込みも並べ替えも掛けていない、表に出しうる全行。
  function wholeGridDoc() {
    return loadGridDoc(untrack(() => debouncedSource), { reveal: untrack(() => revealHidden) }).doc;
  }
  function applySort(spec: SortSpec | null): void {
    sortSpec = spec;
    sortOrder = spec === null ? undefined : sortedRowIds(wholeGridDoc(), spec);
  }
  function applyColumnCondition(col: number, condition: ColumnCondition | null): void {
    const next = new Map(columnConditions);
    if (condition === null) next.delete(col);
    else next.set(col, condition);
    columnConditions = next;
    filteredIds = new Set([...adhocIds, ...excludedByConditions(wholeGridDoc(), next)]);
  }
  function addAdhocFilter(excluded: ReadonlySet<string>): void {
    adhocIds = new Set([...adhocIds, ...excluded]);
    filteredIds = new Set([...filteredIds, ...excluded]);
  }
  function clearArrangement(): void {
    adhocIds = new Set();
    columnConditions = new Map();
    filteredIds = new Set();
    sortSpec = null;
    sortOrder = undefined;
  }
  // 検証シートを紙の版面で見ているか。見ているだけでファイルには何も書かないので、
  // 開き直しで既定（表の編集）へ戻す。
  let sheetPreview = $state(false);
  const isTsv = $derived(isTsvSource(debouncedSource));
  // 1 セル確定するたびに本文を組み直し、それをまたここで読み直している。読み直しは
  // 画面へ反映する途中で走るので、測らないと「画面への反映」に紛れて見えない。
  const tsvGrid = $derived(
    isTsv ? perf.measure('parse', () => loadGridDoc(debouncedSource, { reveal: revealHidden, without: filteredIds, order: sortOrder })) : null,
  );
  const tsvDoc = $derived(tsvGrid?.doc ?? null);

  // 居場所: 同じリポの同じ文書を開いている相手を、行・セルの印で見せる。
  // 置き先の無いフォルダ（git でない・remote が無い）では文書に名前が付かず、何も送らない。
  const presence = browser ? createPagePresence(
        (onGateway) => connectDesk(tauriDeskBridge, onGateway),
        Date.now,
        inkPayloadBudget
      ) : null;
  let remotes = $state<GitRemote[]>([]);
  let peerTick = $state(0);
  $effect(() => {
    const root = workspace.root;
    remotes = [];
    if (!root) return;
    let stale = false;
    void loadRemotes(root).then((found) => {
      if (!stale) remotes = found;
    });
    return () => {
      stale = true;
    };
  });
  $effect(() => presence?.onChange(() => peerTick++));
  const presenceDoc = $derived.by(() => {
    const path = workspace.activePath;
    return path ? documentName(remotes, repoRelativePath(git.status.prefix, path)) : null;
  });
  $effect(() => {
    presence?.open(presenceDoc);
  });
  const peers = $derived.by(() => {
    void peerTick;
    return presence?.peers(git.branch ?? '') ?? [];
  });
  // 本文の同時編集: 部屋を選んでいて、Markdown を書ける状態のときだけ写しを分け合う。
  // 文書・部屋・出入口が替わると写しは手放されて onChange が来るので、そこで分け合い直す。
  let coEditText = $state.raw<Y.Text | null>(null);
  $effect(() => {
    void peerTick;
    const path = workspace.activePath;
    const writable = path !== null && /\.md$/i.test(path) && dataDoc === null && !sitePart;
    if (!presence || !writable || presence.room() === null) {
      coEditText = null;
      return;
    }
    // 先に今の文書へ切り替えておく。開いた文書の effect より先に走ると、前の文書の写しを
    // 返されてエディタの本文がそれで上書きされる。
    presence.open(presenceDoc);
    coEditText = untrack(() => presence.shareText(workspace.source));
  });
  // 検証シートの同時編集: 表は行とセルの形のまま分け合う。表・横のエディタ・元に戻す・外の書き込みの
  // どれで本文が変わっても、ここで本文から表を読んで写しへ入れる（入口ごとに送ると漏れる）。
  // 同じ表なら写しは書き換わらないので、相手から戻した本文で呼ばれても送り返さない。
  let coEditTable = $state.raw<{ session: TableSession; columns: string[] } | null>(null);
  $effect(() => {
    void peerTick;
    const path = workspace.activePath;
    const shape = isTsv ? tableOfSource(debouncedSource) : null;
    if (!presence || path === null || !/\.tsv$/i.test(path) || presence.room() === null || shape === null) {
      coEditTable = null;
      return;
    }
    presence.open(presenceDoc);
    const session = presence.shareTable(shape.columns, shape.table);
    session?.edit(shape.table);
    // 同じ写しなら入れ替えない。入れ替えるたびに相手の書き換えの受け口を張り直すことになる。
    if (session === null) coEditTable = null;
    else if (untrack(() => coEditTable?.session) !== session) coEditTable = { session, columns: shape.columns };
  });
  $effect(() => {
    const table = coEditTable;
    if (table === null) return;
    return table.session.onRemote(() => {
      const current = untrack(() => workspace.source);
      const next = sourceAfterRemote(current, table.columns, table.session);
      if (next === current) return;
      workspace.setSource(next);
      debouncedSource = next;
    });
  });
  $effect(() => {
    workspace.coEditing = coEditText !== null || coEditTable !== null;
  });
  const editorPeerMarks = $derived(lineMarks(peers, source.split('\n').length));
  const gridPeerMarks = $derived(
    tsvDoc ? cellMarks(peers, tsvDoc.rowIds, tsvDoc.columns.map((c) => c.name), tsvDoc.rows.length) : [],
  );
  function moveToCell(cell: GridCell): void {
    if (!tsvDoc) return;
    const arranged = filteredIds.size > 0 || sortOrder !== undefined || revealHidden;
    const shape = { rowIds: tsvDoc.rowIds, columns: tsvDoc.columns.map((c) => c.name), rowCount: tsvDoc.rows.length, arranged };
    presence?.moveTo(tsvPlace(git.branch, shape, cell));
  }
  // 検証シート以外へ移ったら下見を畳む。畳まないと、次にシートを開いたとき
  // 表ではなく紙の版面から始まる。
  $effect(() => {
    if (!isTsv) sheetPreview = false;
  });

  // 別シートを指す列（`#@ link`）の照合結果。参照先を読むので同期では出せない。
  // 出るまでの間は空＝「問題なし」ではなく「まだ照合していない」なので、
  // 読めなかったこと自体も警告として linkCheck 側が 1 件返す。
  let linkIssues = $state<SheetLinkIssue[]>([]);
  // 読み終える順序は保証されない。開き直しが速いと古い結果が後から届くので、
  // 投げた順番を持って最後のものだけを採る。
  let linkCheckSeq = 0;

  $effect(() => {
    const doc = tsvDoc;
    const path = workspace.activePath;
    const seq = (linkCheckSeq += 1);

    if (doc === null || path === null) {
      linkIssues = [];
      return;
    }
    void checkSheetLinks(doc, path, readSheet).then((issues) => {
      if (seq === linkCheckSeq) linkIssues = issues;
    });
  });

  // 集計列（`countIn`）の件数。数える相手を読むので、こちらも同期では出せない。
  // 出るまでの間は空だが、空の列は applyComputed が触らない＝古い値が残るだけで、
  // 0 が書き込まれることはない。
  let counts = $state<ComputedCounts>(new Map());
  let countSeq = 0;

  $effect(() => {
    const doc = tsvDoc;
    const path = workspace.activePath;
    const seq = (countSeq += 1);

    if (doc === null || path === null) {
      counts = new Map();
      return;
    }
    void countSheetReferences(doc, path, readSheet).then((counted) => {
      if (seq === countSeq) counts = counted;
    });
  });

  // 選択肢を別シートから引く列（`enum(-> …)`）の選択肢。参照先を読むので同期では出せない。
  // 出るまでの間は空だが、空の列は検査もされない＝参照先を開いていないだけで既存の値が
  // 一斉に赤くなることはない。
  let choices = $state<EnumChoices>(new Map());
  let choiceSeq = 0;

  $effect(() => {
    const doc = tsvDoc;
    const path = workspace.activePath;
    const seq = (choiceSeq += 1);

    if (doc === null || path === null) {
      choices = new Map();
      return;
    }
    void readSheetEnums(doc, path, readSheet).then((read) => {
      if (seq === choiceSeq) choices = read;
    });
  });

  // 行の履歴（git blame）。git を毎回叩くので、出すと決めたときだけ読む。
  // 出していない間は空のまま＝グリッドは何も出さない。
  let blameOn = $state(false);
  let blame = $state<RowBlame>(new Map());
  let blameSeq = 0;

  $effect(() => {
    const on = blameOn;
    const path = workspace.activePath;
    const root = workspace.root;
    const seq = (blameSeq += 1);

    if (!on || path === null || root === null) {
      blame = new Map();
      return;
    }
    // 履歴が無い（未追跡・コミット皆無・git 未導入）ときは空文字列が返る。
    // 取れなかったことと「変更が無い」ことを分けないのは、どちらも出す中身が無いため。
    void invoke<string>('git_blame', { root, relPath: path })
      .then((porcelain) => {
        if (seq === blameSeq) blame = parseRowBlame(porcelain);
      })
      .catch(() => {
        if (seq === blameSeq) blame = new Map();
      });
  });


  // 比べる版の候補は、そのファイルを触ったコミットだけに絞る。フォルダ全体の履歴を並べると
  // このファイルが 1 文字も変わっていない版が大半を占め、選ぶ意味が消える。
  $effect(() => {
    const on = compareOn;
    const path = workspace.activePath;
    const root = workspace.root;
    const seq = (fileLogSeq += 1);

    if (!on || path === null || root === null) {
      fileLog = [];
      return;
    }
    void invoke<GitLogEntry[]>('git_log', { root, relPath: path, limit: 50 })
      .then((entries) => {
        if (seq !== fileLogSeq) return;
        fileLog = entries;
        // 選んでいた版が候補に無ければ（ファイルを開き直した）直近の版へ戻す。
        if (!entries.some((entry) => entry.hash === compareCommit)) {
          compareCommit = entries[0]?.hash ?? '';
        }
      })
      .catch(() => {
        if (seq === fileLogSeq) fileLog = [];
      });
  });

  // 前の版の中身は版を選び直したときだけ読む。1 文字打つたびに git を叩くと打鍵が待たされる。
  $effect(() => {
    const on = compareOn;
    const commit = compareCommit;
    const path = workspace.activePath;
    const root = workspace.root;
    const seq = (previousSeq += 1);

    previousLoaded = false;
    if (!on || path === null || root === null || commit === '') {
      previousText = null;
      return;
    }
    void invoke<string | null>('git_show', { root, relPath: path, commit })
      .then((text) => {
        if (seq !== previousSeq) return;
        previousText = text;
        previousLoaded = true;
      })
      .catch(() => {
        // 取り出せなかったときは「その版に無い」と同じ扱いにする。出す中身が無いのは同じ。
        if (seq !== previousSeq) return;
        previousText = null;
        previousLoaded = true;
      });
  });

  // 読み終わるまでは印を出さない（出しかけの赤字は嘘になる）。
  const comparison = $derived.by<SheetComparison | null>(() => {
    if (!compareOn || !previousLoaded || tsvGrid === null) return null;
    return compareWithVersion(previousText, tsvGrid.doc, tsvGrid);
  });

  const compareMessage = $derived.by(() => {
    const result = comparison;
    if (result === null) return '';
    if (result.issue === 'missing') return t('page.compareMissing');
    if (result.issue === 'unreadable') return t('page.compareUnreadable');
    if (result.issue === 'no-row-id') return t('page.compareNoRowId');
    const cells = result.changed.size;
    const rows = result.added.size;
    const removed = result.removed.length;
    if (cells === 0 && rows === 0 && removed === 0 && result.addedColumns.size === 0) {
      return t('page.compareSame');
    }
    return t('page.compareResult', { cells, rows, removed });
  });

  // 消えた行はいまの表に置き場が無い。件数だけでは何が消えたか確かめられないので中身を添える。
  const removedTitle = $derived.by(() => {
    const rows = comparison?.removed ?? [];
    if (rows.length === 0) return undefined;
    const lines = rows.map((row) => Object.values(row.cells).filter((v) => v !== '').join(' / '));
    return [t('page.compareRemovedTitle'), ...lines].join('\n');
  });

  // 提出様式（`#@ export`）での持ち出し。宣言のあるシートにだけ出す。
  // 提出物は先方の様式に合わせて列を並べ替え、空欄を記号で埋める。いまは提出のたびに
  // 人が貼り付け用を組み直しているので、正本を直したあと作り直し忘れるとずれる。
  const exportProfiles = $derived(tsvDoc === null ? [] : readSheetExportProfiles(tsvDoc));
  let exportName = $state('');
  let gridNotice = $state('');
  let gridNoticeTimer: ReturnType<typeof setTimeout> | null = null;

  // 開く文書が変われば様式ごと入れ替わる。前の文書で選んでいた名前を残さない。
  $effect(() => {
    const names = exportProfiles.map((profile) => profile.name);
    if (!names.includes(exportName)) exportName = names[0] ?? '';
  });

  async function copyExport() {
    const profile = findExportProfile(exportProfiles, exportName);
    if (profile === null) return;
    // 控え（`#@ hidden`）を表に出して確かめている最中でも、提出物には出さない。
    // 表示の都合を持ち出しの都合に持ち込むと、控えたはずの行が相手に渡る。
    const doc = loadGridDoc(debouncedSource).doc;
    try {
      await navigator.clipboard.writeText(exportProfileText(doc, profile));
      showGridNotice(t('page.exportCopied'));
    } catch {
      showGridNotice(t('page.exportFailed'));
    }
  }

  // 提出物を正本へ戻す（`#@ export … key=<列名>` の逆向き）。出す口だけがあると、
  // 先方が提出物の側に書いた結果を人が目で写すことになる。写し漏れは提出物の側にしか
  // 出ないので、手元をいくら見ても見つからない。
  //
  // 読むのと当てるのを 2 段に分ける。当たらなかったキー・書けない列を見てから当てる、
  // という順序を崩さないため。1 段で書き込むと、1 件も当たっていないことに気づけない。
  let importPlan = $state<ImportBackPlan | null>(null);

  // 様式を選び直したら前の計画は別の様式のもの。開く文書が変われば行ごと入れ替わる。
  $effect(() => {
    exportName;
    workspace.activePath;
    importPlan = null;
  });

  async function readImport() {
    const profile = findExportProfile(exportProfiles, exportName);
    const grid = tsvGrid;
    if (profile === null || grid === null) return;
    let text: string;
    try {
      text = await navigator.clipboard.readText();
    } catch {
      showGridNotice(t('page.importFailed'));
      return;
    }
    // 当てる先は画面に出ている表。計画の行番号をそのまま使えるようにする。
    const plan = planSheetImportBack(grid.doc, profile, text);
    importPlan = plan.changes.length > 0 ? plan : null;
    showGridNotice(importMessage(plan), 8000);
  }

  function runImport() {
    const grid = tsvGrid;
    const plan = importPlan;
    if (grid === null || plan === null) return;
    const next = applyImportBack(grid.doc, plan.changes);
    if (next !== grid.doc) handleGridChange(next, 'importBack');
    importPlan = null;
    showGridNotice(t('page.importApplied', { count: plan.changes.length }));
  }

  /**
   * 取り込みの計画を 1 行にまとめる。
   *
   * 当たらなかった側（正本に無いキー・貼り付けに無い列・書けない列）は、戻せる件数と必ず
   * 並べて出す。0 件とだけ出すと「もう全部入っている」と読めてしまい、キーが 1 つも当たって
   * いないことに気づけない。
   */
  function importMessage(plan: ImportBackPlan): string {
    if (plan.rejected === 'no-key') return t('page.importNoKey');
    if (plan.rejected === 'folded-newline') return t('page.importFolded');
    if (plan.rejected === 'no-key-column') return t('page.importNoKeyColumn');

    const notes = [
      plan.changes.length > 0
        ? t('page.importChanges', { count: plan.changes.length })
        : t('page.importNone'),
    ];
    if (plan.unknownKeys.length > 0) {
      notes.push(t('page.importUnknown', { keys: plan.unknownKeys.join(', ') }));
    }
    if (plan.duplicateKeys.length > 0) {
      notes.push(t('page.importDuplicate', { keys: plan.duplicateKeys.join(', ') }));
    }
    if (plan.missingColumns.length > 0) {
      notes.push(t('page.importMissing', { columns: plan.missingColumns.join(', ') }));
    }
    if (plan.lockedColumns.length > 0) {
      notes.push(t('page.importLocked', { columns: plan.lockedColumns.join(', ') }));
    }
    if (plan.skipped > 0) notes.push(t('page.importSkipped', { count: plan.skipped }));
    return notes.join(' / ');
  }

  // 押しても画面が変わらない操作があるので、結果を少しの間だけ添える。読む字数で消える
  // までを変える（何も足さなかったのと、マスタが読めなかったのとでは読む長さが違う）。
  function showGridNotice(message: string, hold = 2500) {
    gridNotice = message;
    if (gridNoticeTimer !== null) clearTimeout(gridNoticeTimer);
    gridNoticeTimer = setTimeout(() => (gridNotice = ''), hold);
  }

  /** 参照先 1 ファイルを読む。読めないもの（未オープン・別形式）は null で返す。 */
  async function readSheetFile(relPath: string): Promise<string | null> {
    const root = workspace.root;
    if (root === null) return null;
    try {
      return await invoke<string>('read_document', { root, relPath });
    } catch {
      return null;
    }
  }

  // 下の 3 つの照合はどれも開いている文書を見て動くので、1 文字打つたびに走る。読む相手は
  // ヘッダだけで決まっていて行の中身とは関係がないのに、そのたび同じファイルを読み直していた。
  // 参照先がネットワーク越しにあると 1 回が数百 ms かかり、打鍵のたびに待たされる。
  const sheetCache = createSheetCache(readSheetFile);
  const readSheet: SheetReader = (relPath) => sheetCache.read(relPath);

  // 開くフォルダが変われば相手ごと入れ替わる。控えを持ち越さない。
  $effect(() => {
    workspace.root;
    sheetCache.clear();
  });

  // 共通観点マスタからの展開（`#@ expand`）。宣言のあるシートにだけ出す。
  // 権限・文字数上限・タブ移動順のような観点は、どの機能でもほぼ同じことを確かめる。
  // シートごとに書き写すと、写し漏れは「その行が無い」形でしか出ない。無い行は見ても
  // 気づけないので、シートを見直しても見つからない。
  const expandRules = $derived(
    tsvDoc === null
      ? []
      : readExpandRules(
          tsvDoc.directives,
          tsvDoc.columns.map((column) => column.name),
        ),
  );

  async function runExpand() {
    const grid = tsvGrid;
    if (grid === null || expandRules.length === 0) return;
    // 控え（`#@ hidden`）にした行も「既にある」に数える。表から外しただけの観点をもう一度
    // 足すと、外した本人にしか見分けられない重複ができる。
    const whole = loadGridDoc(debouncedSource, { reveal: true }).doc;
    const expansions = await planSheetExpansion(whole, workspace.activePath, readSheet);
    const rows = expansions.flatMap((expansion) => expansion.rows);
    // 足すのは表に出ている doc の側。控えを戻すのは handleGridChange がやる。
    if (rows.length > 0) handleGridChange(appendRows(grid.doc, rows), 'expand');
    showGridNotice(expandMessage(expansions, rows.length), 8000);
  }

  /**
   * 展開の結果を 1 行にまとめる。
   *
   * 足せなかった理由（マスタが読めない・列が無い）は、足した数と必ず並べて出す。0 行と
   * だけ出すと「もう全部ある」と読めてしまい、宣言が効いていないことに気づけない。
   */
  function expandMessage(expansions: readonly SheetExpansion[], added: number): string {
    const notes = [added > 0 ? t('page.expandAdded', { count: added }) : t('page.expandNone')];
    for (const expansion of expansions) {
      if (!expansion.found) {
        notes.push(t('page.expandUnread', { path: expansion.path }));
      } else if (expansion.missingColumns.length > 0) {
        notes.push(t('page.expandMissing', { columns: expansion.missingColumns.join(', ') }));
      }
      if (expansion.orphans.length > 0) {
        notes.push(t('page.expandOrphans', { keys: expansion.orphans.join(', ') }));
      }
    }
    return notes.join(' / ');
  }

  /**
   * 基準版の 1 ファイルを読むときの鍵の区切り。
   *
   * 版が決まれば中身は変わらないので控えられるが、版は選び直せるので鍵に版を含める。
   * 表に出ない制御文字なので、コミットにもパスにも入り得ない。
   */
  const BASELINE_KEY = '\u001f';

  const baselineCache = createSheetCache(async (key) => {
    const root = workspace.root;
    const at = key.indexOf(BASELINE_KEY);
    if (root === null || at < 0) return null;
    try {
      return await invoke<string | null>('git_show', {
        root,
        relPath: key.slice(at + 1),
        commit: key.slice(0, at),
      });
    } catch {
      // その版に無い（後から足したファイル）のと同じ扱いにする。比べる相手が無いのは同じ。
      return null;
    }
  });

  // 指摘の往復（`#@ review`）の裏取り。指し先のいまの中身と基準版を読むので同期では出せない。
  // 比べる版を選んでいない間は裏取りをしない＝反映済みかどうかを言わない。
  // 確かめずに通したのか確かめたうえで通ったのかが見分けられなくなるが、それでも
  // 確かめていないものを赤くするよりましで、赤が普通になると本物の指摘が埋もれる。
  let reviewIssues = $state<ReviewIssue[]>([]);
  let reviewSeq = 0;

  $effect(() => {
    const grid = tsvGrid;
    const path = workspace.activePath;
    const commit = compareOn && previousLoaded ? compareCommit : '';
    const compared = comparison;
    const seq = (reviewSeq += 1);

    if (grid === null) {
      reviewIssues = [];
      return;
    }

    void checkSheetReview({
      // 同じシートの中を指した行は、開いている側で既に突き合わせてある結果を使う。
      self: { doc: grid.doc, changedRows: changedRowPositions(compared, grid.doc.rowIds) },
      activePath: path,
      read: readSheet,
      readBaseline:
        commit === '' ? null : (relPath) => baselineCache.read(commit + BASELINE_KEY + relPath),
    }).then((issues) => {
      if (seq === reviewSeq) reviewIssues = issues;
    });
  });

  // 開くフォルダが変われば履歴ごと入れ替わる。控えを持ち越さない。
  $effect(() => {
    workspace.root;
    baselineCache.clear();
  });

  // 参考データ（.json / .xml）は正本ではなく、隣に置いてある資料として読むだけ。
  // 判定は開いているファイルの拡張子だけで行う（中身を覗いて形式を当てにいかない）。
  // 編集させない＝本文が変わらない＝自動保存も動かない、という順で「表示のみ」を担保する。
  const dataPath = $derived(isDataFile(workspace.activePath) ? workspace.activePath : null);
  const dataDoc = $derived(dataPath === null ? null : readDataDocument(dataPath, debouncedSource));

  // 画像は文書ではないので本文を持たない。開いている間は編集も書き出しも起きない
  // （プレビューを出さない＝[PDF] / [HTML] / [画像] の活性条件が立たない）。
  // サイトの部品（.html / .css / .js など）は、web を名乗るフォルダでだけ一覧に出る。
  // 中身は文書ではないので、ここで組み立て直さず、そのまま見せて読むだけにする
  // （左のエディターも読み取り専用＝本文が変わらない＝自動保存も動かない）。
  const sitePart = $derived(workspace.activePath !== null && isSitePart(workspace.activePath));

  const openImage = $derived(workspace.image);
  const imageKind = $derived(openImage === null ? '' : imageKindLabel(openImage.mime));
  let imageFit = $state<ImageFitMode>('fit');
  let imageNatural = $state<{ width: number; height: number } | null>(null);
  // 別の画像へ移ったら見せ方と実寸を捨てる。前の画像の設定と数字が、大きさの違う
  // 次の画像にそのまま効く／そのまま出るのを防ぐ。
  $effect(() => {
    openImage?.relPath;
    imageFit = 'fit';
    imageNatural = null;
  });

  // 右ペインがいま何を出しているか。マークアップの分岐（時系列 → 差分 → 参考データ
  // → 画像 → 検証グリッド → プレビュー）と同じ条件で持つ。
  const paneState = $derived({
    timeline: timelineView.active,
    diff: diffView.active,
    data: dataDoc !== null,
    grid: isTsv && tsvDoc !== null && !sheetPreview,
    image: openImage !== null,
  });

  // ビューワーを出しているときだけ [PDF] を活性化する。検証シートの編集グリッドは
  // 印刷対象の iframe を持たないため対象外で、下見に切り替えると対象になる。
  //
  // 組み上がり（preview.ok）を確かめるのは、プレビューを出しているときだけにする。
  // preview は本文全体を HTML へ組み直す導出値なので、出していないときに読むと
  // 捨てるためだけの組み直しが 1 セル確定ごとに走る（2,000 行で 170ms）。
  // プレビューを出す面になった時点で描画一式を読み込む。グリッドや差分で開いた起動では
  // 読まない。
  $effect(() => {
    if (previewVisible(paneState)) previewRenderer.load();
  });

  $effect(() => {
    const ready = previewReady(paneState, () => preview?.ok === true);
    pdfExport.setReady(ready);
    // HTML 書き出しも同じ条件。プレビューに出せないものは書き出す中身が無い。
    htmlExport.setReady(ready);
    // 画像も同じ中身を撮るので条件は同じ。
    imageExport.setReady(ready);
  });

  // 書き出しも画面で表示中の版・印の見せ方で組む。
  $effect(() => {
    htmlExport.edition = edition;
    imageExport.edition = edition;
    htmlExport.revisions = revisions;
    imageExport.revisions = revisions;
    htmlExport.orientation = orientation;
    imageExport.orientation = orientation;
    htmlExport.compareWith = proseCompareWith;
    imageExport.compareWith = proseCompareWith;
  });

  // グリッド編集 → 正本ソースへ書き戻し、エディターと即同期する。
  // debouncedSource も即更新して doc を再導出し、グリッドを遅延なく反映する。
  // 併せて確定スナップショットを履歴へ積む（Ctrl+Z / Ctrl+Y で戻せるように）。
  // 控え行は編集中の doc に載っていないので、読み込み時に外したものをここで戻す。
  // 区間ごとに時間を測るのは、1 セル確定するたびにファイル全文を組み直しており、
  // どこで時間を使っているかが分からないと直す場所が決まらないため（診断タブに出る）。
  function handleGridChange(next: IdentifiedTsv, edit?: string): void {
    perf.startEdit();
    const text = perf.measure('serialize', () =>
      saveGridDoc(
        next,
        untrack(() => tsvGrid ?? { hidden: [] }),
        untrack(() => workspace.source),
      ),
    );
    perf.measure('history', () => {
      gridHistory = pushHistory(gridHistory, text, { key: edit });
    });
    workspace.setSource(text);
    debouncedSource = text;
    perf.finishEdit();
  }

  // 履歴の present をグリッド／正本へ反映する（undo・redo 共通のグルー）。
  function applyGridSource(text: string): void {
    workspace.setSource(text);
    debouncedSource = text;
  }

  // グリッドの Ctrl+Z。1 手戻せるなら戻し、正本と表示を同期する。
  function handleGridUndo(): void {
    const next = undoHistory(gridHistory);
    if (next === gridHistory) return;
    gridHistory = next;
    applyGridSource(next.present);
  }

  // グリッドの Ctrl+Y / Ctrl+Shift+Z。undo を取り消す。
  function handleGridRedo(): void {
    const next = redoHistory(gridHistory);
    if (next === gridHistory) return;
    gridHistory = next;
    applyGridSource(next.present);
  }

  /**
   * 別のファイルを開いた直後に、グリッドへ渡す移動先。
   *
   * グリッドは同じ部品のまま doc だけ差し替わるので、「行け」という合図が要る。
   * 同じ行を続けて指されても動くよう、連番を添える。
   */
  let gridJump = $state<{ column: string; value: string; seq: number } | null>(null);
  let gridJumpSeq = 0;

  /** 同じく、エディターへ渡すカーソル位置（別ファイルの見出しを指されたとき）。 */
  let editorCaret = $state<{ offset: number; seq: number } | null>(null);
  let editorCaretSeq = 0;

  // グリッドのセルに書いたリンクを開く。追える種類の判定は gridLink 側に集めてあり、
  // 押せる見た目とここの分岐は同じ集合を見る（見た目と挙動をずらさないため）。
  /**
   * 相対の指し先を、いま開いているファイルからの相対として開く。開けたら true。
   * グリッドのセルリンクとプレビューのリンクで導線を 1 本にする（開き方が
   * 場所ごとに違うと、開けなかったときの理由も場所ごとに変わってしまう）。
   */
  async function openRelativeDocument(path: string): Promise<boolean> {
    // リンクは書いた人が見ているファイルからの相対。開く側はルートからの相対を取る。
    const relPath = resolveRelPath(workspace.activePath, path);
    if (relPath === null) {
      workspace.reportError(t('page.linkOutsideFolder', { path }));
      return false;
    }
    // 開く導線は FileTree と同じ（差分表示を畳んでから開く。未保存分は自動保存が持つ）。
    diffView.reset();
    await workspace.select(relPath);
    // 読めなければ activePath は変わらない。理由は workspace.error に出ている。
    return workspace.activePath === relPath;
  }

  async function handleFollowLink(link: CellLink): Promise<void> {
    if (link.kind === 'external') {
      try {
        // webview 内で遷移させない（アプリの画面がリンク先で上書きされる）。
        await openUrl(link.href);
      } catch {
        // Tauri 外（素の vite プレビュー）。何もしない。
      }
      return;
    }
    // パスの無い形は同じシートの中の移動。グリッドが自分で持つのでここへは来ない。
    const path = link.path;
    if (path === null) return;

    if (!(await openRelativeDocument(path))) return;
    if (link.kind === 'row') {
      gridJump = { column: link.column, value: link.value, seq: (gridJumpSeq += 1) };
      return;
    }
    if (link.kind !== 'heading') return;
    // 見出しは開いた本文から引く。無ければ、開いたことと見つからなかったことを分けて伝える
    // （黙って先頭に居ると、指し先が消えたのか元から先頭なのか分からない）。
    const offset = findHeadingOffset(workspace.source, link.heading);
    if (offset === null) {
      workspace.reportError(t('page.linkHeadingMissing', { heading: link.heading }));
      return;
    }
    editorCaret = { offset, seq: (editorCaretSeq += 1) };
  }

  // 共有リンクが行を指していたら、開いた文書の中でそこへ移る。
  // 検証シートかどうかは開いた直後の本文で判定する（debounce 前の判定は前の文書のまま）。
  $effect(() => {
    const request = workspace.shareJump;
    if (request === null) return;
    untrack(() => {
      workspace.shareJump = null;
      const text = workspace.source;
      const jump = resolveShareJump(text, isTsvSource(text), request);
      if (jump === null) return;
      if (jump.kind === 'row') {
        gridJump = { column: jump.column, value: jump.value, seq: (gridJumpSeq += 1) };
      } else if (jump.kind === 'caret') {
        editorCaret = { offset: jump.offset, seq: (editorCaretSeq += 1) };
      } else {
        workspace.reportError(t('page.shareLineMissing', { line: jump.line }));
      }
    });
  });

  // ── 検証グリッドの全画面 ──
  // 検証中はエディター/プレビュー分割が邪魔なので、分割を畳んでグリッドを全幅にする。
  // 全画面は TSV グリッド表示中のみ意味を持ち、条件を外れれば自動で分割へ戻る（DESIGN §5.8/§6）。
  let gridFullscreen = $state(false);

  function toggleGridFullscreen(): void {
    gridFullscreen = !gridFullscreen;
  }

  // ── 出している最中の待ち受けを、この面にそのまま映す ──
  // web モードで出している間だけ。業務文書はこれまでどおりアプリの中で組んだものを出す
  // （本文の HTML は落としてあるので、ここで待ち受けを指すと出方が変わってしまう）。
  // 待ち受けは書き換えのたびに中身を入れ替えるので、作っている最中の様子がそのまま流れる。
  const liveUrl = $derived(
    livePreviewUrl({
      base: browserPreview.serving?.url ?? null,
      web: browserPreview.servingWeb,
      relPath: workspace.activePath,
    }),
  );
  const previewOrigin = $derived(paneOrigin(liveUrl, browserPreview.declaredDev));
  const sitePane = $derived(
    sitePartView({
      liveUrl,
      devServer: browserPreview.declaredDev,
      devAnswering: browserPreview.devAnswering,
      declaredWeb: browserPreview.declaredWeb,
    }),
  );
  /** 映しているか。映していれば、面の広さを変える口を出す。 */
  const siteShowing = $derived(sitePane.kind === 'dev' || sitePane.kind === 'live');

  // 待ち受けを映している間はエージェントの手元を見ている時間が長い。分割を畳んで
  // 見る面だけにできるようにする（指示は別の窓から出すので、こちらは見えていればよい）。
  let previewFullscreen = $state(false);

  // プレビュー iframe を検索対象にできる状態か（TSV グリッド／差分表示中は iframe が無い）。
  // 待ち受けを映している間は外せない（別の出どころなので、こちらから中の字を探せない）。
  const previewSearchable = $derived(
    liveUrl === null && previewReady(paneState, () => preview?.ok === true),
  );

  // Ctrl+F の行き先。検証シートを出しているならその表、プレビューが組み上がっていれば
  // プレビュー、どちらでもなければエディター。
  const searchTarget = $derived<SearchTarget>(
    paneState.grid ? 'grid' : previewSearchable ? 'preview' : 'editor',
  );

  // Escape で全画面を抜ける。ただしセル編集中（入力にフォーカス）の Escape は入力側へ譲る。
  // また Ctrl/Cmd+F は、エディター（CodeMirror が自前で処理）／プレビュー iframe（自前で
  // postMessage）以外の親フォーカス時のフォールバックとして共通 SearchBar を開く。
  function onWindowKey(event: KeyboardEvent): void {
    // 倍率のキーは組み上げたプレビューが出ているときだけ受ける。それ以外で止めると、
    // 入力欄の Ctrl+- などを意味もなく奪う。
    const zoom = previewSearchable ? matchZoomShortcut(event) : null;
    if (zoom !== null) {
      event.preventDefault();
      previewZoom.apply(zoom);
      return;
    }
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey) {
      if ((event.key || '').toLowerCase() === 'f') {
        // エディターにフォーカスがあれば CodeMirror 側が既に openFor('editor') 済み＝二重で開かない。
        const el = event.target as HTMLElement | null;
        if (el?.closest?.('.cm-editor')) return;
        event.preventDefault();
        search.openFor(searchTarget);
        return;
      }
    }
    if (event.key !== 'Escape' || (!gridFullscreen && !previewFullscreen)) return;
    const tag = (event.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    gridFullscreen = false;
    previewFullscreen = false;
  }

  // ── 中央ディバイダ（左右幅比のドラッグ調整 + 50/50 リセット・DESIGN §6）──
  // 左ペイン占有率 0〜1。localStorage から復元し、変更のたびに永続化する。
  const SPLIT_STORAGE_KEY = 'md-business:desktop:split-ratio';
  const DIVIDER_W = 6; // px。CSS の .divider 幅と一致させる。
  const KEY_STEP_PX = 24; // 矢印キー 1 回の移動量（px 相当）。

  let splitRatio = $state(
    browser ? parseStoredRatio(localStorage.getItem(SPLIT_STORAGE_KEY)) : DEFAULT_SPLIT_RATIO,
  );
  let splitEl = $state<HTMLDivElement>();
  let dragging = $state(false);

  // grid-template-columns 文字列。カスタムプロパティ経由で渡し、狭幅時は
  // メディアクエリ側の縦積みで上書きできるようにする（インライン直書きしない）。
  function dividerColumns(ratio: number): string {
    return `${ratio}fr ${DIVIDER_W}px ${1 - ratio}fr`;
  }

  function persistRatio(): void {
    if (browser) localStorage.setItem(SPLIT_STORAGE_KEY, String(splitRatio));
  }

  function startDrag(event: PointerEvent): void {
    if (!splitEl) return;
    dragging = true;
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    event.preventDefault();
  }

  function onDrag(event: PointerEvent): void {
    if (!dragging || !splitEl) return;
    const rect = splitEl.getBoundingClientRect();
    splitRatio = ratioFromPointer(event.clientX, rect.left, rect.width);
  }

  function endDrag(event: PointerEvent): void {
    if (!dragging) return;
    dragging = false;
    const el = event.currentTarget as HTMLElement;
    if (el.hasPointerCapture(event.pointerId)) el.releasePointerCapture(event.pointerId);
    persistRatio();
  }

  function resetSplit(): void {
    splitRatio = DEFAULT_SPLIT_RATIO;
    persistRatio();
  }

  function onDividerKey(event: KeyboardEvent): void {
    if (!splitEl) return;
    const width = splitEl.getBoundingClientRect().width;
    switch (event.key) {
      case 'ArrowLeft':
        splitRatio = stepRatio(splitRatio, -1, width, KEY_STEP_PX);
        break;
      case 'ArrowRight':
        splitRatio = stepRatio(splitRatio, 1, width, KEY_STEP_PX);
        break;
      case 'Home':
      case 'Enter':
        resetSplit();
        break;
      default:
        return;
    }
    persistRatio();
    event.preventDefault();
  }
</script>

<svelte:window onkeydown={onWindowKey} />

<div class="page-root">
<TabBar />
{#if workspace.externalConflict}
  <!-- 開いているファイルが外部（AI/CLI/他エディタ）で変更されたが、未保存編集があるため
       自動再読込しない。どちらを採るかはユーザーが選ぶ。 -->
  <div class="conflict-bar" role="alert">
    <span class="conflict-msg">
      {t('page.conflictChanged')}（<code>{workspace.externalConflict.relPath}</code>）
    </span>
    <span class="conflict-actions">
      <button type="button" class="conflict-btn danger" onclick={() => workspace.reloadConflict()}>
        {t('page.conflictReload')}
      </button>
      <button type="button" class="conflict-btn" onclick={() => workspace.dismissConflict()}>
        {t('page.conflictKeep')}
      </button>
    </span>
  </div>
{/if}

<div
  class="split"
  class:dragging
  class:grid-full={paneState.grid && gridFullscreen && !diffView.active && !timelineView.active}
  class:image-full={openImage !== null && !diffView.active && !timelineView.active}
  class:preview-full={previewFullscreen && !diffView.active && !timelineView.active}
  bind:this={splitEl}
  style="--split-cols: {dividerColumns(splitRatio)}"
>
  <section class="pane editor" aria-label={t('page.editorPaneLabel')}>
    <div class="pane-head">
      {t('page.editorHead')}
      {#if presence}
        {#await roomPicker then RoomPicker}<RoomPicker {presence} tick={peerTick} />{/await}
      {/if}
    </div>
    <!-- 読み終わるまでは枠だけ置く。ここで高さを持たせないと、届いた瞬間に
         右のプレビューごと位置がずれる。 -->
    {#await editorComponent}
      <div class="editor-loading"></div>
    {:then Editor}
      <Editor
        value={source}
        onChange={handleEditorChange}
        onSync={handleEditorSync}
        readOnly={dataDoc !== null || sitePart}
        caret={editorCaret}
        onCursor={(line) => presence?.moveTo(markdownPlace(git.branch, line))}
        peerMarks={editorPeerMarks}
        coEdit={coEditText}
      />
    {/await}
    <SearchBar pane="editor" />
  </section>

  <!-- ドラッグで幅調整・ダブルクリック / Home / Enter で 50/50・矢印キーで微調整 -->
  <!-- WAI-ARIA "Window Splitter" は role="separator" + tabindex + キーボード操作が正規の
       対話パターン。svelte-check は separator を非対話と見なすため、当該2規則のみ抑制する。 -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div
    class="divider"
    role="separator"
    aria-orientation="vertical"
    aria-label={t('page.dividerLabel')}
    aria-valuenow={Math.round(splitRatio * 100)}
    aria-valuemin={0}
    aria-valuemax={100}
    tabindex="0"
    onpointerdown={startDrag}
    onpointermove={onDrag}
    onpointerup={endDrag}
    ondblclick={resetSplit}
    onkeydown={onDividerKey}
  ></div>

  <section class="pane preview" aria-label={t('page.previewPaneLabel')}>
    <SearchBar pane="preview" />
    <SearchBar pane="grid" />
    {#if timelineView.active}
      <!-- 時系列。開いている文書とは無関係に、フォルダの中のログを混ぜて出す面。
           ほかの分岐より先に見るのは、文書を開いたまま調べられるようにするため。 -->
      <TimelineView root={workspace.root ?? ''} />
    {:else if diffView.active}
      <!-- 変更ファイルをソース管理パネルでクリックした間だけ差分表示に切り替える。
           「プレビューに戻る」or 別ファイルを通常オープンで解除される。 -->
      <div class="pane-head">{t('page.diffHead')}</div>
      <DiffView />
    {:else if dataDoc}
      <!-- 参考データ（.json / .xml）。正本ではないので読むだけ＝左のエディターも読み取り専用。 -->
      <div class="pane-head data-head">
        <span>{t('page.dataHead')}</span>
        {#if dataDoc.format}<span class="chip fmt">{dataDoc.format}</span>{/if}
        <span class="chip">{t('data.readOnly')}</span>
      </div>
      <DataTreeView doc={dataDoc} />
    {:else if openImage}
      <!-- 画像。読むだけで、書き戻す先も、書き出す中身も無い。 -->
      <div class="pane-head image-head">
        <span>{t('imageView.head')}</span>
        {#if imageKind !== ''}<span class="chip fmt">{imageKind}</span>{/if}
        <span class="chip">{formatSize(openImage.byteSize)}</span>
        {#if imageNatural}
          <span class="chip">{imageNatural.width} × {imageNatural.height}</span>
        {/if}
        <span class="chip">{t('imageView.readOnly')}</span>
        <button
          type="button"
          class="head-btn"
          onclick={() => (imageFit = nextFitMode(imageFit))}
          aria-pressed={imageFit === 'actual'}
          title={imageFit === 'fit' ? t('imageView.actualTitle') : t('imageView.fitTitle')}
        >
          {imageFit === 'fit' ? t('imageView.actual') : t('imageView.fit')}
        </button>
      </div>
      <ImageView
        image={openImage}
        fit={imageFit}
        onMeasure={(size) => (imageNatural = size)}
      />
    {:else if sitePart}
      <!-- サイトの部品。ここで組み直すと、ブラウザが出すものと別物になるので、
           出している待ち受けをそのまま映す。立っていなければ、立てる口をこの面に出す。
           断り書きだけを出すと、見る手立てが別の窓しか無いように読める。
           プロジェクトが自分で待ち受けを持っているなら、そちらを映す。組み上げ方が
           こちらには分からないので、手元で組み直したものを代わりに出さない。 -->
      <div class="pane-head site-head">
        <span>{sitePane.kind === 'dev' || sitePane.kind === 'dev-down'
            ? t('site.devHead')
            : t('site.head')}</span>
        {#if !siteShowing}
          <span class="chip">{t('site.readOnly')}</span>
        {/if}
        {#if sitePane.kind === 'dev'}
          <span class="site-url">{sitePane.url}</span>
        {:else if sitePane.kind !== 'dev-down'}
          <!-- 自前の待ち受けがあるフォルダでは、こちらから別の待ち受けを立てない。
               同じフォルダから中身の違うものが 2 つ出ると、どちらが本当か分からなくなる。 -->
          <BrowserOpenButtons root={workspace.root} />
        {/if}
        {#if siteShowing}
          <button
            type="button"
            class="head-btn"
            onclick={() => (viewport = nextViewport(viewport))}
            aria-pressed={viewport === 'phone'}
            title={viewport === 'pc' ? t('page.viewportPhoneTitle') : t('page.viewportPcTitle')}
          >
            {viewport === 'pc' ? t('page.viewportPhoneBtn') : t('page.viewportPcBtn')}
          </button>
          <button
            type="button"
            class="head-btn"
            onclick={() => (previewFullscreen = !previewFullscreen)}
            aria-pressed={previewFullscreen}
            title={previewFullscreen
              ? t('page.previewRestoreTitle')
              : t('page.previewFullscreenTitle')}
          >
            {previewFullscreen ? t('page.previewRestoreBtn') : t('page.previewFullscreenBtn')}
          </button>
        {/if}
      </div>
      {#if sitePane.kind === 'dev' || sitePane.kind === 'live'}
        <div class="viewer-wrap" class:narrow={viewport === 'phone'}>
          <iframe
            class="viewer"
            style:width={frameWidth(viewport)}
            src={sitePane.url}
            title={t('page.livePreviewTitle')}
          ></iframe>
        </div>
      {:else if sitePane.kind === 'dev-down'}
        <p class="site-note">{t('site.devDownNote', { url: sitePane.url })}</p>
      {:else if sitePane.kind === 'start'}
        <p class="site-note">{t('site.startNote')}</p>
      {:else}
        <p class="site-note">{t('site.declareNote')}</p>
      {/if}
    {:else if isTsv && tsvDoc}
      <div class="pane-head grid-head">
        <span>{t('page.gridHead')}</span>
        <button
          type="button"
          class="head-btn"
          onclick={() => (compareOn = !compareOn)}
          aria-pressed={compareOn}
          title={t('page.compareTitle')}
        >
          {t('page.compareBtn')}
        </button>
        {#if compareOn}
          {#if fileLog.length === 0}
            <span class="compare-note">{t('page.compareNoHistory')}</span>
          {:else}
            <label class="compare-pick">
              {t('page.compareTarget')}
              <select bind:value={compareCommit}>
                {#each fileLog as entry (entry.hash)}
                  <option value={entry.hash}>{shortHash(entry.hash)} {entry.subject}</option>
                {/each}
              </select>
            </label>
            <span class="compare-note" title={removedTitle}>{compareMessage}</span>
          {/if}
        {/if}
        {#if exportProfiles.length > 0}
          <label class="compare-pick">
            {t('page.exportPick')}
            <select bind:value={exportName}>
              {#each exportProfiles as profile (profile.name)}
                <option value={profile.name}>{profile.name}</option>
              {/each}
            </select>
          </label>
          <button
            type="button"
            class="head-btn"
            onclick={copyExport}
            title={t('page.exportCopyTitle')}
          >
            {t('page.exportCopyBtn')}
          </button>
          <button
            type="button"
            class="head-btn"
            onclick={readImport}
            title={t('page.importReadTitle')}
          >
            {t('page.importReadBtn')}
          </button>
          {#if importPlan !== null}
            <button
              type="button"
              class="head-btn"
              onclick={runImport}
              title={t('page.importApplyTitle')}
            >
              {t('page.importApplyBtn', { count: importPlan.changes.length })}
            </button>
          {/if}
        {/if}
        {#if expandRules.length > 0}
          <button type="button" class="head-btn" onclick={runExpand} title={t('page.expandTitle')}>
            {t('page.expandBtn')}
          </button>
        {/if}
        <span class="compare-note" aria-live="polite">{gridNotice}</span>
        <button
          type="button"
          class="head-btn"
          onclick={() => (sheetPreview = true)}
          title={t('page.sheetPreviewTitle')}
        >
          {t('page.sheetPreviewBtn')}
        </button>
        <button
          type="button"
          class="head-btn fullscreen"
          onclick={toggleGridFullscreen}
          aria-pressed={gridFullscreen}
          title={gridFullscreen ? t('page.gridRestoreTitle') : t('page.gridFullscreenTitle')}
        >
          {gridFullscreen ? t('page.gridRestoreBtn') : t('page.gridFullscreenBtn')}
        </button>
      </div>
      <div class="grid-wrap">
        <!-- 列幅・行高・折り返しは文書ごとの指定なので、タブが変わったら器ごと作り直す。
             使い回すと前の文書の見た目のまま次の文書が出る。 -->
        {#key workspace.activeTabId}
        <TsvGrid
          doc={tsvDoc}
          view={workspace.gridView}
          onViewChange={(v) => workspace.setGridView(v)}
          onChange={handleGridChange}
          onUndo={handleGridUndo}
          onRedo={handleGridRedo}
          reveal={revealHidden}
          onToggleReveal={() => (revealHidden = !revealHidden)}
          filteredCount={tsvGrid?.filtered.length ?? 0}
          onFilter={addAdhocFilter}
          onClearFilter={clearArrangement}
          sort={sortSpec}
          onSort={applySort}
          conditions={columnConditions}
          onColumnFilter={applyColumnCondition}
          onFollowLink={handleFollowLink}
          jump={gridJump}
          {linkIssues}
          {reviewIssues}
          {counts}
          {choices}
          {blame}
          {blameOn}
          compare={comparison}
          sheetKey={workspace.activePath}
          onToggleBlame={() => (blameOn = !blameOn)}
          peerMarks={gridPeerMarks}
          onActiveCell={moveToCell}
        />
        {/key}
      </div>
    {:else}
    <div class="pane-head preview-head">
      <!-- 何をどこから出しているかを見出しに書く。web モードでは待ち受けが 2 つ立つことがあり、
           どちらを映すかは開いている文書で変わる。面の中身だけでは見分けが付かない。 -->
      <span class="preview-source">
        <span
          >{previewOrigin.kind === 'live'
            ? t('page.previewLiveHead')
            : `${t('page.previewHead')}${preview?.ok ? ` — ${preview.label}` : ''}`}</span
        >
        {#if previewOrigin.kind === 'live'}
          <span class="site-url">{previewOrigin.url}</span>
          {#if previewOrigin.elsewhere !== null}
            <!-- 出ていないほうも書く。立っていないのか、別のところに出ているのかで
                 次の手が変わる。 -->
            <span class="preview-elsewhere"
              >{t('page.previewElsewhere', { url: previewOrigin.elsewhere })}</span
            >
          {/if}
        {/if}
      </span>
      <!-- 別の窓でも見るためのボタン。見ている面の見出しに置く（作っている最中に
           何度も押すものなので、目を離した先に置かない）。 -->
      <BrowserOpenButtons root={workspace.root} />
      {#if sheetPreview}
        <button
          type="button"
          class="head-btn"
          onclick={() => (sheetPreview = false)}
          title={t('page.sheetGridTitle')}
        >
          {t('page.sheetGridBtn')}
        </button>
      {/if}
      {#if preview?.ok && preview.editionAware}
        <button
          type="button"
          class="head-btn"
          onclick={() => (edition = edition === 'internal' ? 'submission' : 'internal')}
          aria-pressed={edition === 'submission'}
          title={edition === 'internal'
            ? t('page.editionToSubmissionTitle')
            : t('page.editionToInternalTitle')}
        >
          {edition === 'internal' ? t('page.editionInternalBtn') : t('page.editionSubmissionBtn')}
        </button>
      {/if}
      {#if !isTsv && preview?.ok && (preview.comparable || compareOn)}
        <button
          type="button"
          class="head-btn"
          onclick={() => {
            compareOn = !compareOn;
            // 比べた結果は印で出すので、清書のままだと違いが見えない。
            if (compareOn) revisions = 'marked';
          }}
          aria-pressed={compareOn}
          title={t('page.compareTitle')}
        >
          {t('page.compareBtn')}
        </button>
        {#if compareOn}
          {#if fileLog.length === 0}
            <span class="compare-note">{t('page.compareNoHistory')}</span>
          {:else}
            <label class="compare-pick">
              {t('page.compareTarget')}
              <select bind:value={compareCommit}>
                {#each fileLog as entry (entry.hash)}
                  <option value={entry.hash}>{shortHash(entry.hash)} {entry.subject}</option>
                {/each}
              </select>
            </label>
            {#if proseCompareMessage !== ''}
              <span class="compare-note">{proseCompareMessage}</span>
            {/if}
          {/if}
        {/if}
      {/if}
      {#if preview?.ok && preview.orientationAware}
        <button
          type="button"
          class="head-btn"
          onclick={() => (orientation = orientation === 'landscape' ? 'portrait' : 'landscape')}
          aria-pressed={orientation === 'portrait'}
          title={orientation === 'landscape'
            ? t('page.orientationToPortraitTitle')
            : t('page.orientationToLandscapeTitle')}
        >
          {orientation === 'landscape'
            ? t('page.orientationLandscapeBtn')
            : t('page.orientationPortraitBtn')}
        </button>
      {/if}
      {#if preview?.ok && preview.revisionAware}
        <button
          type="button"
          class="head-btn"
          onclick={() => (revisions = revisions === 'marked' ? 'clean' : 'marked')}
          aria-pressed={revisions === 'clean'}
          title={revisions === 'marked'
            ? t('page.revisionsToCleanTitle')
            : t('page.revisionsToMarkedTitle')}
        >
          {revisions === 'marked' ? t('page.revisionsMarkedBtn') : t('page.revisionsCleanBtn')}
        </button>
      {/if}
      {#if preview?.ok}
        <button
          type="button"
          class="head-btn"
          onclick={() => (viewport = nextViewport(viewport))}
          aria-pressed={viewport === 'phone'}
          title={viewport === 'pc' ? t('page.viewportPhoneTitle') : t('page.viewportPcTitle')}
        >
          {viewport === 'pc' ? t('page.viewportPhoneBtn') : t('page.viewportPcBtn')}
        </button>
      {/if}
      {#if liveUrl === null && preview?.ok}
        <!-- 倍率。待ち受けを映している間は出さない（出どころが別で、中へ手が届かない）。 -->
        <span class="zoom-group" role="group" aria-label={t('page.previewZoomGroup')}>
          <button
            type="button"
            class="head-btn"
            onclick={() => previewZoom.apply('zoomOut')}
            disabled={previewZoom.value <= MIN_ZOOM}
            title={t('page.previewZoomOutTitle')}
            aria-label={t('page.previewZoomOutTitle')}>−</button
          >
          <button
            type="button"
            class="head-btn zoom-value"
            onclick={() => previewZoom.apply('zoomReset')}
            title={t('page.previewZoomResetTitle')}>{formatZoom(previewZoom.value)}</button
          >
          <button
            type="button"
            class="head-btn"
            onclick={() => previewZoom.apply('zoomIn')}
            disabled={previewZoom.value >= MAX_ZOOM}
            title={t('page.previewZoomInTitle')}
            aria-label={t('page.previewZoomInTitle')}>+</button
          >
        </span>
        <!-- 本のようにめくって読む。縦に流す画面と切り替えるだけで、文書は組み直さない。 -->
        <button
          type="button"
          class="head-btn"
          onclick={() => bookMode.toggle()}
          aria-pressed={bookMode.value}
          title={bookMode.value ? t('page.previewScrollTitle') : t('page.previewBookTitle')}
        >
          {bookMode.value ? t('page.previewScrollBtn') : t('page.previewBookBtn')}
        </button>
      {/if}
      <!-- 見る面だけにする。作っている最中は書く手が別（エージェント）なので、
           こちらは広く見えているほうが役に立つ。 -->
      <button
        type="button"
        class="head-btn"
        onclick={() => (previewFullscreen = !previewFullscreen)}
        aria-pressed={previewFullscreen}
        title={previewFullscreen
          ? t('page.previewRestoreTitle')
          : t('page.previewFullscreenTitle')}
      >
        {previewFullscreen ? t('page.previewRestoreBtn') : t('page.previewFullscreenBtn')}
      </button>
    </div>
    {#if liveUrl !== null}
      <!-- 出している待ち受けをそのまま映す。組み直さないので、ブラウザで開いた窓と
           同じものが同じ順で動く（アプリの中だけ動く／動かない、が起きない）。
           出どころが別なので、中を触る仕掛け（読み進みの追従・図の描き直し・検索）は
           付けない。触れないものに手を伸ばすと、その都度断られる。 -->
      <div class="viewer-wrap" class:narrow={viewport === 'phone'}>
        <iframe
          class="viewer"
          style:width={frameWidth(viewport)}
          src={liveUrl}
          title={t('page.livePreviewTitle')}
        ></iframe>
      </div>
    {:else if preview?.ok}
      <div class="viewer-wrap" class:narrow={viewport === 'phone'}>
        <iframe
          class="viewer"
          style:width={frameWidth(viewport)}
          bind:this={viewerFrame}
          srcdoc={preview.srcdoc}
          title={t('page.previewTitle', { label: preview.label })}
          onload={onPreviewLoad}
        ></iframe>
      </div>
      {#if preview.errors.length > 0 || preview.warnings.length > 0 || inlineFailures.length > 0}
        <div class="notices" role="status">
          {#each preview.errors as err (err)}
            <span class="notice err">{err}</span>
          {/each}
          {#each preview.warnings as warn (warn)}
            <span class="notice warn">{warn}</span>
          {/each}
          <!-- 読めなかった画像。出ない理由が分からないと、書いた側は本文を疑い続ける。 -->
          {#each inlineFailures as failure (failure.ref)}
            <span class="notice warn">
              {t('imageView.inlineFailed', { ref: failure.ref, message: failure.message })}
            </span>
          {/each}
        </div>
      {/if}
    {:else if preview}
      <div class="pane-empty">
        <p class="hint">
          {preview.problem ? frontmatterMessage(preview.problem, t) : preview.reason}
        </p>
        <span class="env">{t('page.frontmatterHint')}</span>
      </div>
    {/if}
    {/if}
  </section>
</div>
</div>

<style>
  /* 競合バナー + 分割を縦に積む器。バナーは自然高、分割が残りを占める。 */
  .page-root {
    height: 100%;
    display: flex;
    flex-direction: column;
    min-height: 0;
  }

  .split {
    flex: 1;
    display: grid;
    /* 比率はインラインの --split-cols で駆動。未設定時（SSR 初期）は 50/50 相当。 */
    grid-template-columns: var(--split-cols, 1fr 6px 1fr);
    min-height: 0;
  }

  /* 外部変更 × 未保存編集の競合バナー。目立つが破壊的操作は右側に隔離。 */
  .conflict-bar {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-3);
    padding: var(--space-2) var(--space-4);
    background: var(--warning-subtle, var(--accent-subtle));
    border-bottom: 1px solid var(--warning-fg, var(--border-strong));
    font-size: var(--text-xs-size);
    color: var(--text-primary);
  }

  .conflict-msg code {
    padding: 0 4px;
    border-radius: var(--radius-sm);
    background: var(--bg-subtle);
    font-family: var(--font-mono, monospace);
  }

  .conflict-actions {
    display: inline-flex;
    gap: var(--space-2);
    flex: none;
  }

  .conflict-btn {
    height: 24px;
    padding: 0 var(--space-3);
    font-size: var(--text-2xs-size);
    font-weight: var(--text-2xs-weight);
    color: var(--text-secondary);
    background: var(--bg-subtle);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    cursor: pointer;
    transition:
      background var(--dur-fast, 120ms) ease,
      border-color var(--dur-fast, 120ms) ease,
      color var(--dur-fast, 120ms) ease;
  }

  .conflict-btn:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
    border-color: var(--border-strong);
  }

  .conflict-btn.danger:hover {
    color: var(--danger-fg);
    border-color: var(--danger-fg);
  }

  .conflict-btn:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }

  /* 検証グリッド全画面（DESIGN §5.8/§6）。エディター + ディバイダを畳み、グリッド（右ペイン）
     を単一カラムで全幅表示する。条件が外れれば class が落ち自動で分割へ戻る。 */
  .split.grid-full,
  .split.image-full,
  .split.preview-full {
    grid-template-columns: minmax(0, 1fr);
  }

  .split.grid-full .pane.editor,
  .split.grid-full .divider,
  .split.image-full .pane.editor,
  .split.image-full .divider,
  .split.preview-full .pane.editor,
  .split.preview-full .divider {
    display: none;
  }

  /* ドラッグ中は iframe がポインタを奪わないよう無効化し、全体を col-resize に。 */
  .split.dragging {
    cursor: col-resize;
    user-select: none;
  }

  .split.dragging .viewer {
    pointer-events: none;
  }

  .pane {
    position: relative; /* 浮動 SearchBar（position:absolute）の基準 */
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
  }

  /* エディタが届くまでの場所取り。CodeMirror 側のホストと同じ伸び方にしておく。 */
  .editor-loading {
    flex: 1;
    min-height: 0;
  }

  /* 中央ディバイダ。6px の実体 + 疑似要素で当たり判定を左右に広げる。 */
  .divider {
    position: relative;
    background: var(--border);
    cursor: col-resize;
    touch-action: none; /* タッチのスクロール発火を止めドラッグ専有 */
    transition: background 120ms ease;
  }

  .divider::before {
    content: '';
    position: absolute;
    inset: 0 -4px; /* 上下いっぱい・左右 +4px の掴みしろ */
  }

  .divider:hover,
  .divider:focus-visible {
    background: var(--accent);
    outline: none;
  }

  .pane-head {
    height: 34px;
    display: flex;
    align-items: center;
    padding: 0 var(--space-4);
    flex: none;
    font-size: var(--text-2xs-size);
    font-weight: var(--text-2xs-weight);
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--text-tertiary);
    border-bottom: 1px solid var(--border);
  }

  /* 参考データのペインヘッダは、見出しの右に形式と「読み取り専用」を並べる。 */
  .data-head {
    gap: var(--space-2);
  }

  /* サイトの部品のペインヘッダは、映しているかどうかで中身が変わる。 */
  .site-head {
    gap: var(--space-2);
  }

  /* 待ち受けの在り処は長くなりうるので、縮む側にして右の切り替えを押し出さない。 */
  .site-url {
    min-width: 0;
    overflow: hidden;
    color: var(--text-tertiary);
    font-family: var(--font-mono);
    font-size: var(--text-sm-size);
    white-space: nowrap;
    text-overflow: ellipsis;
  }

  .site-note {
    margin: 0;
    padding: var(--space-4);
    color: var(--text-tertiary);
    font-size: var(--text-sm-size);
  }

  /* 画像のペインヘッダは、見出しの右に種類と大きさを並べ、見せ方の切り替えを右端へ寄せる。 */
  .image-head {
    gap: var(--space-2);
  }

  .image-head .head-btn {
    margin-left: auto;
  }

  .chip {
    flex: none;
    padding: 1px var(--space-2);
    border-radius: var(--radius-full);
    background: var(--bg-subtle);
    color: var(--text-tertiary);
  }

  .chip.fmt {
    background: var(--accent-subtle);
    color: var(--accent);
  }

  /* グリッドのペインヘッダは右端に全画面トグルを置く。 */
  .grid-head,
  .preview-head {
    justify-content: space-between;
    gap: var(--space-3);
  }

  /* 見る面の見出しは、載るボタンが多い（ライブ・ブラウザ・幅・全画面）。面を狭めると
     1 行に収まらなくなるので、収まらない分は次の行へ送る。高さを決め打つと、
     溢れた分は上下に切れて読めなくなり、右端のボタンは押せなくなる。 */
  .preview-head {
    height: auto;
    min-height: 34px;
    flex-wrap: wrap;
    padding-top: var(--space-1);
    padding-bottom: var(--space-1);
    row-gap: var(--space-1);
  }

  /* 見出しの名前は 1 行に留めて、入らない分は末尾を省く。折り返させると、
     ボタンの高さに揃えてある行の中で 2 行になり、上下が切れる。 */
  .preview-head > span {
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  /* 見出しの左側は「何を・どこから」の一組。右の切り替えと離れないよう 1 つに束ねる。 */
  .preview-source {
    display: flex;
    align-items: baseline;
    gap: var(--space-2);
  }

  .preview-elsewhere {
    min-width: 0;
    overflow: hidden;
    color: var(--text-tertiary);
    font-size: var(--text-sm-size);
    white-space: nowrap;
    text-overflow: ellipsis;
  }

  /* 比べる版の選択はグリッドの見出しに並べる。全画面トグルだけを右端へ寄せ、
     間に入る比較の表示は左詰めのまま伸ばす。 */
  .grid-head .head-btn.fullscreen {
    margin-left: auto;
  }

  .compare-pick {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    flex: none;
  }

  .compare-pick select {
    max-width: 220px;
    height: 24px;
    font-size: var(--text-2xs-size);
    color: var(--text-secondary);
    background: var(--bg-subtle);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
  }

  /* 突き合わせの結果。1 行に収まらない長さになりうるので、はみ出しは省略で切る。 */
  .compare-note {
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    text-transform: none;
    letter-spacing: normal;
  }

  .zoom-group {
    flex: none;
    display: inline-flex;
    gap: 2px;
  }

  /* 数字が 3 桁と 2 桁で行き来しても、隣のボタンが動かないようにする */
  .zoom-value {
    min-width: 4.5em;
    justify-content: center;
    font-variant-numeric: tabular-nums;
  }

  .head-btn:disabled {
    opacity: 0.45;
    cursor: default;
  }

  .head-btn {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 24px;
    padding: 0 var(--space-3);
    font-size: var(--text-2xs-size);
    font-weight: var(--text-2xs-weight);
    letter-spacing: 0.02em;
    color: var(--text-secondary);
    background: var(--bg-subtle);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    cursor: pointer;
    transition:
      background var(--dur-fast, 120ms) ease,
      border-color var(--dur-fast, 120ms) ease,
      color var(--dur-fast, 120ms) ease;
  }

  .head-btn:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
    border-color: var(--border-strong);
  }

  .head-btn[aria-pressed='true'] {
    color: var(--accent);
    border-color: var(--accent);
    background: var(--accent-subtle);
  }

  .head-btn:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }

  .pane-empty {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--space-4);
    padding: var(--space-6);
    text-align: center;
  }

  /* 枠の幅は style 属性（frameWidth）で与える。狭めたときは中央へ寄せ、周りは
     地のままにして、どこまでが枠なのかが見て分かるようにする。 */
  .viewer-wrap {
    flex: 1;
    min-height: 0;
    display: flex;
    justify-content: center;
  }

  .viewer-wrap.narrow {
    background: var(--bg-subtle);
  }

  .viewer {
    flex: none;
    height: 100%;
    border: none;
    background: var(--bg-app);
  }

  /* TSV グリッド編集の器。TsvGrid は height:100% で内部スクロールするため高さを与える。 */
  .grid-wrap {
    flex: 1;
    min-height: 0;
  }

  .notices {
    flex: none;
    max-height: 30%;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    padding: var(--space-2) var(--space-4);
    border-top: 1px solid var(--border);
    background: var(--bg-subtle);
  }

  .notice {
    font-size: var(--text-2xs-size);
    line-height: 1.5;
  }

  .notice.err {
    color: var(--danger-fg);
  }

  .notice.warn {
    color: var(--warning-fg, var(--text-secondary));
  }

  .hint {
    margin: 0;
    font-size: var(--text-sm-size);
    line-height: 1.7;
    color: var(--text-tertiary);
  }

  .env {
    font-size: var(--text-xs-size);
    padding: var(--space-1) var(--space-3);
    border-radius: var(--radius-full);
    background: var(--accent-subtle);
    color: var(--accent);
  }

  /* < 768px: 左右分割をやめ縦積み（DESIGN §7.1・簡易対応）。
     縦積みでは横幅ドラッグが無意味なのでディバイダを隠し、比率も無効化する。 */
  @media (max-width: 767px) {
    .split {
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: 1fr 1fr;
    }

    .divider {
      display: none;
    }

    .pane.editor {
      border-bottom: 1px solid var(--border);
    }
  }
</style>
