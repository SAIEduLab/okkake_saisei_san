## 変更概要

- 変更内容:
- 影響範囲:

## 必須チェックリスト（`AGENTS.md` 準拠）

- [ ] `any`・`@ts-ignore`・`@ts-expect-error`・`@ts-nocheck`・`oxlint-disable`・`eslint-disable` を使用していない
- [ ] `as unknown as`・非 null アサーション `!`・空 `catch`・`TODO` / `FIXME` を残していない
- [ ] テストの `.skip` / `.only` やアサーション削除、設定ファイル（`tsconfig*`, `.oxlintrc.json`, `package.json`）の緩和を行っていない
- [ ] 単一 HTML・完全オフライン・厳格 CSP・メモリ内保持のみが維持されている
- [ ] 個人情報・ローカル絶対パス・秘密情報が含まれていない
- [ ] `npm run verify:all` がローカルで全合格した
- [ ] 独立監査（`npm run audit` および別コンテキスト監査）を実施した
