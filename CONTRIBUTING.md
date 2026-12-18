# Contributing to md-business

## 開発環境

必要なもの:
- Node.js 24 LTS 以上
- pnpm（`corepack enable` で有効化）
- Git

```bash
git clone https://github.com/meta-taro/md-business.git
cd md-business
corepack enable
pnpm install
```

デスクトップアプリ（`apps/desktop`）をビルドする場合は、加えて [Tauri 2 の前提条件](https://v2.tauri.app/start/prerequisites/)（Rust ツールチェーンとプラットフォームの WebView）が要ります。他のパッケージだけを触る場合は不要です。

## 品質ゲート

変更を入れる前に、次の 4 つがすべて通ることを確認します。**このリポジトリではここが正本です。**

```bash
pnpm lint       # svelte-check（apps/desktop）/ tsc --noEmit（それ以外）
pnpm typecheck  # 同じ検査を独立したタスクとして実行
pnpm test:run   # Vitest（設定のあるパッケージはカバレッジ付き）
pnpm build      # 全パッケージ・全アプリ
```

パッケージ単位で回す場合はスコープ付きの名前で指定します（例: `pnpm --filter @md-business/desktop test:run`）。

`pnpm lint` / `pnpm typecheck` / `pnpm test:run` は commit 時に、`pnpm build` は push 時に hook が実行します（`.husky/`）。フォーマッタは導入していないので、整形は既存ファイルの書き方に合わせてください。

**Rust 側（`apps/desktop/src-tauri`）を触った場合は、手元で追加して回してください。** hook には入っていませんが CI では走ります。

```bash
cargo clippy --all-targets --locked -- -D warnings
cargo test --locked
```

CI（`.github/workflows/ci.yml`）は上記に加えて `pnpm test:scripts`（`scripts/` 配下の node:test）も実行します。

## 設計原則

- **Markdown ファースト**: 原本は常に `.md`。frontmatter = 機械可読、本文 = 人間可読プレビュー。
- **特化ビューワー**: 汎用性を求めない。請求書専用・テスト設計書専用・基本仕様書専用…と並べる。
- **スキーマ + ビューワーは 1:1**: `schema-invoice` ⇔ `viewer-invoice` のペアで追加。
- **配布チャネル多様性**: 1 つのコアを Google Docs / Chrome / VS Code / PWA / LIFF / GitHub Action に載せる。
- **fork 容易**: 各社カスタマイズは fork → `schema-*-custom` 派生で対応。本家にマージしない。

## 新規スキーマ追加手順

新しい業務文書テンプレを追加する場合は、以下 3 つを 1 セットで作成します:

```
packages/schema-<name>/         JSON Schema + frontmatter 規約
packages/viewer-<name>/         フォーム UI（Lit Web Component）
templates/<name>/standard.md    サンプル Markdown
```

### Step 1: スキーマ定義

`packages/schema-<name>/src/schema.json` に JSON Schema を記述します。frontmatter の構造を機械可読に定義します。

### Step 2: ビューワー実装

`packages/viewer-<name>/src/` に Lit Web Component を実装します。`<viewer-<name>>` タグで埋め込めるようにします。frontmatter ⇔ form state の双方向バインドを担当します。

### Step 3: サンプル作成

`templates/<name>/standard.md` にサンプル Markdown を配置します。frontmatter + 本文プレビューが両方含まれるようにします。

### Step 4: docs/spec/<name>-v1.md

スキーマ仕様書を書きます。バージョニング・互換性ポリシー・必須/オプション項目の説明など。

### Step 5: 各 apps への組み込み

`apps/pwa/`、`apps/chrome-extension/` 等に `<viewer-<name>>` のルートを追加します。

## 新規配布チャネル追加手順

```
apps/<channel-name>/
```

以下の構成を満たすこと:
- 既存の `packages/viewer-*` を再利用する（チャネル別に viewer を作り直さない）
- README.md にインストール方法とビルド方法を書く
- 該当 Marketplace への submit 手順は `docs/release/<channel>.md` に残す

## デスクトップの版を出す

タグ（`v0.43.0` など）を push する前に、README と配布ページが出す版に追いついているかを確かめる。

```bash
pnpm release:check            # apps/desktop/package.json の版で確かめる
node scripts/release-check.mjs v0.43.0
```

- **機械が見るもの**: 版を持つ 4 ファイル（`package.json` / `tauri.conf.json` / `Cargo.toml` / `Cargo.lock`）の一致、変更履歴（日本語・英語）にその版の節があること、README と LP に古い版の書き残しやリンク切れ・画像切れが無いこと。
- **人が見るもの**: README と LP の機能の説明と画面の写真が、出す版の中身と合っているか。見直したら `apps/desktop/release-review.json` の `version` を出す版にする。
- 同じ確かめが `release.yml` の最初の job で走り、外れていればインストーラを建てずに止まる。試しの版（`-rc.N`）では変更履歴と人の見直しは求めない。

## コミット規約

```
<type>: <description>

<body>
```

`type` は: `feat` / `fix` / `refactor` / `docs` / `test` / `chore` / `perf` / `ci`

## PR チェックリスト

- [ ] CI（lint / typecheck / test / build）が green
- [ ] テストを追加した（または不要な理由を PR 説明に書いた）
- [ ] スキーマ変更時は `docs/spec/` の該当ファイルを更新した
- [ ] changeset を追加した（`pnpm changeset`）

## fork して各社カスタムを作る場合

このリポジトリは MIT ライセンスで、fork による派生は歓迎です。例:

```
# 例: 自社用の請求書スキーマを派生
packages/schema-invoice-acme/
packages/viewer-invoice-acme/
```

本家には派生をマージせず、各社の fork で運用してください。本家は「汎用性を求めず特化を守る」方針で維持します。

詳細は [docs/fork-guide/](./docs/fork-guide/) を参照（Phase 5 で整備予定）。
