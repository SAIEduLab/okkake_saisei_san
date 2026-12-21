# AGENTS.md — おっかけ再生さん 開発・監査規約

このドキュメントは、`okkake_saisei_san`（おっかけ再生さん）を変更するすべての開発者・AI エージェントが厳守すべき規約です。

## 1. プロジェクト概要と非機能要件

- **目的**: カメラ映像（任意でマイク音声）をリアルタイムに取り込み、1秒〜10分遅らせて再生する遅延再生（タイムシフトミラー）Web アプリ。
- **成果物形態**: TypeScript からコンパイル・バンドルした JS を単一 HTML ファイル（`dist/おっかけ再生さん.html` および同一内容の `dist/index.html`）に埋め込んで配布する。
- **完全オフライン・厳格 CSP**: `default-src 'none'` / `connect-src 'none'` / `worker-src 'none'` 等を維持し、外部通信・外部 CDN・外部リソース参照を一切含めない。
- **プライバシー保護**: 映像・音声はメモリ上のみで保持し、「■ おわる」またはページ離脱（`pagehide`）時に完全破棄する。
- **想定環境**: Chromebook を含む Chrome 系ブラウザ（WebCodecs / `requestVideoFrameCallback` 対応）。
- **主要 UI・振る舞いの劣化禁止**:
  - 起動直後のライブプレビュー表示（「はじめる」を押す前に選択中カメラを確認可能）
  - カメラ切替（`deviceId` / `track.label` / `facingMode: exact` フォールバック・失敗時の自動復旧・エラー状態からの復帰・起動中プレビュー割り込み競合防止）
  - 「▶ はじめる」押下時の瞬間フリーズフレーム固定＋薄いスリガラス調演出（`.frost`）＋遅延再生1フレーム目描画時の滑らかな解除
  - 一時停止中の遅延変更に対応した再開時の再同期
  - 「■ おわる」押下時のバッファ・マイク完全破棄とライブプレビュー復帰

## 2. TypeScript 厳格開発ルール（LLM の「さぼり」全面禁止）

以下は **コンパイラ（`tsc`）・Linter（`oxlint --type-aware --deny-warnings`）・独立監査（`scripts/audit.ts`）** の三重で機械的に禁止する。

1. **`any` の全面禁止**: 明示的 `any`、暗黙 `any`、`as any`、ジェネリクス引数への `any` 混入を一切認めない。外部・不明な値は `unknown` として受け取り、型ガードで絞り込む。
2. **型エラー抑止コメント禁止**: `@ts-ignore` / `@ts-expect-error` / `@ts-nocheck` の使用を禁止する。
3. **Lint 無効化コメント禁止**: `oxlint-disable` / `eslint-disable` / `biome-ignore` 等の使用を禁止する。
4. **危険な型アサーション禁止**: `as unknown as`、`as never as`、および非 null アサーション `!`（`value!`）の使用を禁止する。DOM 要素や配列要素は `instanceof` や `undefined` チェックで安全に絞り込む。
5. **空 `catch` の禁止**: 例外の握り潰しを禁止する。リソース解放などやむを得ないクリーンアップ処理のみ `src/media.ts` の `ignoreCleanupError()` / `ignorePromiseError()` に集約する。
6. **未処理 Promise の禁止**: 非同期呼び出しは必ず `await` するか、`ignorePromiseError()` 等で明示的に処理する。
7. **危険な実行・HTML 注入禁止**: `eval()`、`new Function()`、`innerHTML`、`outerHTML`、`document.write` を禁止する。
8. **未完成コード・さぼり残置禁止**: `TODO` / `FIXME` / `HACK` / `XXX` コメント、仮実装・スタブ放置を禁止する。
9. **テストの弱体化禁止**: `.skip(` / `.only(` / `test.fixme(` / `it.todo(` の使用、アサーション削除、カバレッジ閾値低下を禁止する。
10. **本番コードでのデバッグ残置禁止**: `src/` 配下での `console.*` と `debugger` を禁止する。

## 3. バージョン管理方針

- **固定せず下限追従**: `package.json` の全 `devDependencies` は導入時点の最新バージョンを下限（`>=<version>`）として指定し、上限や完全固定を行わない。
- **ロックファイル不採用**: `package-lock.json`（および `yarn.lock` / `pnpm-lock.yaml` / `npm-shrinkwrap.json` / `bun.lock` 等）は作成・コミットしない（`.gitignore` 管理）。インストール時は `npm install --no-package-lock` を使用する。
- **ランタイム外部依存ゼロ**: `package.json` の `dependencies` は常に空（`{}`）とし、`optionalDependencies` / `peerDependencies` も追加しない。
- **Node.js 要件**: `engines.node` は `>=` 下限指定で管理する。
- **TypeScript 7 互換**: `alwaysStrict`、`baseUrl`、`outFile`、`ignoreDeprecations` など廃止・回避オプションを `tsconfig*.json` に入れない。
- **トレードオフ管理**: 下限 `>=`・ロックファイル不採用により CI ジョブ間や日時で最新依存が変動し得るリスクを受容する代わりに、ランタイム外部依存ゼロ・GitHub Actions の最小権限（`contents: read`, `persist-credentials: false`）・Dependabot 週次更新・週次スケジュール CI・CodeQL・`npm audit` で安全性を担保する。

## 4. 独立監査フロー（必須）

実装の自己確認だけで完了とみなさず、**必ず独立監査を通す**。

1. **機械的独立監査（ローカル & CI 独立ジョブ）**
   - `npm run audit`（`scripts/audit.ts`）を実行し、以下の全カテゴリが合格することを確認する：
     - **設定改ざん・緩和監査**: `tsconfig*.json`・`.oxlintrc.json`・`package.json`・ロックファイル不在の検証
     - **ソース禁止パターン監査**: 字句解析ベースでの `any`・抑止コメント・危険アサーション・空 `catch`・`.skip` 等の検出
     - **配布成果物監査**: `dist/おっかけ再生さん.html` と `dist/index.html` の一致・CSP 完全一致・外部 URL ゼロ・DOM ID 整合
     - **必須テスト存在・非空監査**: 全必須テストファイルとアサーションの存在確認
     - **パブリック公開情報監査**: ローカル絶対パスやトークン・秘密情報の混入ゼロ確認
2. **別コンテキスト独立監査（レビュー手順）**
   - 実装担当とは別コンテキストの監査担当（サブエージェントまたは別レビュアー）が、変更差分および主要設定を確認し、次を独立に判定する：
     - `tsconfig*` / `.oxlintrc.json` / `package.json` / `.github/workflows/*` に緩和・抜け道が追加されていないか
     - 禁止パターンや実質的な回避（型定義の過剰な広域化、例外の無言無視など）がないか
     - 仕様（ライブプレビュー、カメラ切替、スリガラス演出、遅延再生、一時停止・再開、CSP）の劣化がないか
     - テストが実際に挙動を検証しており、形骸化していないか
     - パブリックリポジトリ公開に不適切な情報（個人情報・ローカル環境固有パス・秘密情報）がないか
3. **CI ゲート**: GitHub Actions の `independent-audit` ジョブを含む全ワークフローが緑でなければ、マージ・リリースしてはならない。

## 5. 必須チェックと完了定義（DoD）

変更時は必ず以下をすべてエラーゼロ・警告ゼロで通過させること。

```bash
npm run verify:all
```

個別実行コマンド：
- `npm run typecheck`: アプリ・Node 双方の厳格型チェック
- `npm run lint`: `oxlint --type-aware --deny-warnings`
- `npm run build`: TypeScript → 単一 HTML ビルド（`dist/おっかけ再生さん.html`, `dist/index.html`）
- `npm run audit`: 独立監査スクリプト実行
- `npm run test:coverage`: ユニット・結合・監査自己テスト・成果物テスト（`src/pure.ts` カバレッジ閾値必須）
- `npm run test:e2e`: Chromium 仮想カメラ・仮想マイクによる実ブラウザ E2E テスト

## 6. パブリックリポジトリ運用・セキュリティ規約

- このリポジトリは GitHub 上のパブリックリポジトリ（`SAIEduLab/okkake_saisei_san`）として公開している。
- `main` ブランチ保護で CI 全 7 ジョブを必須ステータスチェックとし、`force push` とブランチ削除を禁止している。CI アーティファクト保持期間は `3` 日（`retention-days: 3`）とする。
- GitHub 公式 noreply 以外の個人メールアドレス、氏名、OS ユーザー名、端末名、ユーザー固有のローカル絶対パス、電話番号・住所等の個人情報、API キー、アクセストークン、証明書等をコミットしてはならない。
- コミット時の Author / Committer メールは GitHub 公式 noreply（`users.noreply.github.com`）を維持すること。
- Windows PowerShell でスクリプト実行ポリシーにより `npm` / `npx` が制限される場合は `npm.cmd` / `npx.cmd` を使用すること。
- リモートリポジトリへの `git push` や公開設定変更は、ユーザーの明示的な指示があるまで実行しない。
- 設定緩和や監査ルール変更を行う場合は、理由を明確に示し、独立監査で妥当性を検証すること。
