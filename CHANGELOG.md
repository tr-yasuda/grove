# Changelog

## 0.3.0 (2026-12-26)

<!-- Release notes generated using configuration in .github/release.yml at main -->

## What's Changed
### その他の変更
* feat(search): 作業ツリーの本文を検索して一致行を開けるようにする by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/31
* feat(review): GitLab.com の公開 MR を確認して指摘を下書きに追加できるようにする by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/35
* feat(build): 失敗した Vitest のテストを履歴から探して実行前の行を確認できるようにする by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/34
* feat(workspace): セッションごとにファイルをブックマークして開き直せるようにする by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/30
* feat(build): LCOV レポートからファイルごとの未実行行を確認できるようにする by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/36
* feat(workspace): セッションごとに最近開いたファイルへ戻れるようにする by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/32
* feat(editor): JavaScript と TypeScript の定義と参照を作業ツリーから探せるようにする by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/33
* feat(editor): ファイル構造から未保存の定義にも移動できるようにする by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/29


**Full Changelog**: https://github.com/tr-yasuda/grove/compare/v0.2.0...v0.3.0

## 0.2.0 (2026-12-26)

<!-- Release notes generated using configuration in .github/release.yml at main -->

## What's Changed
### その他の変更
* perf: 起動時の差分準備を並行化し、検索と差分の再表示を早める by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/11
* build: main の検証後に開発版を配布し安定版のタグと下書きを自動作成する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/12
* feat(desktop): macOS で Grove を起動しアプリを作成できるようにする by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/14
* feat: セッションごとに Codex と Claude Code を選び、同じ会話にレビュー指摘を送れるようにする by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/13
* feat(sessions): 要対応セッションの一覧と状態別検索を追加する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/15
* feat: レビュー進捗とテスト結果を作業ツリーの版ごとに管理する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/16
* feat(plugins): Grove 用の拡張を導入してコマンドとプレビューを追加できるようにする by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/22
* feat: 分岐・競合予測・部分ステージと GitHub 連携を追加する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/17
* fix: 承認待ちでもステージの相違を確認できるようにし、依頼から統合までを試験する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/20
* feat(review): 表示中の版を記録して前回レビュー以降の変更だけを表示する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/23
* feat(github): セッションから PR のレビューと公開、Issue と Actions の確認を行えるようにする by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/21
* feat: 候補の並列生成と独立レビュー、前後比較、利用量の表示を追加する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/18
* fix: 作業先の差し替えによる誤実行とレビュー指摘の二重登録を防ぐ by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/24
* feat(release): 変更一覧を自動生成し確認済みの安定版を通常公開する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/25
* ci(release): release-please で版更新 PR を作りマージ後に安定版を公開する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/27
* fix(search): 検索ワーカーで未定義のファイルスロットを拒否する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/26


**Full Changelog**: https://github.com/tr-yasuda/grove/compare/v0.1.0...v0.2.0
