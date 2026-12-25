<script lang="ts">
  import { onMount } from 'svelte';
  import { listen } from '@tauri-apps/api/event';
  import { invoke } from '@tauri-apps/api/core';
  import '../app.css';
  import { browser } from '$app/environment';
  import { themeController } from '$lib/theme.svelte';
  import { i18n, t } from '$lib/i18n/i18n.svelte';
  import { workspace } from '$lib/workspace/workspace.svelte';
  import { autosave } from '$lib/workspace/autosave.svelte';
  import { decideFileChangeAction, type FileChangeEvent } from '$lib/workspace/watchLogic';
  import { pdfExport } from '$lib/preview/pdfExport.svelte';
  import { browserPreview } from '$lib/preview/browserPreviewController.svelte';
  import {
    matchShortcut,
    resolvePreviewMessage,
    type ShortcutAction,
  } from '$lib/layout/shortcuts';
  import { search } from '$lib/search/search.svelte';
  import TopBar from '$lib/components/TopBar.svelte';
  import MenuBar from '$lib/components/MenuBar.svelte';
  import { publish } from '$lib/preview/publishController.svelte';
  import StatusBar from '$lib/components/StatusBar.svelte';
  import SourceControlPanel from '$lib/components/SourceControlPanel.svelte';
  import FileTree from '$lib/components/FileTree.svelte';
  import SidePanel from '$lib/components/SidePanel.svelte';
  import { updater } from '$lib/update/updater.svelte';
  import { mcp } from '$lib/mcp/mcp.svelte';
  import { fileChangeFromLog, parseLogEvent } from '$lib/mcp/mcpLog';
  import { createAgentCursor, parseAgent, type AgentCursor } from '$lib/agent/agentCursor';
  import {
    parseRequestEvent,
    planCloseRequest,
    planDocumentRequest,
    waitUntil,
  } from '$lib/mcp/appRequest';
  import { folderLabel } from '$lib/workspace/recentFolders';
  import {
    DEFAULT_FILETREE_W,
    MIN_FILETREE_W,
    MAX_FILETREE_W,
    widthFromPointer,
    parseStoredWidth,
    stepWidth,
  } from '$lib/layout/railWidth';

  // Svelte 5 runes: 子ルート（+page）はエディター↔プレビュー分割を描画する。
  let { children } = $props();

  // Git / AI / MCP パネルは既定で畳む（DESIGN §6・エディター↔プレビューを広く）。
  let panelOpen = $state(false);

  // 下部「ソース管理」ドロワー（commit / push / pull）。既定で畳む。StatusBar から開閉。
  let scmOpen = $state(false);

  // ── 左レール（エクスプローラー）の幅リサイズ + 折り畳み（右 SidePanel と対称）──
  // 幅は絶対 px（railWidth.ts の純ロジックでクランプ）。開いた幅と畳み状態を localStorage に永続化。
  const EXPLORER_W_KEY = 'md-business:desktop:explorer-width';
  const EXPLORER_COLLAPSED_KEY = 'md-business:desktop:explorer-collapsed';
  const RAIL_W = 40; // 折り畳み時のレール幅（SidePanel の 40px と一致）。
  const DIVIDER_W = 6; // px。CSS の .rail-divider 幅と一致させる。
  const KEY_STEP_PX = 24; // 矢印キー 1 回の移動量。

  let explorerWidth = $state(
    browser ? parseStoredWidth(localStorage.getItem(EXPLORER_W_KEY)) : DEFAULT_FILETREE_W,
  );
  let explorerCollapsed = $state(
    browser ? localStorage.getItem(EXPLORER_COLLAPSED_KEY) === '1' : false,
  );
  let bodyEl = $state<HTMLDivElement>();
  let draggingRail = $state(false);

  // grid-template-columns 文字列。左レール | (ディバイダ) | 中央 | 右パネル。
  // 折り畳み時はレール固定幅にしディバイダを畳む。
  function bodyColumns(width: number, collapsed: boolean): string {
    return collapsed
      ? `${RAIL_W}px minmax(0, 1fr) auto`
      : `${width}px ${DIVIDER_W}px minmax(0, 1fr) auto`;
  }

  function persistWidth(): void {
    if (browser) localStorage.setItem(EXPLORER_W_KEY, String(explorerWidth));
  }

  function toggleExplorer(): void {
    explorerCollapsed = !explorerCollapsed;
    if (browser) localStorage.setItem(EXPLORER_COLLAPSED_KEY, explorerCollapsed ? '1' : '0');
  }

  function startRailDrag(event: PointerEvent): void {
    if (!bodyEl) return;
    draggingRail = true;
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    event.preventDefault();
  }

  function onRailDrag(event: PointerEvent): void {
    if (!draggingRail || !bodyEl) return;
    // レール左端（= body 左端）からポインタまでの距離をそのまま幅にする。
    const left = bodyEl.getBoundingClientRect().left;
    explorerWidth = widthFromPointer(event.clientX, left);
  }

  function endRailDrag(event: PointerEvent): void {
    if (!draggingRail) return;
    draggingRail = false;
    const el = event.currentTarget as HTMLElement;
    if (el.hasPointerCapture(event.pointerId)) el.releasePointerCapture(event.pointerId);
    persistWidth();
  }

  function resetRail(): void {
    explorerWidth = DEFAULT_FILETREE_W;
    persistWidth();
  }

  function onRailKey(event: KeyboardEvent): void {
    switch (event.key) {
      case 'ArrowLeft':
        explorerWidth = stepWidth(explorerWidth, -1, KEY_STEP_PX);
        break;
      case 'ArrowRight':
        explorerWidth = stepWidth(explorerWidth, 1, KEY_STEP_PX);
        break;
      case 'Home':
      case 'Enter':
        resetRail();
        break;
      default:
        return;
    }
    persistWidth();
    event.preventDefault();
  }

  // ショートカットの実行（発火経路に依らず共通）。
  //  - save（Ctrl/Cmd+S）: 保存可能なときだけ workspace.save()（未オープン/未変更は no-op）
  //  - pdf （Ctrl/Cmd+P）: プレビュー iframe を A4 印刷（アプリ全体でなくプレビューを刷る）
  function runAction(action: ShortcutAction): void {
    if (action === 'save') {
      if (workspace.canSave) void workspace.save();
    } else if (action === 'pdf') {
      if (pdfExport.canExport) void pdfExport.run();
    }
  }

  // 親 window にフォーカスがある時のショートカット（Win/Linux は Ctrl・Mac は Cmd で共通）。
  // WebView 既定（ページ保存 / OS 印刷ダイアログ）を抑止して自前の動作へ差し替える。
  function onKeydown(event: KeyboardEvent): void {
    const action = matchShortcut(event);
    if (action === null) return;
    // find（Ctrl/Cmd+F）はプレビュー可否・エディターフォーカスを知る +page 側で処理する。
    if (action === 'find') return;
    event.preventDefault();
    runAction(action);
  }

  // プレビュー iframe にフォーカスがある時の keydown は親へ伝播しない。iframe 側で横取りした
  // ショートカットは postMessage で届くので、source を検証してから同じ runAction に流す
  // （Ctrl/Cmd+P もここへ来る。iframe 自身で印刷すると保存名がアプリの題名になるため）。
  function onMessage(event: MessageEvent): void {
    const action = resolvePreviewMessage(event.data);
    if (action === null) return;
    // iframe 内 Ctrl/Cmd+F は「プレビュー対象で検索バーを開く」に変換（発信元は必ずプレビュー）。
    if (action === 'find') {
      search.openFor('preview');
      return;
    }
    if (action === 'zoomIn' || action === 'zoomOut' || action === 'zoomReset') {
      // 倍率はプレビューを開いてから要るので、起動時の読み込みに載せない
      void import('$lib/preview/previewZoomState.svelte').then((m) => m.previewZoom.apply(action));
      return;
    }
    runAction(action);
  }

  /** プレビューが印刷できる状態になるまで待つ上限（依頼元の時間切れより短くする）。 */
  const PDF_READY_TIMEOUT_MS = 8000;

  /**
   * MCP からの画面操作の依頼を処理する。
   *
   * 依頼元は応答を待っているので、断る場合も必ず理由を返す。印刷ダイアログは閉じるまで
   * 戻らないため、応答は開く前に済ませる（保存操作そのものは利用者が行う）。
   */
  // AI が窓の中で指す・押す・話すためのカーソル。初めて頼まれたときに重ねる。
  let agentCursor: AgentCursor | null = null;

  async function handleMcpRequest(payload: unknown): Promise<void> {
    const request = parseRequestEvent(payload);
    if (request === null) return;
    const respond = (
      ok: boolean,
      error: string | null = null,
      data: unknown = null,
    ): Promise<void> =>
      invoke<void>('mcp_respond', { id: request.id, ok, error, data }).catch(() => undefined);

    // 開いている札を数えるだけの依頼。フォルダが開かれていなくても「0 枚」は答えになる。
    if (request.action === 'list-documents') {
      await respond(true, null, {
        documents: workspace.openTabs.map((tab) => ({
          path: tab.relPath,
          active: tab.active,
          unsaved: tab.dirty,
        })),
      });
      return;
    }
    // このフォルダで script を動かしてよいかを尋ねる依頼。中のどの文書かは関係ない。
    if (request.action === 'trust-status') {
      if (workspace.root === null) {
        await respond(false, 'フォルダが開かれていません（アプリでフォルダを開いてください）');
        return;
      }
      try {
        const status = await invoke<unknown>('project_trust_status', { path: workspace.root });
        await respond(true, null, status);
      } catch (error) {
        // 分からないときに「許してある」とは答えない。答えられないことを理由として返す。
        await respond(false, typeof error === 'string' ? error : '同意の状態を確認できません');
      }
      return;
    }
    // 窓そのものを撮る依頼。フォルダを開いていなくても、開いていない画面が写るだけなので
    // 撮れる（「何も開いていない」ことも見れば分かる情報になる）。
    if (request.action === 'capture-window') {
      try {
        const shot = await invoke<unknown>('capture_window', { maxEdge: request.maxEdge ?? null });
        await respond(true, null, shot);
      } catch (error) {
        await respond(false, typeof error === 'string' ? error : '窓を撮れませんでした');
      }
      return;
    }
    // 窓の中でカーソルを動かす依頼。できなかった理由は依頼元が次の手を決められる言葉で返る。
    if (request.action === 'screen') {
      const parsed = parseAgent(request.agent);
      if (!parsed.ok) {
        await respond(false, parsed.error);
        return;
      }
      agentCursor ??= createAgentCursor({ doc: document });
      const result = await agentCursor.run(parsed.agent);
      await respond(result.ok, result.ok ? null : result.error);
      return;
    }
    // ここから先は対象を伴う依頼だけ（parseRequestEvent が保証している）。
    const target = request.path;
    if (target === undefined) return;

    if (request.action === 'close-document') {
      const closing = planCloseRequest(
        target,
        workspace.openTabs.map((tab) => ({
          id: tab.id,
          path: tab.relPath,
          active: tab.active,
          unsaved: tab.dirty,
        })),
      );
      if (!closing.ok) {
        await respond(false, closing.error);
        return;
      }
      await workspace.closeTab(closing.id);
      // 未保存を書けなかったときは閉じずに残る。閉じた前提で先へ進ませない。
      const stillOpen = workspace.openTabs.some((tab) => tab.id === closing.id);
      await respond(!stillOpen, stillOpen ? `${target} を保存できなかったため閉じていません` : null);
      return;
    }

    const plan = planDocumentRequest(target, {
      folderName: workspace.root === null ? null : folderLabel(workspace.root).name,
      knownPaths: workspace.allFilePaths(),
    });
    if (!plan.ok) {
      await respond(false, plan.error);
      return;
    }
    if (workspace.activePath !== plan.path) await workspace.select(plan.path);
    // 表示を切り替えるだけの依頼はここで終わり。印刷は伴わない。
    if (request.action === 'open-document') {
      await respond(true);
      return;
    }
    const ready = await waitUntil(() => pdfExport.canExport, {
      timeoutMs: PDF_READY_TIMEOUT_MS,
      stepMs: 50,
    });
    if (!ready) {
      await respond(false, 'プレビューを印刷できる状態になりませんでした');
      return;
    }
    // ファイルにしてと頼まれたときだけ、印刷の画面を通さず文書の隣へ書く。
    if (request.action === 'save-pdf') {
      const saved = await pdfExport.save();
      await respond(saved.ok, saved.ok ? null : saved.message, saved.ok ? { written: saved.path } : null);
      return;
    }
    await respond(true);
    // 外から頼まれた印刷は、これまでどおり印刷の画面を開く（勝手にフォルダへ書かない）。
    void pdfExport.print();
  }

  onMount(() => {
    // app.html が paint 前に data-theme を確定済み。ここで反応状態を種づけして
    // トグルボタンの表示を実テーマに一致させる（DESIGN §8）。
    themeController.init();
    // UI 言語を localStorage / OS 設定から確定し <html lang> を同期する。
    i18n.init();
    // オートセーブ設定を確定する（未保存なら既定オン）。
    autosave.init();
    // 過去に開いたフォルダ一覧を復元する（空状態から選び直せるように）。
    workspace.loadRecent();
    // 外から「このファイルを見せてほしい」と頼まれた分を画面へ出す。
    const openExternal = (path: unknown): void => {
      if (typeof path !== 'string' || path === '') return;
      void workspace.openExternal(path);
    };
    // 共有リンク（md-business://open?...）で頼まれた分。どのファイルかはリンクの中身から
    // 引き当てるので、渡すのは文字列一本だけ。
    const openShare = (url: unknown): void => {
      if (typeof url !== 'string' || url === '') return;
      void workspace.openShareLink(url);
    };
    // 前回開いていたフォルダがあれば自動で開き直す（毎回の選択を不要にする）。
    // 起動そのものが依頼だった場合は、その後で受け取る。先に受け取ると、後から届く
    // 復元が上書きして、頼まれたファイルが閉じたように見える。
    void workspace
      .restoreLastFolder()
      .then(() => invoke<string | null>('take_open_request'))
      .then(openExternal)
      .then(() => invoke<string | null>('take_link_request'))
      .then(openShare)
      .catch(() => undefined);
    // 既に動いている状態で頼まれた分（二重起動を止めたときに引数だけが回ってくる）。
    let unlistenOpenRequest: (() => void) | undefined;
    void listen<unknown>('open-request', (event) => {
      openExternal(event.payload);
    }).then((fn) => {
      unlistenOpenRequest = fn;
    });
    // 既に動いている状態で届いた共有リンク。
    let unlistenLinkRequest: (() => void) | undefined;
    void listen<unknown>('link-request', (event) => {
      openShare(event.payload);
    }).then((fn) => {
      unlistenLinkRequest = fn;
    });
    // 外部（AI/CLI/他エディタ）編集を Rust の watcher から受け、画面状態に応じて反応する。
    // 判断は純ロジック（decideFileChangeAction）に委譲し、ここは副作用の割り当てだけ持つ。
    const applyFileChange = (change: FileChangeEvent): void => {
      const action = decideFileChangeAction(change, {
        activePath: workspace.activePath,
        dirty: workspace.dirty,
        siteVisible: workspace.siteVisible,
        coEditing: workspace.coEditing,
      });
      if (action === 'reload') void workspace.select(change.relPath);
      else if (action === 'rescan') void workspace.rescanPreservingActive();
      else if (action === 'conflict') workspace.flagConflict(change.relPath);
      else if (action === 'merge') void workspace.mergeExternal(change.relPath);
      // ブラウザで出している間は、外の編集も出している中身へ反映する。画面の反応
      // （reload / rescan / conflict）とは別で、どれになっても中身は変わっている。
      browserPreview.onFileChanged(change);
    };
    let unlisten: (() => void) | undefined;
    void listen<FileChangeEvent>('workspace-file-changed', (event) => {
      applyFileChange(event.payload);
    }).then((fn) => {
      unlisten = fn;
    });
    // MCP が書いた結果も同じ経路で画面へ反映する。ファイル監視と二重に届くことはあるが、
    // 再走査・読み直しは何度行っても同じ結果になる。監視が張れなかった環境でも、AI の
    // 操作がそのまま見えることを優先する。
    let unlistenMcpSync: (() => void) | undefined;
    void listen<unknown>('mcp-log', (event) => {
      const entry = parseLogEvent(event.payload);
      if (entry === null) return;
      const change = fileChangeFromLog(entry);
      if (change !== null) applyFileChange(change);
    }).then((fn) => {
      unlistenMcpSync = fn;
    });
    // PDF 出力は画面（プレビュー）を印刷する機能なので、MCP からの依頼はここで処理する。
    // 印刷ダイアログは閉じるまで戻らないため、依頼元へは開く前に応答を返す。
    let unlistenMcpRequest: (() => void) | undefined;
    void listen<unknown>('mcp-request', (event) => {
      void handleMcpRequest(event.payload);
    }).then((fn) => {
      unlistenMcpRequest = fn;
    });
    // 組み込み MCP サーバーの状態と操作ログの受信を開始する（未起動でも状態が届くだけ）。
    let unlistenMcp: (() => void) | undefined;
    void mcp.init().then((fn) => {
      unlistenMcp = fn;
    });
    // 起動時の自動アップデート確認。起動直後の復元処理と競合させないよう少し遅らせ、
    // 更新があるときだけダイアログを出す（最新 / 失敗時は沈黙）。
    // 窓が 2 つあっても確認は 1 回。同じ知らせが 2 枚重なって出ないように、
    // 先に言い出した窓だけが受け持つ。
    const t = setTimeout(() => {
      void invoke<boolean>('claim_update_check')
        .then((mine) => {
          if (!mine) return;
          // 見終わるまで受け持ちを離さない。途中でこの窓を閉じても、
          // 残った窓が受け持ち直せるように Rust 側が手放す。
          return updater
            .autoCheck()
            .finally(() => void invoke('finish_update_check').catch(() => undefined));
        })
        .catch(() => undefined);
    }, 3000);
    return () => {
      clearTimeout(t);
      unlisten?.();
      unlistenMcpSync?.();
      unlistenMcpRequest?.();
      unlistenOpenRequest?.();
      unlistenLinkRequest?.();
      unlistenMcp?.();
      agentCursor?.destroy();
      agentCursor = null;
    };
  });
</script>

<svelte:window onkeydown={onKeydown} onmessage={onMessage} />

<div class="shell">
  <TopBar />
  <MenuBar />

  <div
    class="body"
    class:dragging={draggingRail}
    bind:this={bodyEl}
    style="--body-cols: {bodyColumns(explorerWidth, explorerCollapsed)}"
  >
    <FileTree collapsed={explorerCollapsed} ontoggle={toggleExplorer} />

    {#if !explorerCollapsed}
      <!-- 左レールの幅ドラッグ・ダブルクリックで初期幅・矢印キーで微調整（WAI-ARIA Window Splitter）。
           svelte-check は separator を非対話と見なすため当該 2 規則のみ抑制する。 -->
      <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
      <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
      <div
        class="rail-divider"
        role="separator"
        aria-orientation="vertical"
        aria-label={t('layout.railDividerLabel')}
        aria-valuenow={Math.round(explorerWidth)}
        aria-valuemin={MIN_FILETREE_W}
        aria-valuemax={MAX_FILETREE_W}
        tabindex="0"
        onpointerdown={startRailDrag}
        onpointermove={onRailDrag}
        onpointerup={endRailDrag}
        ondblclick={resetRail}
        onkeydown={onRailKey}
      ></div>
    {/if}

    <main class="center">
      {@render children()}
    </main>
    <SidePanel open={panelOpen} ontoggle={() => (panelOpen = !panelOpen)} />
  </div>

  <SourceControlPanel open={scmOpen} onclose={() => (scmOpen = false)} />

  <StatusBar scmOpen={scmOpen} onToggleScm={() => (scmOpen = !scmOpen)} />
</div>

<!--
  アプリ更新のモーダル（起動時自動確認 / ヘルプの「更新を確認」から表示）。
  中身は変更履歴の全文と Markdown の組み立てを抱えるので、出す段になってから読み込む。
  自動確認は起動から数秒後で、更新が無ければ最後まで読み込まれない。
-->
{#if updater.visible}
  {#if publish.plan !== null}
    <!-- 出す前の下見。押すまで外へは何も出ない。 -->
    {#await import('$lib/components/PublishDialog.svelte') then { default: PublishDialog }}
      <PublishDialog plan={publish.plan} build={publish.build} />
    {/await}
  {/if}
  {#await import('$lib/update/UpdateDialog.svelte') then { default: UpdateDialog }}
    <UpdateDialog />
  {/await}
{/if}

<style>
  .shell {
    height: 100vh;
    display: grid;
    /* 題名行 | メニュー行 | 本文 | ソース管理ドロワー(auto・畳み時 0) | statusbar */
    grid-template-rows: var(--topbar-h) var(--menubar-h) 1fr auto var(--statusbar-h);
    background: var(--bg-app);
    color: var(--text-primary);
    overflow: hidden;
  }

  .body {
    display: grid;
    /* 列はインラインの --body-cols で駆動（左レール幅 + 畳み状態）。未設定時は既定レイアウト。 */
    grid-template-columns: var(--body-cols, var(--filetree-w) minmax(0, 1fr) auto);
    min-height: 0;
  }

  /* ドラッグ中は中央 iframe がポインタを奪わないよう無効化し、全体を col-resize に。 */
  .body.dragging {
    cursor: col-resize;
    user-select: none;
  }

  .body.dragging :global(iframe) {
    pointer-events: none;
  }

  /* 左レールの幅ディバイダ。6px の実体 + 疑似要素で当たり判定を左右に広げる（中央分割と同流儀）。 */
  .rail-divider {
    position: relative;
    background: var(--border);
    cursor: col-resize;
    touch-action: none;
    transition: background 120ms ease;
  }

  .rail-divider::before {
    content: '';
    position: absolute;
    inset: 0 -4px;
  }

  .rail-divider:hover,
  .rail-divider:focus-visible {
    background: var(--accent);
    outline: none;
  }

  .center {
    min-width: 0;
    min-height: 0;
    background: var(--bg-app);
    overflow: hidden;
  }
</style>
