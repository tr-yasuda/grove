# Changelog

## 0.3.0 (2027-01-01)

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
* feat(editor): 編集中の Java ファイルを JDK で型検査できるようにする by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/39
* feat(editor): 定義や参照の検索結果から別ファイルの該当位置を開く by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/38
* feat(editor): 選択した HTTP リクエストをローカルの開発サーバーへ送る by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/43
* feat(search): 作業ツリーや変更ファイルから TODO と FIXME を探す by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/41
* feat(build): 履歴から現在の作業ツリーでタスクを再実行できるようにする by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/42
* feat(editor): ファイルの改行コードを確認して LF と CRLF を切り替える by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/46
* feat(editor): 未保存の XML に XPath 式を実行して結果を調べる by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/47
* feat(editor): 作業ツリーの ESLint で未保存の JavaScript と TypeScript を検査する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/45
* feat(build): JUnit XML から失敗したテストと例外を確認できるようにする by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/40
* feat(review): 差分の行を変更したコミットとその変更を調べる by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/51
* feat(editor): 入力欄付きの定型コードを登録して補完する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/50
* fix(editor): 下書きの確認を終えてから検索結果の行へ入力できるようにする by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/48
* feat(sqlite): 静止コピーのテーブル定義と行をファイルから閲覧する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/49
* fix(workspace): 狭い画面で検索と依存関係の操作が重ならないようにする by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/54
* feat(editor): OpenAPI の操作からローカル HTTP リクエストの下書きを作成する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/52
* feat(build): モジュールを選んでタスクを実行し履歴から同じ作業先で再実行する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/55
* feat(editor): ファイルの履歴を比較して過去の本文を未保存の編集に取り込む by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/44
* feat(editor): pnpm ロックファイルでパッケージの依存経路をたどる by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/57
* feat(review): セッションの Git 競合を比較し確認したファイルをステージする by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/56
* feat(build): JaCoCo XML で未実行行と分岐を確認できるようにする by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/58
* feat(editor): 同じ語や上下の行にカーソルを追加して同時に編集する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/53
* feat(compose): 作業ツリーのサービス状態と末尾ログを確認する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/59
* feat(node): 作業ツリーで JavaScript を実行し停止点で変数とスタックを調べる by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/61
* feat(search): 作業ツリーの複数ファイルを差分確認後に置換し復元できるようにする by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/62
* feat(build): TestNG XML で失敗と再試行の詳細を確認する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/60
* feat(editor): Prettier の整形差分を確認して未保存の本文に適用する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/63
* feat(editor): ローカルの言語サーバーで診断と補完や定義への移動を使えるようにする by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/64
* feat(kotlin): 未保存の Kotlin ファイルを単体検査し指摘位置に移動する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/65
* feat(sqlite): 外部キーから参照先と参照元のテーブルをたどる by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/66
* feat(git): ブランチやタグとコミット ID を指定して差分を比較する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/67
* feat(build): 保存済みの pnpm 監査レポートで依存経路と修正版を確認する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/70
* feat(editor): TypeScript の設定に沿って定義と参照を検索し型を検査する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/69
* feat(java): 保存した Java ソースを実行し停止点で変数と呼び出し元を確認する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/68
* feat(editor): 最近閲覧した位置と保存した編集箇所へ戻る by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/71
* feat(git): stash の変更をステージ別に確認する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/72
* feat(java): 例外の捕捉条件を選んで停止し発生元の変数を調べる by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/77
* feat(build): Gradle の依存経路と採用版の理由を調べる by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/75
* feat(editor): リポジトリの外にスクラッチを保存して編集を再開する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/78
* feat(node): デバッグで停止したフレームのオブジェクトと配列を展開する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/79
* feat(editor): Spring Boot の設定キーと値をモジュールのメタデータから補完する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/76
* feat(editor): ブックマークから編集中に追跡した行へ戻る by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/73
* feat(sqlite): 静止コピー全体から列の型と値で行を絞り込む by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/80
* feat(java): Spring MVC の宣言から HTTP リクエストの下書きを作る by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/82
* feat(sqlite): 2つの静止コピーでスキーマの変更を比較する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/81
* fix(workspace): 狭い左ペインでも最近のファイルと Git 比較と再読み込みを表示する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/83
* feat(spring): cron 式の次の一致時刻を調べて変更前後を比較する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/84
* feat(node): デバッグ時に例外や Promise の拒否で停止する範囲を選ぶ by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/85
* feat(java): リソースバンドルの訳の欠落や基準文の変更を比較する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/88
* fix(editor): Spring MVC の宣言へ移動したとき行頭まで表示する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/89
* feat(review): SARIF の指摘を解析対象の Git 版で確認する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/92
* feat(sqlite): 絞り込んだ行から外部キーの参照先を開く by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/91
* feat(jfr): Java の実行サンプルをメソッドや呼び出し経路から調べる by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/87
* feat(build): 2つの版でタスクが撮影した PNG を並べて比較する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/93
* feat(editor): ESLint の自動修正を差分で確認して未保存の本文に適用する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/86
* feat(editor): JavaScript と TypeScript の宣言を構造ツリーからたどる by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/74
* feat(java): 例外のスタックトレースから Git 版のソース行を開く by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/94
* feat(node): CPU サンプルの多い関数から計測時のソース行を開く by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/90
* feat(review): TypeScript と JavaScript の循環参照の追加と解消を比較する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/95
* feat(review): Vitest で追加行のカバレッジを計測する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/96
* feat(lsp): 接続した言語サーバーでファイルの構造を辿る by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/99
* feat(review): 一覧を開いた時点のステージ済み差分を確認する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/101
* feat(sqlite): 静止コピーの行や参照先を取得する実行計画を表示する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/97
* feat(editor): 作業先の Stylelint で未保存の CSS を検査する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/98
* feat(sqlite): 未保存の移行 SQL を静止コピーで試す by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/102
* feat(http): ローカル API モックの JSON 応答を同じ URL で切り替える by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/100
* feat(git): コミット履歴から第一親との差分を開く by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/104
* feat(sqlite): 静止コピーの行を主キーで比較する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/103
* test: 利用シナリオに基づく検証と変異試験を導入し復旧・レビューの不具合を修正する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/106
* test(editor): 型診断の再検査で読み込む標準ライブラリーを絞る by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/111
* fix(review): 狭い画面で見出しと対象ファイル名を読めるようにする by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/107
* test(editor): 整形試験で JSON 診断の Worker 起動を防ぐ by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/114
* feat(editor): 未保存の JSON を JSONPath で検索して値へ移動する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/112
* feat(editor): Angular テンプレートの補完と定義・参照の検索を作業先に限定する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/117
* fix(editor): 修正差分を閉じるときに本文の解放前に計算を取り消す by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/118
* feat(editor): Angular コンポーネントとテンプレートやスタイルを相互に開く by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/108
* feat(git): 親と比較したコミットを新規セッションに取り込む by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/105
* feat(editor): JSX のタグとフラグメントを構造ツリーから開く by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/109
* feat(editor): Vue コンポーネントの属性とスロットを補完して定義へ移動する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/119
* feat(vite): セッションの作業ツリーを専用ウィンドウでプレビューする by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/115
* feat(editor): 未保存の Java の構造ツリーから宣言へ移動する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/120
* test(lsp): Angular の照合結果の生成と標準入出力への再生を分ける by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/122
* test(openapi): 低い画面でも対象行を編集して下書きの失効を確かめる by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/124
* feat(editor): 言語サーバーで実装候補を探して宣言へ移動する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/125
* feat(editor): TypeScript の名前を参照先と一緒に変更する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/113
* fix(activity): 強制終了後の依頼を受付記録と照合して下書きを復旧する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/126
* feat(editor): 別ファイルの React コンポーネントから JSX の属性を補完する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/116
* feat(flyway): 保存先を確認してマイグレーションとコールバックの SQL を作成する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/127
* feat(editor): JavaScript と TypeScript の式から条件文を展開する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/123
* feat(editor): Next.js のルートからページとハンドラーを開く by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/129
* feat(java): JPA の XML と Java の宣言を相互にたどる by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/110
* feat(editor): Notebook の未保存のセルと記録された出力を確認する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/128
* feat(editor): 未保存の import から依存パッケージの型宣言を確認する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/121
* feat(java): 未保存の Bean Validation 制約の引数を検査する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/133
* test(notebook): PNG の容量制限と破損時の処理を継続的に変異試験する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/139
* feat(editor): 定型コードを選んで別のプロファイルへ取り込む by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/135
* feat(editor): スクロール中の宣言を固定してキーボードで戻れるようにする by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/140
* fix(editor): 改名差分の表示と同時に見出しへフォーカスを移す by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/136
* test(editor): 型宣言の再利用試験から不要な標準ライブラリーの解析を除く by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/141
* test(desktop): 読み込みに失敗した試験アプリをエラーで終了する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/143
* fix(editor): XPath の補足を開いても評価結果と操作位置を保つ by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/144
* feat(editor): Tailwind CSS のクラスを補完し生成される CSS を表示する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/131
* feat(http): ファイルを書き換えずにセッションのモックへ送信する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/132
* fix(process): Linux で終了確認中に消えた PID を読み飛ばす by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/138
* feat(editor): HTML のクラスから CSS セレクターへ移動する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/134
* feat(vite): プレビューの未捕捉例外から保存済みのソース位置を開く by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/146
* test(gradle): 実行失敗後に対象の確認が取り消されるまで待つ by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/150
* feat(editor): UTF-16 と Shift_JIS のファイルを文字コードを選んで読む by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/142
* feat(cli): 端末からセッション内のファイルを行と列を指定して開く by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/130
* feat(compose): 複数の設定ファイルとプロファイルから実効構成を確認する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/147
* test(workspace): 端末からの移動と保存が重なる試験でエディターの読み込みに応答する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/154
* test(desktop): 応答復旧と性能試験で読み込みに失敗した箇所を即時に報告する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/151
* fix(editor): Esc で本文に戻った直後も固定行へ移動できるようにする by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/152
* feat(review): Kustomize の生成結果を Git の基準版と比較する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/153
* test(notebook): 下書きの確認が済んでからキーボードでプレビューを開く by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/155
* test(editor): 文字コードの切り替え後に開いたファイルと本文全体を照合する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/156
* feat(java): Lombok が生成するコードと編集中の本文を比較する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/158
* feat(java): Spring Data の検索メソッドからエンティティのフィールドへ移動する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/157
* test(search): 並列検索中のメイン処理と描画の遅れを操作ごとに記録する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/159
* feat(editor): 本文の編集を記録し別の位置で再生する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/160
* test(editor): 未保存の表示後に文字コードの切り替えが無効か確認する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/161
* feat(editor): 選択した文を条件分岐や後処理で囲む by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/137
* test(package): 配布物でワーカーを含む実行コードの依存を解決する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/162
* feat(java): FXML のコントローラーとイベント処理から Java の宣言を開く by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/149
* feat(editor): 著作権通知の挿入と更新を差分で確認する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/164
* feat(spring): Spring Initializr でプロジェクトを作りセッションを開始する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/167
* test(e2e): 応答の保留と取消を操作ごとに検証し通知が欠けても終了する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/169
* test(java): 診断の出力上限を超えたときにカバレッジの記録が途切れるのを防ぐ by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/165
* test(e2e): HTTP と Vite の接続待ちを制限し失敗時にもソケットを解放する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/170
* test(jfr): 出力上限の試験で V8 の記録が途中で切れる競合を防ぐ by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/145
* feat(editor): Thymeleaf の参照からフラグメントの宣言を開く by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/166
* test(node): 保存と計測結果を照合する順序を子プロセスの終了速度に依存せず検証する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/173
* test(compose): 一覧取得の開始を確かめてアーカイブし中断後に環境を復元する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/174
* test(jpa): 同名の宣言と保存待ちを別々に検証し中断時に Java を止める by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/175
* feat(java): JAR とクラスファイルの Java 表示とバイトコードを切り替える by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/148
* test(sqlite): 操作とワーカーの失敗を同時に監視し描画停止時に待機を終える by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/172
* feat(tomcat): ローカルの WAR を承認後に起動し応答とログを確認する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/177
* feat(editor): Java の式を構文で検索し選んだ箇所を置き換える by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/179
* test(ci): カバレッジ計測中に同時実行する試験ファイルを2つに制限する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/171
* feat(preview): Markdown の Mermaid 図をオフラインで表示する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/183
* test(lsp): 古い応答の判定を一度だけ生成し操作の重複を検出する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/181
* test(editor): Prettier の設定別に整形を検証し承認前の実行を検出する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/180
* test(scratch): 一覧の準備で IndexedDB の通知が欠けても待機を終える by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/176
* feat(review): Helm チャートの描画結果をセッション開始時と比較する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/163
* feat(editor): HTML のカスタム要素から登録箇所を開く by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/178
* feat(java): デバッグ停止中にオブジェクトのフィールドと配列を展開する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/185
* feat(kubernetes): 接続先を確認して Pod の状態とコンテナのログを読む by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/186
* feat(editor): JavaScript と TypeScript のコード例から同じ構文を探す by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/184
* test(editor): 整形の承認競合と終了時のワーカー回収を検証する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/187
* test(coverage): 出力超過で停止する子の終了と V8 の記録が重ならないようにする by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/168
* feat(editor): Kotlin の式を構文で検索して一致範囲を選択する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/190
* feat(java): ResourceBundle の参照から翻訳の定義を開いて不足キーを補う by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/191
* feat(java): Spring Kafka のトピックから送信元と受信先の候補を開く by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/189
* test(kotlin): 構文検索を閉じた後のフォーカス復帰と再検索を検証する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/193
* test(java): 翻訳の参照元が変わったときに古い定義を返さないことを検証する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/194
* feat(editor): HTML の AngularJS コントローラーから登録行を開く by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/195
* feat(java): OpenFeign の宣言から HTTP リクエストを下書きする by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/196
* feat(gradle): テストレポートから失敗した Java メソッドをデバッグする by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/188
* feat(review): Flyway の移行ファイルの差分と版の衝突を調べる by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/182
* feat(editor): Webpack の別名を使う import から定義ファイルを開く by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/192
* ci(test): ブラウザー試験を Linux の配布検証と別のジョブで実行する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/197
* feat(http): Spring Modulith の応答からモジュール間の依存を調べる by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/198
* fix(review): 狭い画面でも比較元と比較先の版を読めるようにする by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/199
* feat(review): Liquibase の changeset と宣言順の差分から該当行を開く by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/201
* feat(editor): 開いているファイルの操作を日英の名前で絞り込む by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/200
* feat(java): 表示文字列を既存の翻訳バンドルに移して復元できるようにする by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/203
* feat(editor): 未保存のシェルスクリプトを ShellCheck で検査する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/204
* feat(review): Spring Modulith の境界宣言を比較して各版の該当行を開く by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/202
* feat(java): Jakarta REST の宣言から HTTP リクエストの下書きを作る by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/205
* feat(editor): 保存したシェルスクリプトの実行先と引数を確認して実行する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/206
* test(editor): Java の HTTP 下書きで宣言ごとのヘッダーと候補がない場合の案内を検査する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/208
* feat(editor): シェルの整形結果を差分で確認して適用する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/207
* feat(java): CDI の注入点から型と qualifier が合う宣言候補を開く by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/209
* feat(workspace): 編集やレビューの位置を保って周辺のファイルを探す by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/210
* test(workspace): 周辺のファイルから開いた画像と作業先を照合する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/212
* feat(editor): メディア条件から同じファイルのカスタムメディア宣言を開く by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/213
* feat(editor): PostCSS を色分けし未保存の本文を Stylelint で検査する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/211
* feat(java): 停止中のリストを添字付きの要素とフィールドで調べる by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/218
* feat(editor): 未保存の JavaScript をローカルの JSHint で検査する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/219
* fix(workspace): 一覧の読み込み後に編集中のファイルから移動できるようにする by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/217
* feat(java): Spring の注入点から Bean の宣言候補を開く by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/215
* feat(build): 今回の Karma のテスト結果を実行履歴から確認する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/220
* feat(java): Micronaut の宣言からローカル HTTP リクエストを下書きする by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/222
* test(java): JVM の停止を確認してからデバッガーの応答待ちを検査する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/221
* test(editor): ShellCheck と shfmt の出力超過時に V8 の記録が途切れる競合を防ぐ by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/223
* feat(jfr): メソッドを検索して採取行ごとの件数と割合を調べる by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/216
* feat(jfr): 2件の記録でメソッドごとの実行サンプルを比較する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/225
* fix(platform): Linux でスレッドが残る間はプロセスの終了を確定しない by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/224
* feat(java): Jakarta Data の @Find 引数から永続フィールドを開く by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/227
* feat(editor): Groovy と Gradle の構文を編集と差分の両方で色分けする by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/228
* feat(java): セッションごとに Quarkus 開発モードを起動して保存した変更を試す by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/230
* ci: ブラウザー試験を別々のランナーで実行して両方の成功を配布条件にする by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/229
* feat(editor): JavaScript と TypeScript の入れ子の if を差分で確認してまとめる by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/214
* test(git): 履歴の中断で V8 の計測が途切れる競合を防ぐ by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/231
* feat(java): 型階層の図から継承元と実装の宣言を開く by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/232
* feat(kotlin): Ktor の宣言からローカル HTTP リクエストを下書きする by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/226
* feat(java): 名前付き HQL からエンティティと属性の宣言を開く by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/236
* test(editor): 定型コードの共有で操作可能な画面を待つ by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/235
* feat(review): テスト候補から変更までの参照経路と該当行を開く by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/233
* feat(build): Gradle タスクを完全パスで確認して実行する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/234
* feat(editor): Groovy と Gradle の定型コードを候補から挿入する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/238
* feat(editor): TextMate 文法で編集と差分の構文を色分けする by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/237
* feat(editor): 保存した Groovy の実行内容を確認して起動と停止を行う by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/242
* feat(java): JDT LS が返した依存クラスの定義をエディターで読む by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/243
* test(editor): 保存後の検査が完了してから試験用リポジトリを片付ける by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/239
* feat(editor): スクラッチで選択範囲と定型コードの入力値を変換する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/240
* feat(java): web.xml の Servlet マッピングから宣言と Java ソースを開く by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/245
* ci: 実 Gradle でタスクと依存関係とデバッグを検査する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/241
* test(editor): XML と YAML の診断開始時に jsdom で Worker 未定義になる失敗を防ぐ by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/248
* feat(java): Spring Security の式から Bean 名と別名で宣言を開く by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/246
* feat(java): Facelets の値式から Bean と読み書きの宣言を開く by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/249
* fix(editor): コピーできない環境でも下書きや退避内容を選択して貼り付けられるようにする by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/244
* feat(java): JDT LS で保存した Java の所属プロジェクトを確認して増分ビルドする by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/251
* feat(editor): XML の属性を差分で確認してまとめて編集する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/252
* test(java): Facelets の複数候補と中止後の再検索を画面から検査する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/255
* feat(jsp): 静的 include から同じ Web アプリ内のファイルを開く by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/253
* feat(java): Spring AOP の名前付きポイントカットから宣言を開く by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/250
* feat(editor): CSV と TSV を表で編集してセル単位で取り消せるようにする by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/254
* feat(gradle): ライブラリ別名からカタログの宣言と共有バージョンを開く by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/256
* test(java): JVM の独立した解析と Quarkus のモデル準備を分けて時間切れを防ぐ by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/257
* test(java): 翻訳キーと容量の検査で JVM 起動の待ち時間が重なるのを防ぐ by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/259
* feat(git): セッションのステージ済み変更を確認してローカルにコミットする by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/261
* test(editor): CSV と TSV の未確定入力と保存時の競合を実エディターで検証する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/260
* feat(jsp): useBean の class と type から Java 宣言を開く by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/258
* feat(gradle): プラグインとバンドルの別名からカタログの宣言を開く by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/263
* fix(editor): 本文の IME 変換中に操作バーを押しても入力を保つ by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/262
* fix(git): 一時インデックスの更新でステージ済みの内容が読めなくなるのを防ぐ by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/264
* fix(editor): スクラッチ計算を閉じた後に元のエディターへフォーカスを戻す by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/267
* ci(e2e): ファイル別のブラウザー試験を二分して時間切れを防ぐ by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/266
* test(git): コミットの拒否と応答消失後の再送防止を検証する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/268
* feat(git): 履歴全体を検索して著者で絞り込む by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/269
* test(jsp): Bean 検索の取消と保存後の再検索を検証する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/271
* ci(quality): カバレッジと変異試験を別ジョブにして時間切れを防ぐ by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/272
* feat(git): ファイル単位で差分を確認してステージ・解除し、変更前の版を復元する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/265
* feat(java): メソッド内で値の出どころと使用先をたどる by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/273
* feat(sql): 実行結果をグラフにして選んだ点から表の行に戻る by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/275
* feat(maven): 親 POM とプロパティの宣言をエディターで開く by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/270
* feat(review): セッションの作業項目から記録したファイルの差分に戻る by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/274
* test(git): 長い件名の検索と履歴の読み取り失敗からの再試行を検証する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/276
* test(platform): 長い行の受信中に拡張前のバイト列が失われたら検出する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/279
* feat(editor): CSV と TSV の列を全ページから集計し一致するセルをたどる by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/278
* feat(settings): 他のIDEで使う検索キーを現在の割り当てと併用する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/282
* test(native): 翻訳キーの Java 解析完了とロケールの選択を分けて待つ by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/284
* feat(sqlite): 静止コピーの全行を列の値別に集計し一致行を開く by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/280
* feat(review): 作業中の下書きを保ちながら差分へのコメントを練習する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/285
* feat(workspace): 作業先を横断して実行中のプログラムを選びパネルを開く by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/283
* feat(search): 作業ツリーのファイルを名前やパスで探して開く by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/281
* test(git): ステージ拒否時の変更と復元記録を実 Git で検証する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/277
* test(angular): 英語画面で読み込みと関連ファイルの操作を分けて確認する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/286
* feat(git): コミット履歴を画面の著者日付で絞り込む by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/287
* feat(editor): 未保存の本文を同じ作業ツリーの別ファイルと比較する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/288
* feat(editor): 呼び出し元と呼び出し先をたどって該当行を開く by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/289
* feat(build): Maven の依存経路と競合した版を調べる by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/290
* feat(editor): Java のメソッド階層から宣言と継承元の実装を開く by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/291
* feat(editor): 選択した行の Git 履歴を改名前までたどる by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/292
* feat(editor): 行ごとの変更者から改名前の版と差分をたどる by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/294
* feat(git): 比較する片側だけのコミットを調べる by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/296
* feat(git): コードの追加や削除からコミットと該当ファイルを探す by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/293
* feat(editor): Markdown の表でセルや行列を編集する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/299
* test(java): Quarkus の準備と起動検査の時間切れを区別する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/298
* feat(git): 選んだコミットを含むブランチを手元の履歴から調べる by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/295
* feat(editor): Markdown のプレビューを未保存の編集に追従させる by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/300
* feat(editor): 未保存の Markdown を単独で開ける HTML に書き出す by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/301
* feat(editor): Markdown の原稿とプレビューのスクロール位置を合わせる by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/303
* test(gradle): 確認を受け付けるまで待ってから Enter を押す by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/302
* feat(editor): Markdown の目次を編集して見出しへ移動する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/297
* feat(editor): 未保存の Markdown を PDF に書き出す by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/304
* feat(editor): Word 文書の本文を Markdown に変換する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/305
* feat(editor): Markdown の原稿とプレビューを上下または左右に並べる by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/306
* feat(editor): 未保存の Markdown を Word 文書に書き出す by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/308
* fix(editor): Markdown プレビューでタスクの完了と未完了を区別する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/307
* feat(editor): Markdown の数式をオフラインで表示する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/310
* perf(java): Spring Bean の単発解析で JVM の起動負荷を抑える by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/311
* feat(editor): Markdown プレビューの文字サイズを変更する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/309
* feat(editor): Markdown のリスト番号を指定した開始番号から振り直す by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/313
* feat(editor): Markdown プレビューから別の原稿や見出しを開く by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/312
* feat(editor): Markdown の選択範囲の書式を切り替える by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/314
* fix(preview): Markdown のコメントを HTML・PDF・Word の本文に書き出さない by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/316
* feat(editor): Markdown のコード例を補完し構文エラーの位置に移動する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/317
* feat(editor): Markdown のリンク先をファイルと見出しから補完する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/315
* feat(editor): Markdown に作業ツリーの画像を挿入する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/320
* feat(preview): Markdown の原稿から作業ツリーの画像を開く by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/318
* feat(editor): Markdown の本文にリンクを挿入する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/319
* feat(editor): Markdown の見出しからリンク元を検索する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/323
* test(java): メソッド階層の検査を検索の起点ごとに分ける by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/322
* feat(editor): Markdown の選択行をリストに整える by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/324
* test(editor): Markdown の補完を右クリックする位置を表示中のリンクから決める by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/321
* test(build): Gradle の開始エラー後に確認の取り消しを待つ by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/326
* feat(editor): Markdown の本文と見出しを切り替える by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/325
* feat(editor): Markdown のカーソル位置の段落を折り返す by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/328
* feat(editor): JSON5 の構文を色分けして最初のエラーへ移動する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/330
* feat(sqlite): 静止コピーの行を横に並べて列ごとに見比べる by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/331
* feat(preview): 一時DBの結果を転置してグラフから対応する値に移動する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/332
* feat(sqlite): 静止コピーの行ごとに格納型と一覧で省略した値を確認する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/333
* feat(editor): XML の子要素を差分で確認して追加する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/335
* feat(editor): YAML のアンカーと参照を編集中の本文でたどる by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/334
* feat(editor): Markdown の選択行や空行からコードブロックを作成する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/336
* feat(editor): XML の要素全体や内容を新しい要素で囲む by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/338
* feat(editor): YAML アンカーと参照を差分で確認して改名する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/337
* feat(preview): Markdown のコード例を言語に合わせて色分けする by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/327
* feat(editor): 作業ツリーの JSON スキーマで未保存の本文を検査・補完する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/329
* feat(editor): XML タグを外して内容を残す by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/339
* feat(editor): YAML のエイリアスを同じ文書のアンカーから補完する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/341
* fix(test): Electron の終了待ちでネイティブ試験の期限を超えないようにする by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/343
* feat(editor): カーソル位置の XML ノードだけを選ぶ XPath を生成する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/340
* feat(editor): 貼り付けたテキストと選択範囲や全文を比較する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/342
* feat(editor): ファイルを開かずに左右のテキストを比較する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/344
* feat(editor): 基準を選んで3件のテキストの変更箇所を並べて比較する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/348
* feat(editor): 2ファイルのバイト差分をオフセットごとに確認する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/346
* test(lsp): 言語サーバーの試験から不要なディスク同期待ちを除く by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/349
* feat(editor): 端末から2件または3件のファイルを指定して比較する by @tr-yasuda in https://github.com/tr-yasuda/grove/pull/345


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
