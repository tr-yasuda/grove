# Grove / 開発記録

## 判断

- [IntelliJ](https://www.jetbrains.com/help/idea/searching-everywhere.html) の横断検索、[Conductor](https://www.conductor.build/docs) の独立した作業領域、[VS Code](https://code.visualstudio.com/docs/sourcecontrol/staging-commits) のファイル単位の確認を参考にした。会話とレビューを左右に並べ、依頼したまま対象コードを追えるようにする。
- Tauri + Rust なら配布サイズを抑えやすい。今回は Rust がなく、Linux WebKit と Chromium の差もあるため Electron + Node を採用。Monaco、PTY、SQLite、プロトコル試験を同じ言語で扱う。代償は配布サイズとChromiumの更新管理。ブラウザ常駐サーバー案はローカルシェルへのネットワーク経路を増やすため避ける。
- CLI テキスト解析より、承認と thread ID を明示できる App Server を採用。各ターンのプロセスを独立させ、会話継続には保存した ID を使う。
- 新規作業は必ず HEAD から分岐。元の未コミット差分を持ち込まない。履歴は private ref で保護した tree を参照。archive は表示だけを変更する。

## セッションごとの実行先

Grove の画面から行コメントを同じ会話へ送り、承認の失効と送達不明を追跡するため、Codex App Server と [Claude Code の標準入出力](claude.md) を共通のターン管理につなぐ。対話 CLI を端末で直接使う方法では、Grove から承認の対象や送達を判定できない。端末で起動した CLI は独立して扱う。

SQLite のバージョン 4 ではセッションと登録途中の作業ツリーに実行先を保存する。旧データはすべて Codex とし、既存の会話 ID を保つ。以前のアプリはバージョン 4 の DB を開けない。切り戻す場合は Grove を終了し、現在のプロファイルと作業ツリーを保全して、更新前に退避したプロファイルを別の場所で旧版から開く。更新後の会話やレビューは旧版には移らない。

## 計画

1. 公式仕様照合、Git 隔離、永続化と復旧
2. セッションから差分、コメント、再依頼までを接続
3. 検索、キーバインド、ファイル、端末
4. 実プロセス試験と代替プロバイダーによる UI 回帰、残課題の記録

## 実装境界と状態遷移

- `src/main.ts` と `desktop.ts` が Electron を起動する。renderer はローカルの配布物だけをロードし、Node 統合を無効化。preload が公開する invoke と購読を経由する。main は送信元フレーム・URL と公開メソッドを照合する。ポートを開かない。
- `src/persistence/lease.ts` はセッション DB と別のファイルに排他トランザクションを保持する。通常の Electron singleton はテスト環境でソケットを開けなかった。SQLite によるプロファイル単位の排他なら、別プロセスの稼働中に復旧処理が走るのを防ぎ、強制終了後も OS がロックを解放する。ローカルディスクを想定。
- `src/service.ts` は機能を組み合わせる。実行中のターンと終了待ちは `src/modules/execution/TurnCoordinator.ts`、Git 所有権を確認してから使うコマンドは `src/modules/workspace/api.ts` に集約。終了時は作成・保存・スナップショット記録が終わるまで DB を閉じない。
- セッション状態は `src/modules/sessions/lifecycle.ts`、レビュー位置の照合と送信記録は review、活動ログとチェックポイントは activity に置く。Store は単一接続でこれらの更新を同じトランザクションにまとめる。スキーマ移行と復旧は `src/persistence/migrations.ts` が担う。SQL の結果と保存コメントを Zod で検証する。Drizzle 0.45.4 には node:sqlite 用のエクスポートがないため、RC や別のネイティブ依存への移行は見送った。SQL 文そのものの型保証はない。
- Codex の通信、承認、活動変換は codex、Git の操作は git、プロセス実行とタスク検出は build、PTY は terminal に分離。ターン ID の確定前に届いたイベントは上限付きで保留する。別ターンからの承認要求は拒否する。
- React は `ui/features` 配下の機能ごとに画面、イベント、テストを配置。共通部品と型付き IPC は `ui/shared`。Tailwind は Vite で CSS を生成し、Monaco と xterm に影響する全体リセットを避ける。日時のタイムゾーン処理は Intl に委ねる。
- `test/architecture.test.ts` が TypeScript の構文木から実行時の依存を調べ、レンダラーからの Node・バックエンド参照とバックエンドのモジュール間循環を拒否する。診断ログは loglevel を使う。永続化失敗時はセッション ID とエラー種別だけを診断に残す。復旧履歴は別途ローカル DB に保存される。

| 起点                    | 契機                       | 遷移先と副作用                                                     |
| ----------------------- | -------------------------- | ------------------------------------------------------------------ |
| 新規                    | worktree 作成成功          | ready。cwd は一意                                                  |
| ready、完了、失敗、中断 | 送信                       | running。同一 ID の実行枠を最初の await より前に予約。別 ID は並列 |
| running                 | 承認・質問                 | waiting。応答は要求 ID とセッション ID を照合                      |
| waiting                 | 応答・撤回                 | 未処理の要求がなくなれば running                                   |
| 実行中                  | turn 完了                  | completed。成功時のみレビュー送信済みフラグを更新                  |
| 実行中                  | 例外・通信切断             | failed。未送信コメントを残す                                       |
| 実行中                  | 中断確認、次回起動時の復旧 | interrupted。承認は再利用しない                                    |
| 非実行中                | アーカイブ                 | 状態と独立したフラグを変更。復元まで実行不可                       |

この実装では [Quint・Lean 4 と実装の照合](../specs/README.md) を追加。有限範囲の安全性を検査し、通信と DB の境界は故障注入で補う。

## 開発中の見直し

1. 同じ初期内容に対する同時保存を再現し、作業ツリー単位で保存と snapshot を直列化。元の index が変わらないことをテストした。
2. 状態変更の通知をまとめると高速なターンの running が描画されない場合がある。チェックポイントの更新時刻も再取得の契機にした。
3. 単純な全件ソートをやめ、検索結果を上位60件に限定。長いツリーの全件 DOM 化をやめ、画面の前後だけを描画する。端末を非表示にしても、そのセッションの xterm はウィンドウ内で保持する。
4. Chromium の試験に続き、Electron を別プロセスで2回起動するテストを追加。プロファイル排他は強制終了を伴う独立した試験でも確認した。

## 設計レビューと採否

- [IntelliJ のツールウィンドウ](https://www.jetbrains.com/help/idea/tool-windows.html) と [横断検索](https://www.jetbrains.com/help/idea/searching-everywhere.html) では、作業中の入力先を見失わず移動できる点を重視した。F6 と Shift+F6、矢印による区切り線の操作、ダイアログ終了後のフォーカス復帰を追加。コマンドのみの検索では履歴やファイルを取得しない。横断検索では Worker に索引を保ち、単調増加する SQLite の seq を使って追加分だけ取得する。履歴に更新・削除を導入するなら索引の破棄も必要になる。
- [Local History](https://www.jetbrains.com/help/idea/local-history.html) から外部の書き換えと自分の編集中の変更を別に確認できる点を採用した。定期的に実ファイルへ自動保存するとエージェントと競合する。IndexedDB へ基準の本文と編集内容を保存し、基準が異なる場合は比較用の読み出しに限る。永続化完了前の強制終了は保証できない。比較元と比較先が確定した差分だけをセッション切替時の暫定表示に使う。
- [Codex の worktree](https://developers.openai.com/codex/app/worktrees/) と [Conductor](https://www.conductor.build/docs) を参考に、ブランチの切り替えに伴う stash と自動復元を避け、作業場所を固定。占有するディスクは増える。ユーザーの変更を誤って削除しないため、自動破棄を行わない。Git の ref と外部のサービスは共有される。
- [GitHub のレビュー](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/reviewing-changes-in-pull-requests/reviewing-proposed-changes-in-a-pull-request) は複数の指摘をまとめて確定できる。エージェントへの依頼では外部実行も起こるので、送信直前の tree と選択内容の照合、完了時の一括確定、結果不明時の確認を追加した。自動再試行や行番号だけでの付け替えは行わない。対象版が変わった場合、未送信の下書きだけを明示確認で引き継げる。比較元、対象側、パス、抜粋を保持し、旧版と新版の両方を照合してから新しいIDで保存する。
- [Electron の推奨事項](https://www.electronjs.org/docs/latest/tutorial/security) を基に、Node は main、独立した preload とレンダラー、ローカル CSP、フレームと呼び出し先の検査、外部ページと許可要求の拒否を採用した。汎用 IPC は個別の型検証が不足する。作業ツリーの実行ファイルやターミナルは利用者権限で動き、信頼境界が異なる。リポジトリを開く段階で Git の設定、フック、フィルターにも注意。
- [JetBrains の互換性の説明](https://plugins.jetbrains.com/docs/intellij/plugin-compatibility.html) と配布メタデータを照合した。JVM のホスト環境追加は配布、認証、更新の責務が重なる。利用者の選択どおり、Grove 内の機能を単独で実装する。IDEA のコードやアイコンは含めない。UI のアイコンは react-icons の Material Design を使う。
- 終了時は新規実行を拒否し、受理済みの保存と作成、実行中ターンの中断・ログ・最終チェックポイントを待ってからプロファイルを解放する。クラッシュの場合は次回起動時に WAL とスキーマを検査し、中断状態へ遷移する。プロセス強制終了と外部サービスの処理は同一トランザクションに含められない。

## 起動とレビューの待ち時間

起動時に最初の差分を早く表示するため、作業ツリーの検査中に比較エディターを準備する。変更がない場合も読み込みが発生する。画面から作業ツリーを検査するときは Git の並列読み込み設定に従う。並行ターンでスナップショットを作るときは、検索との競合を抑えるため並列読み込みを無効にする。どちらも専用の一時インデックスを使う。

セッションを切り替えて前回の差分を復元した場合は、150 ms 後に外部の変更を再検査する。1万ファイルの試験で検索と切替の1往復が平均約130 ms だったため、同じ速さで移動を続ける間は途中の走査を取り消せるようにした。初回表示、明示的な更新、保存、ターン変更は待たせない。

同じ比較でファイルを往復するときは、直前の1件の本文を UTF-16 換算で合計8 MiBまで保持する。セッション、比較元と対象版、改名前後のパスが一致するときだけ再利用する。変更箇所だけを先に送る案は、全文を使った行選択と既存コメントへの移動を維持するため見送った。編集用の読み込み、保存、レビュー送信時の照合には保持した本文を使わない。

検索は次の描画を待たずに同じタスク内の入力をまとめ、Worker の処理中は最新の入力だけを次の検索に渡す。入力中の CPU 負荷が増える場合はフレーム単位の集約に戻せる。これらの変更は Git の保存形式と DB に影響せず、旧版に戻す際にデータ移行は不要。

## 依存の取得と更新

GitHub Actions は全てコミット SHA で指定し、ジョブごとの読み取り権限だけを与える。checkout の認証情報は残さない。リポジトリ設定によるブランチ保護や組織の Actions ポリシーはこのワークフローでは設定しない。

依存関係は [pnpm の設定](../pnpm-workspace.yaml) と [ロックファイル](../pnpm-lock.yaml) で管理する。Corepack が読む `packageManager` には pnpm のバージョンと SHA-512 を固定する。

- **解決時**　直接依存は完全バージョンで保存する。`minimumReleaseAge` は10,080分（7日）。公開後7日を経ていない版へのフォールバックは認めない。`trustPolicy: no-downgrade` で過去のリリースより公開元の信頼レベルが下がった版を拒否する。間接依存による Git や任意 URL からの取得も制限する。[pnpm の依存解決設定](https://pnpm.io/settings/dependency-resolution)を参照。
- **導入時**　`pnpm install --frozen-lockfile --ignore-scripts` を使い、インストール時のスクリプトを停止する。pnpm のストア整合性検査を有効にする。ネイティブビルドは `allowBuilds` で明示した node-pty 1.1.0 だけを別工程で行う。バージョン変更時にはスクリプトを再確認する。[pnpm のビルド設定](https://pnpm.io/settings/build)を参照。
- **更新時**　`package.json`、`pnpm-workspace.yaml`、`pnpm-lock.yaml` の差分を一緒に確認し、Dependabot の更新も同じ検査を通す。`pnpm audit signatures` でレジストリの署名を検証し、`pnpm audit --audit-level high` で監査時点で既知の深刻度 High 以上の脆弱性を検査する。新しい版が選べない場合は、公開日、配布元、署名の変化を確認する。
- Monaco 内の DOMPurify は直接依存と同じ版に統一し、Quint が依存する tar は 8.1.9 に固定した。Quint の既定範囲を超えるため、更新時は再度仕様検査を実行する。Grove はローカルの TypeScript バックエンドを使い、Quint の追加バイナリ取得機能は使わない。
- Electron 本体は初回に別途取得する。Nix 環境では nixpkgs のバイナリを使う。Node、OS、ブラウザー、JDK も含む完全再現ビルドは未達。

### pnpm 移行時の判断

2026年12月25日時点で旧ロックに公開後7日未満の版が5件あった。待機期間を維持し、DOMPurify 3.5.1、marked 18.4.2、fast-xml-parser 5.12.1 と間接依存の fast-xml-builder 1.3.2、is-unsafe 2.0.3 を選択した。将来の更新時には XML の間接依存の固定が引き続き必要か確認する。

開発用の Quint → @octokit/request → @octokit/endpoint のうち `@octokit/endpoint@9.0.6` だけを `trustPolicyExclude` に指定した。以前の公開版にあった来歴証明をこの版で確認できず、pnpm が解決を拒否したため。移行前の `package-lock.json`と SHA-512 が一致することを確認した。これは従来と同じ内容であることの確認に限られ、公開元の来歴を証明するものではない。Quint の更新時は、この例外を外して再解決する。

## Linux の配布と更新

一般 Linux では Electron を同梱し、NixOS では同じ版の nixpkgs Electron で起動する。一般 Linux 用バイナリは NixOS 標準のライブラリ配置では起動できないため、両方でアプリ本体、PTY、依存のライセンスを同じ手順で組み立て、実行環境だけを分ける。Nix の入力を更新するときは Electron の版を照合し、PTY と再起動を再検証する。

GitHub Actions のビルドは読み取り権限で実行し、Linux と Nix 双方の検証に成功した push の配布ジョブだけに書き込み権限を与える。main は PR 経由で更新するため、版と変更履歴は事前に Git の履歴から作り、マージしたコミットにタグを付ける。開発版はコミットごとに一意なタグを使い、古い実行が後から成功しても development を巻き戻さない。Nix の世代とアプリ内更新が競合しないように、更新は利用者が版を選んで行う。両形式ともアプリ名と保存先を維持する。保存形式を変更した場合は旧版との互換性を検証し、[プロファイルの復旧方法](release.md#更新と復旧) をリリースに記載する。

## macOS のローカルビルド

Linux と同じアプリ本体を `--app-only` で組み立て、Electron のフレームワーク内のリンクを保つため ditto で複製したバンドルに配置する。新たな配布ツールを追加せず、依存の選別とライセンス収集を共用する。PTY はビルド済みバイナリの実行権限に依存せず、対象の Mac 上でヘルパーごと再構築する。Finder 起動時にもシェルの初期化ファイルを実行せず、既存の PATH の末尾に標準の検索先だけを追加する。プロファイル名と DB 形式は維持し、以前のビルドに戻すときは終了後にアプリだけを入れ替える。

macOS では `pnpm run package:mac` 後に `node test/native.ts` と `sh test/staged-mac.sh` を実行する。後者はアプリの一時コピーに試験用の入口を設定して再署名し、実際の端末とセッション復元を検査する。Finder からの起動と実サービスでの認証は別途確認する。

## GitHub.com との接続

[GitHub の操作](github.md)はセッションから明示的に開く。Grove がトークンを保管する方式は採らず、[gh api](https://cli.github.com/manual/gh_api) に REST と GraphQL の認証を任せる。追加の npm 依存はない。GitHub CLI の導入と更新は利用者が担う。GitHub.com の API に宛先を限定し、投稿本文は標準入力で渡す。Git の送受信は remote の設定を独立に確認する。

PR の表示には GitHub が返した差分を使う。ローカルのブランチ比較では [PR と比較の基点が異なる場合](https://docs.github.com/en/pull-requests/reference/pull-requests) がある。取得の前後で両端の版を検査し、[レビュー投稿](https://docs.github.com/en/rest/pulls/reviews#create-a-review-for-a-pull-request) の前にも対象行の抜粋を照合する。[マージ](https://docs.github.com/en/rest/pulls/pulls#merge-a-pull-request) では GitHub にも期待する head SHA を渡す。base ブランチや gh の認証アカウントの読み取りと投稿は別のリクエストなので、直前の検査後の変更までは排除できない。

既存の DB に関連付け、操作の確認記録、初期下書きを格納する3表を追加する。Issue の題名と本文を作成時に取得し、登録待ちのセッションと同じトランザクションで初期下書きを保存する。画面が閉じても登録の復旧に使えるよう、依頼欄への保存を確認するまで残す。操作前にセッションごとの確認記録を保存し、送信前の検査で止めた場合、認証・権限・対象のエラー（401、403、404）や [REST の入力エラー](https://docs.github.com/en/rest/pulls/reviews#create-a-review-for-a-pull-request)（422）で拒否された場合、[マージ API が 405 または 409 で拒否した場合](https://docs.github.com/en/rest/pulls/pulls#merge-a-pull-request)、画面が成功応答を受け取って下書きの処理を終えた場合に消す。GitHub で成功しても画面に結果が届く前に終了すると送信済みの下書きが残るため、画面からの受領通知を待つ。強制終了後も残った記録については、再送前に結果の確認が必要になる。下書きは編集ごとに識別子を更新し、SQLite の確認記録には下書き本文を複製せず識別子だけを添える。再起動後に反映済みと確認した場合も、同じセッションの識別子が一致する下書きだけを消す。識別子がない以前の記録では下書きを残す。旧版に戻す際は処理中の操作を終え、結果不明の操作を確認してから終了する。旧版は追加の表を参照しない。Git に作成したコミット、GitHub 上の操作は切り戻しても残る。

## プラグインの配布と実行

[API 1](plugins.md) は配布元が用意した静的カタログと単体ファイルを扱う。Grove の本体を配布し直さず、第三者が同じ形式で公開できる。カタログは利用者が選んだときだけ取得し、メインプロセスから認証なしの HTTPS で読み込む。検索語やセッションの内容を配布元へ送らない。

本体への直接 import は、プラグインが画面の IPC を通して端末や書き込み操作に到達するため避けた。専用の sandbox 付きフレームから使い捨ての Worker を起動し、許可した値をコピーして渡す。フレームには同一オリジンの権限を与えず、CSP で固定の起動コードと blob Worker だけを許す。コマンド結果は開始時のセッションと比較版が一致する間だけ表示する。独立した OS プロセスやメモリの上限は保証しない。Markdown の変換結果の無害化は拡張に委ねず、Grove が担当する。

セッション DB の変更はない。依頼やレビューの下書きが localStorage の容量不足で保存できなくなるのを防ぐため、プラグインの現行版・旧版・設定は専用の IndexedDB に保存する。同じトランザクションで読み込み時の値と照合し、書き込みの完了後に画面へ反映する。初回は localStorage の `grove.plugins` を検証して移し、保存が完了し、移行元が変わっていない場合に限り旧キーを削除する。検証・移行に失敗した場合は元データを残して拡張を停止する。プラグイン機能のない旧版に戻しても専用 DB は残る。拡張ごとの切り戻しは直前のパッケージを再確認して行う。
