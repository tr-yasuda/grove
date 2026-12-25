# Grove / 開発記録

## 判断
- [IntelliJ](https://www.jetbrains.com/help/idea/searching-everywhere.html) の横断検索、[Conductor](https://www.conductor.build/docs) の独立した作業領域、[VS Code](https://code.visualstudio.com/docs/sourcecontrol/staging-commits) のファイル単位の確認を参考にした。会話とレビューを左右に並べ、依頼したまま対象コードを追えるようにする。
- Tauri + Rust なら配布サイズを抑えやすい。今回は Rust がなく、Linux WebKit と Chromium の差もあるため Electron + Node を採用。Monaco、PTY、SQLite、プロトコル試験を同じ言語で扱う。代償は配布サイズとChromiumの更新管理。ブラウザ常駐サーバー案はローカルシェルへのネットワーク経路を増やすため避ける。
- CLI テキスト解析より、承認と thread ID を明示できる App Server を採用。各ターンのプロセスを独立させ、会話継続には保存した ID を使う。
- 新規作業は必ず HEAD から分岐。元の未コミット差分を持ち込まない。履歴は private ref で保護した tree を参照。archive は表示だけを変更する。
## 計画
1. 公式仕様照合、Git 隔離、永続化と復旧
2. セッションから差分、コメント、再依頼までを接続
3. 検索、キーバインド、ファイル、端末
4. 実プロセス試験と代替プロバイダーによる UI 回帰、残課題の記録

## 実装境界と状態遷移

- `src/main.ts` と `desktop.ts` が Electron を起動する。renderer はローカルの配布物だけをロードし、Node 統合を無効化。preload が公開する invoke と購読を経由する。main は送信元フレーム・URL と公開メソッドを照合する。ポートを開かない。
- `src/lease.ts` はセッション DB と別のファイルに排他トランザクションを保持する。通常の Electron singleton はテスト環境でソケットを開けなかった。SQLite によるプロファイル単位の排他なら、別プロセスの稼働中に復旧処理が走るのを防ぎ、強制終了後も OS がロックを解放する。ローカルディスクを想定。
- `src/service.ts` が実行の調停、`store.ts` が SQLite WAL とスキーマを管理。空の DB の初期化はトランザクションで行い、未知の user_version を開かない。UI 設定と入力欄の下書きは localStorage、Git の実体は worktree とオブジェクト DB、モデル会話の継続には Codex 側の保存領域も必要。
- `src/codex.ts` が JSONL を汎用イベントに変換。プロバイダーの実装は現在1種類。別の実装を追加するときは、Service の生成部分と画面の機能表示を対応させる。機能の有無を広告するだけのプロバイダー選択画面は設けていない。
- `src/git.ts` が Git と楽観的な保存検査、`shell.ts` が PTY を担当。React の Activity、Palette、Tree、Code、Terminal は履歴、検索、一覧、コード、端末を分担する。Git と Codex は非同期の子プロセス。検索は Worker 内で上位60件を保持し、ツリーは表示範囲を描画する。Monaco と xterm は遅延ロード。

| 起点 | 契機 | 遷移先と副作用 |
|---|---|---|
| 新規 | worktree 作成成功 | ready。cwd は一意 |
| ready、完了、失敗、中断 | 送信 | running。同一 ID の実行枠を最初の await より前に予約。別 ID は並列 |
| running | 承認・質問 | waiting。応答は要求 ID とセッション ID を照合 |
| waiting | 応答・撤回 | 未処理の要求がなくなれば running |
| 実行中 | turn 完了 | completed。成功時のみレビュー送信済みフラグを更新 |
| 実行中 | 例外・通信切断 | failed。未送信コメントを残す |
| 実行中 | 中断確認、次回起動時の復旧 | interrupted。承認は再利用しない |
| 非実行中 | アーカイブ | 状態と独立したフラグを変更。復元まで実行不可 |

この実装では [TLA+ と実装の照合](../specs/README.md) を追加。有限範囲の安全性を検査し、通信と DB の境界は故障注入で補う。

## 開発中の見直し

1. 同じ初期内容に対する同時保存を再現し、作業ツリー単位で保存と snapshot を直列化。元の index が変わらないことをテストした。
2. 状態変更の通知をまとめると高速なターンの running が描画されない場合がある。チェックポイントの更新時刻も再取得の契機にした。
3. 単純な全件ソートをやめ、検索結果を上位60件に限定。長いツリーの全件 DOM 化をやめ、画面の前後だけを描画する。端末を非表示にしても、そのセッションの xterm はウィンドウ内で保持する。
4. Chromium の試験に続き、Electron を別プロセスで2回起動するテストを追加。プロファイル排他は強制終了を伴う独立した試験でも確認した。

## 設計レビューと採否

- [IntelliJ のツールウィンドウ](https://www.jetbrains.com/help/idea/tool-windows.html) と [横断検索](https://www.jetbrains.com/help/idea/searching-everywhere.html) では、作業中の入力先を見失わず移動できる点を重視した。F6 と Shift+F6、矢印による区切り線の操作、ダイアログ終了後のフォーカス復帰を追加。コマンドのみの検索では履歴やファイルを取得しない。横断検索では Worker に索引を保ち、単調増加する SQLite の seq を使って追加分だけ取得する。履歴に更新・削除を導入するなら索引の破棄も必要になる。
- [Local History](https://www.jetbrains.com/help/idea/local-history.html) から外部の書き換えと自分の編集中の変更を別に確認できる点を採用した。定期的に実ファイルへ自動保存するとエージェントと競合する。IndexedDB へ基準の本文と編集内容を保存し、基準が異なる場合は比較用の読み出しに限る。永続化完了前の強制終了は保証できない。比較元と比較先が確定した差分だけをセッション切替時の暫定表示に使う。
- [Codex の worktree](https://developers.openai.com/codex/app/worktrees/) と [Conductor](https://www.conductor.build/docs) を参考に、ブランチの切り替えに伴う stash と自動復元を避け、作業場所を固定。占有するディスクは増える。ユーザーの変更を誤って削除しないため、自動破棄を行わない。Git の ref と外部のサービスは共有される。
- [GitHub のレビュー](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/reviewing-changes-in-pull-requests/reviewing-proposed-changes-in-a-pull-request) は複数の指摘をまとめて確定できる。エージェントへの依頼では外部実行も起こるので、送信直前の tree と選択内容の照合、完了時の一括確定、結果不明時の確認を追加した。自動再試行や行番号だけでの付け替えは行わない。差分が同じでもリポジトリ全体が変わると付け直しが必要。
- [Electron の推奨事項](https://www.electronjs.org/docs/latest/tutorial/security) を基に、Node は main、独立した preload とレンダラー、ローカル CSP、フレームと呼び出し先の検査、外部ページと許可要求の拒否を採用した。汎用 IPC は個別の型検証が不足する。作業ツリーの実行ファイルやターミナルは利用者権限で動き、信頼境界が異なる。リポジトリを開く段階で Git の設定、フック、フィルターにも注意。
- [JetBrains の互換性の説明](https://plugins.jetbrains.com/docs/intellij/plugin-compatibility.html) と配布メタデータを照合した。JVM のホスト環境追加は配布、認証、更新の責務が重なる。利用者の選択どおり、Grove 内の機能を単独で実装する。IDEA のコードやアイコンは含めない。UI のアイコンは react-icons の Material Design を使う。
- 終了時は新規実行を拒否し、受理済みの保存と作成、実行中ターンの中断・ログ・最終チェックポイントを待ってからプロファイルを解放する。クラッシュの場合は次回起動時に WAL とスキーマを検査し、中断状態へ遷移する。プロセス強制終了と外部サービスの処理は同一トランザクションに含められない。
