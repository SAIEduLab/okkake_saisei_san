# おっかけ再生さん

完全オフライン・単一 HTML ファイルで動作する遅延再生（タイムシフトミラー）Web アプリです。
カメラ映像（任意でマイク音声）をメモリ上に一時記録し、1秒〜10分遅らせて表示できます。学校の体育・ダンスなどの実技確認やフォームチェックでの利用を想定しています。

## 主な機能

- **はじめる前のライブプレビュー**: 起動直後から選択中カメラの映像を表示し、画角を確認してから録画を開始できます。
- **カメラ切替**: プレビュー中・録画中・エラー画面のいずれからも切り替え可能です。`deviceId` が空になるブラウザ環境でも `track.label` 照合と `facingMode` 切替で対応し、失敗時は元カメラへ自動復旧します。
- **スリガラス調演出**: 「▶ はじめる」を押した瞬間の映像を静止画として固定し、薄いスリガラス調のぼかしとカウントダウンを表示します。遅延再生の最初の1フレームが描かれた瞬間に滑らかに晴れます（OS のモーション軽減設定に対応）。
- **遅延時間設定**: 1秒〜10分（600秒）の範囲で稼働中・一時停止中にも変更できます。
- **音声対応（任意）**: 48kHz モノラルで遅延再生します。ハウリング防止のためマイクの直接モニタリングは無音化されています。
- **一時停止／再開**: 「Ⅱ とめる」で録画と再生を同時に停止し、「▶ つづける」で止めた位置の続きから再生します（一時停止中の遅延変更にも対応）。
- **動的解像度最適化**: `ideal: 1280×720` を基準に、実カメラ解像度に応じて720p枠内・偶数ピクセルへ自動調整します。

## プライバシーとセキュリティ

- **完全オフライン**: 厳格な CSP（`default-src 'none'`, `connect-src 'none'`, `worker-src 'none'` 等）により外部通信を遮断しています。
- **データ非保存**: 映像・音声はメモリ上のみで扱い、「■ おわる」やページ離脱時に破棄します。
- **ランタイム外部依存ゼロ**: 配布用 HTML は外部スクリプト・外部フォント・外部画像を一切読み込みません。

## 推奨環境

- Chrome 系ブラウザ（Chromebook 含む）— WebCodecs（`VideoEncoder` / `VideoDecoder`）および `requestVideoFrameCallback` 対応環境
- 開発環境: Node.js `>=26.15.1` / npm（`dependencies` なし）

## 開発・検証コマンド

```bash
npm install --no-package-lock
npm run typecheck      # TypeScript 厳格型チェック（app / node 分離）
npm run lint           # oxlint 型情報付き Lint（警告ゼロ必須）
npm run build          # TS -> 単一 HTML 生成（dist/おっかけ再生さん.html, dist/index.html）
npm run audit          # 独立監査スクリプト（設定緩和・禁止構文・CSP・成果物・漏洩検査）
npm run test:coverage  # ユニット・モック結合・監査自己テスト・成果物テスト
npm run test:e2e       # Chromium 仮想カメラ・仮想マイク E2E テスト
npm run verify:all     # 上記すべてを一括実行
```

※ Windows の PowerShell でスクリプト実行ポリシーにより `npm` が制限されている場合は `npm.cmd` / `npx.cmd` を使用してください。

## 開発規約と独立監査

- すべての開発規約・禁止事項（`any` 全面禁止、抑止コメント禁止、危険アサーション禁止、空 `catch` 禁止、さぼり防止）および独立監査フローは [AGENTS.md](./AGENTS.md) に定義しています。
- 各種ツール・開発依存パッケージはバージョンを固定せず、現在バージョンを下限（`>=`）として継続アップデートする運用です。`package-lock.json` はコミットしません。

## GitHub Actions CI

- **CI（`.github/workflows/ci.yml`）**: `push` / `pull_request` / 手動実行 / 週次スケジュールで以下を検証します。
  - `typecheck-and-lint`（Ubuntu / Windows）
  - `independent-audit`（独立ジョブ）
  - `unit-and-integration`（Ubuntu / Windows・カバレッジ保存）
  - `e2e-chromium`（仮想カメラ・仮想マイク実ブラウザ検証）
  - `build-reproducibility`（2回ビルドの SHA-256 一致確認・配布 HTML アップロード）
- **Security（`.github/workflows/security.yml`）**: CodeQL 解析および `npm audit`。

## ライセンス

[MIT No Attribution (MIT-0)](./LICENSE)
