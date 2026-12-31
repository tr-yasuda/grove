# 利用シナリオから試験を選ぶ

[利用シナリオ](scenarios/README.md)と[操作ごとの検証一覧](scenarios/verification.md)に沿って、操作の前提、途中で起きる失敗、利用者に残る結果を先に決める。保存中に書き足してから最初の保存が成功した場合、書き足した本文は画面と下書きに残り、次の保存で反映できる。保存関数の呼び出し回数だけでは、この誤りを見逃す。

| 見逃したくない失敗                                   | 確かめ方                                                                                                                                     |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| UI からバックエンドを直接呼ぶ、型の違う応答を扱う    | `pnpm run check`、`pnpm run lint`、`pnpm run build` で型、依存、変換を検査する。外部から届く値は実行時にも検証する。                         |
| 別のセッションに古い応答が出る、保存拒否で作業を失う | Vitest で応答の順を制御し、画面の本文、操作可能なボタン、再読込後の状態を調べる。実際の描画、IME、IPC はブラウザーと Electron でも操作する。 |
| 分割して届いた Codex の返信が欠落・重複する          | [ファジング](fuzzing.md)でバイト列と分割位置を変え、固定入力では受理・拒否に加えて表示と返信も照合する。                                     |
| 文字間の距離で検索順位が逆転する                     | [プロパティ試験](properties.md)で他の順位条件が同じ候補を作り、短い間隔で一致する方が先に来ることを確かめる。                                |
| 投稿直後の強制終了で同じ内容を再送する               | [Quint の履歴](../specs/README.md)を Service に再生し、SQLite を開き直して確認記録と外部への送信件数を照合する。                             |

## ブラウザー試験と配布の判定

手元の `pnpm run e2e` は、個別に起動する操作試験（`e2e:journeys`）と `test/*.e2e.ts`（`e2e:files`）を順に実行する。CI では `journeys`、`files-1`、`files-2` が同じコミットを別々のランナーでビルドし、それぞれ25分以内に試験を終える。各ランナー内ではブラウザー試験を一つずつ実行する。`files-1` と `files-2` は Node.js の `--test-shard` で対象を二分する。両方が成功した場合だけ `files` が通り、`journeys` と `files` がともに成功した場合だけ `e2e` が通る。

CI と同じ JDK 21 と Chrome を用意し、リポジトリのルートでビルドした後、`files-1` を再現するには `CHROMIUM_CHANNEL=chrome GROVE_LCOV_VITEST_PROJECT="$PWD" node --test --test-concurrency=1 --test-shard=1/2 "test/*.e2e.ts"` を実行する。`files-2` は `1/2` を `2/2` に変える。`--test-shard` をファイル指定の後に置くと全件が実行される。

Electron の起動・復旧、検索性能、配布用アーカイブは `linux` ジョブで検査する。

`linux` が成功しても、`e2e` が失敗したり取り消されたりすると公開は止まる。Actions に `linux-x64` が残っていても、Actions の対象の実行で `e2e` の結果と `publish` の状態を確認する。一時的な障害なら、[配布が止まった場合](release.md#配布が止まった場合)の手順で再実行する。

## Eclipse JDT LS の増分ビルドを確かめる

[Desktop IPC の試験](../test/jdt-project-build.test.ts)では、実 Git と SQLite、標準入出力で接続した試験サーバーを使い、承認なしに増分ビルドを要求しないことを確かめます。保存版、ビュー、プロジェクト、出力先、接続が変わる操作列を、Quint が生成した結果と照合します。

実サーバーを試すには、Grove をビルドし、JDT LS が要求する JDK を PATH に入れて、`GROVE_TEST_JDTLS=/absolute/path/to/jdtls node --test test/jdt-project-build.e2e.ts` を実行します。Chromium から保存、確認、ビルドの操作を行い、承認前にクラスが生成されないこと、承認後の成果物、コンパイルエラー後も残る成果物、元のリポジトリの状態を確かめます。構成ディレクトリーが配布物の `config_linux` 以外にある場合は `GROVE_TEST_JDTLS_CONFIG` を指定します。`GROVE_JDT_BUILD_SCREENSHOTS` にファイル名の接頭辞を指定すると日英の確認と結果を保存します。

## CI と同じ Gradle 試験を実行する

Linux で JDK 21、Chromium、[Gradle 8.14.4 の公式配布物](https://gradle.org/release-checksums/#8.14.4)を用意し、JDK 21 のディレクトリを `JAVA_HOME` に設定し、その `bin` を `PATH` の先頭に加えて実行します。インストール済みの Chrome なら `CHROMIUM_CHANNEL=chrome`、任意の Chromium なら `CHROMIUM` に実行ファイルのパスを指定します。

```sh
pnpm run build
GROVE_TEST_GRADLE=/path/to/gradle-8.14.4/bin/gradle pnpm run test:gradle
```

CI の `journeys` は配布物の SHA-256 を照合してから、JUnit デバッグとタスク実行の統合試験とブラウザー試験、依存関係の表示と中断のブラウザー試験を順に実行します。Gradle の未指定、版違い、対象の試験のスキップは失敗になります。`files-1` と `files-2` のログでは実 Gradle が必要な試験がスキップされるため、実行結果は `journeys` の Gradle ステップで確認します。

## 指定した Gradle タスクの実行を確かめる

通常の試験では、IPC で完全修飾タスクパスを検査し、確認時点の作業先と引数を使って起動し、結果を履歴に保存することを確かめます。Linux、JDK 21、展開済みの Gradle 8.14.4 がある場合は、同じ試験で実 Gradle を起動します。タスクの判定を確かめる試験は、専用の Gradle User Home でデーモンを事前に起動します。Chromium の試験では Grove が指定する `--no-daemon` で起動し、子プロセスの終了まで確かめます。設定が評価されても、略称で選ばれるタスクや実行直前に差し替えられたタスクがファイルを書き出さないことを確かめます。

```sh
export GROVE_TEST_GRADLE=/path/to/gradle-8.14.4/bin/gradle
pnpm exec vitest run test/gradle-task.test.ts
pnpm run build
node --test test/gradle-task.e2e.ts
```

Chromium から、作業ツリーを変更した後の起動拒否、依存タスクと指定タスクの実行、履歴からの再実行、略称の拒否、中断後の Gradle プロセス終了を確かめます。`GROVE_GRADLE_TASK_SCREENSHOTS` を指定すると日英の確認画面を保存します。

## Gradle のテストデバッグを確かめる

通常の試験では、JUnit の失敗記録と指定行の照合、起動承認、応答消失時の実行 ID の照合を確認します。実 Gradle を使う試験は、Linux で JDI を含む JDK と Gradle 8.14.4 の展開済み配布物を用意した環境で実行します。テストには Gradle の配布物にある JUnit 4.13.2 を使います。

```sh
export GROVE_TEST_GRADLE=/path/to/gradle-8.14.4/bin/gradle
pnpm exec vitest run test/gradle-debug-lifecycle.test.ts
pnpm run build
node --test test/gradle-test-debug.e2e.ts
```

統合試験では Gradle の起動前後にビルド定義を変え、テスト JVM を再開しないことを確認します。Chromium では失敗を選んで変数を確認し、再開・停止後に同じテスト JVM と Gradle の起動元が残っていないことを確かめます。

## Vitest が実行した範囲

通常と厳格モードのカバレッジ計測では、同時に実行する試験ファイルを2つまでにする。子プロセスを使う試験が重なったときに Node.js と Compose の試験で待機期限を超えたため、並列数を変えるときは `test/` の `java-run.test.ts`、`language-server.test.ts`、`node-run.test.ts`、`compose-services.test.ts` を一緒に実行して全件の成功を確認し、所要時間を比べる。4ファイルに絞ると全体のカバレッジは下限に届かないため、試験の成否は Vitest の Tests 欄で確認する。CI の `coverage` と `mutation` がそれぞれ25分以内に完了することも確認する。

`pnpm run test:coverage` で `coverage/index.html` と `coverage/lcov.info` を作る。対象は src の ts・cts と ui の ts・tsx で、型宣言と試験自身を除く。未実行のファイルも含む。[対象一覧との照合](../scripts/check-coverage.ts)で、集計から消えたファイルと、実行可能な行があるのに1行も実行されなかったファイルを検出する。V8 の記録を引き継ぐテスト用 Node.js 子プロセスでは、元ファイルに対応付けられるコードも計測する。Electron やブラウザーの別実行の結果は加算しない。

CI は全体で文94%、分岐90%、関数94%、行96%を下限にする。[個別のしきい値](../vite.config.ts)を設定したファイルは文・分岐・関数・行のすべてに100%を要求する。全体の不足は `pnpm run test:coverage:strict` で確認する。全体が100%に達するまではこのコマンドは失敗する。未実行箇所には、それを通る利用条件と観測できる結果を対応付ける。到達不能に見える場合は公開経路や呼び出し側の制約を調べる。

## 試験が誤りを検出できるか

次のコマンドで、Git のパス、GitHub の送信記録、端末の受領確認、CLI の行分割、検索の索引と順位、Claude Code の認証、Codex の利用量、LSP の通信、ノートブックの PNG 読み込み、PNG と Word 文書で使う CRC-32 の計13ファイルを検査する。

```sh
pnpm run test:mutation && node scripts/check-mutation.ts
```

[変異対象](../scripts/mutation-targets.ts)を増やすときは[実行する試験](../vitest.mutation.config.ts)に間接的に使う統合試験も含める。StrykerJS 10.2.0 の `testFiles` で試験を絞ると、[初期化時の変異が有効になる前にモジュールが読み込まれる](https://github.com/stryker-mutator/stryker-js/issues/6144)ことがある。端末の出力上限の誤りを見逃すため、Vitest の `include` で指定する。生成入力は既定で `FC_SEED=42` に固定する。`FC_PATH` は単一反例に絞るため解除する。

`reports/mutation/mutation.html` で変異前後の差と検出した試験を読む。[Stryker の集計](https://stryker-mutator.io/docs/mutation-testing-elements/mutant-states-and-metrics/)は Timeout も検出に含める。次の順で判断する。

1. NoCoverage なら実行経路と試験の選択を、RuntimeError なら隔離環境と実行ログを調べる。
2. Timeout は同じ入力で再実行し、無限ループと環境負荷を切り分ける。Killed は意図した結果の違いで失敗したかを確認する。
3. Survived は利用者が違いを観測できる入力を探す。検索順が入れ替わるなら両候補の順を検査する。同じ結果を返す別の探索方法を区別するために内部の呼び出し回数を固定しない。

CI はカバレッジ計測と変異試験を同じコミットの別々のランナーで実行する。両方が成功したときだけ `test-quality` が通り、片方でも失敗、中止、スキップになると公開を止める。レポートを手元で読む場合は、同じ実行の成果物 `test-coverage` を `coverage/` に、`test-mutation` を `reports/mutation/` に展開する。

対象の欠落、古いソース、ファイルごとの変異数の下限割れ、変異 ID の重複、ファイルごとの Killed の下限割れ、未確認の Survived や Timeout、その他の判定は公開を止める。位置が変わった場合も、変異前後と失敗した試験を照合してから[判定の一覧](../scripts/mutation-targets.ts)を更新する。新しく検出した変異は一覧から外し、そのファイルの Killed の下限を上げる。

## 変異が残る理由

13ファイルの831件のうち Killed は792件、Timeout は15件、Survived は24件だった。Timeout は Git パス、JSONL、LSP、PNG のチャンクや CRC の走査で終了条件に到達しなくなる変異で、アサーションで検出した件数には含めない。

- 検索順位の11件は、全文の照合より前に不一致を判定する条件、空でない検索語の照合後には0にならない位置、同点や下位の候補を挿入前に除く条件に関わる。先に登録された同点候補を保ったまま末尾を切り捨てるため、挿入してから除いても表示順は同じになる。速度は `pnpm run perf:search-scale` で調べる。
- 検索履歴の2件は、空の更新で索引を再構築する場合と、表示対象の行数を超えて検索キーだけを保持する場合。後者は長時間の利用でメモリー使用量が増えうる。表示結果だけでは区別できない。
- Git パスの1件は NUL 区切りの全体を UTF-8 として読める場合も各フィールドで再検査する。NUL はマルチバイト文字の途中には現れない。端末の1件は未確認の出力がなくても受領処理を呼ぶが、受領処理自体が無効な確認を拒否する。
- JSONL の6件は空の追加、分割しない行のコピー、領域の確保条件と増やし方に関わる。行の内容、順序、上限超過時の拒否が同じでも、確保する容量やコピー量には差が出る。全入力で同等だとは判定していない。
- PNG の3件のうち、ヘッダーだけの画像は長さの判定を通っても終端がなく、どちらも表示できない。先頭チャンクが IHDR であることを確認済みなので、画像データの初期状態を空文字にしても最初の IDAT までの判定は変わらない。IDAT のバイト数は合計がゼロかだけを調べる。各長は非負なので、減算に変えてもゼロになる条件は同じになる。

## 変異を追加で調べる

次のコマンドで、対象を広げたときに変異を埋め込んだ状態で通常の試験が通るか確認する。`--dryRunOnly` は個別の変異を有効にしない。生成された件数は検出した件数に含めない。

```sh
pnpm exec stryker run stryker.extended.config.mjs --dryRunOnly --disableBail
```

[拡張設定](../stryker.extended.config.mjs)では、デバッグ先で評価する関数に Stryker の補助関数が存在しないため `readerInNode.ts` を対象から外す。`replacementPlan.ts` は100万か所を置換する試験に計測処理が加わると制限時間を超えるため、次のコマンドで通常規模の置換と生成試験に対して変異を実行する。結果は `reports/mutation/replacement.html` で確認する。100万か所の置換は通常の Vitest とカバレッジ試験で実行する。

```sh
GROVE_MUTATE_REPLACEMENT=1 pnpm exec stryker run stryker.extended.config.mjs
```

## Vitest の計測で分からないこと

- [エディター](../ui/features/editor/FileEditor.test.tsx)の保存・競合の試験では実際の Monaco に入力する。jsdom では Worker を必要とする言語機能を止めている。型診断の復旧は[応答を制御する試験](../ui/features/editor/typescriptDiagnostics.test.ts)と[ブラウザーでの操作](../test/editor-symbols.ts)を併せて確認する。
- [AngularJS の登録への移動](../test/angularjs-controllers.e2e.ts)は Chromium から実 Git の作業ツリーを検索し、同名の候補の選択、HTML と登録ファイルの版、未保存の変更の保持を確かめる。[IPC の試験](../test/angularjs-controller-search.test.ts)では、古い取消要求が後続の検索に影響しないことも調べる。
- [依存の型宣言](../test/dependency-types.e2e.ts)はビルド後の Chromium で、未保存の import、実 Git の作業ツリー、IPC 検証、pnpm 配置の読み取りを通す。[解決の試験](../src/modules/editor/dependencyTypes.test.ts)は外部リンクや優先順位を検査し、[画面の試験](../ui/features/editor/DependencyTypes.test.tsx)は編集やセッション変更後に遅い応答が表示されないことを確かめる。
- [Java の型階層](../test/java-hierarchy.e2e.ts)は Chromium と実 Git・JDK を使い、直接の関係の表示、中心の切り替え、宣言行への移動を確かめる。解析後に Java ファイルを増やし、古い図からは移動できないことを確認する。[型解決の試験](../test/java-hierarchy.test.ts)では、未解決の import を同じパッケージの同名型に結び付けないことも確かめる。
- [変数の読み取り](../src/modules/nodeRun/readerInNode.ts)は関数を文字列にしてデバッグ対象の Node.js で評価する。手元で関数を直接呼ぶ試験では、実際の停止中に変数を取得できるかを判断できない。
- [HTTP リクエスト](../ui/features/editor/HttpRequest.tsx)では、送信中のボタンを無効にする。通常の操作から呼べない重複送信防止の分岐を通すために、画面から取り出したコールバックを直接実行しない。

## web.xml の Servlet マッピングから移動する

[Chromium の試験](../test/servlet-mappings.e2e.ts)では、`WEB-INF/web.xml` で URL パターン、Servlet 名、クラス名、JSP の指定を検索し、選んだ XML の行へ移動できることを確かめます。JDK が使える場合は同じモジュールで見つけた Java の行も開き、観測後に同名の型を追加すると古い候補からの移動が拒否されることを確かめます。`GROVE_SERVLET_SCREENSHOTS` にファイル名の接頭辞を指定すると日英の確認画面を保存します。[IPC の試験](../test/servlet-mappings.test.ts)では別セッションへの移動、記述子と Java の版の変化、解析の取消も確かめます。

## Ktor のルートから HTTP リクエストを下書きする

`GROVE_TEST_KOTLINC=1 pnpm exec vitest run test/ktor-routes.test.ts ui/features/editor/httpDraft.test.ts` では、Kotlin/JVM 2.4.21 と JDK 21 の解析結果を固定した本文位置と照合します。別名、引数内のラムダ、ルートの入れ子、末尾スラッシュと IgnoreTrailingSlash、固定ルートと変数の競合、無効なパス、制限を検査します。実サーバーとの照合には、依存を一時領域へ導入した Ktor 3.6.3 を使います。

`pnpm run build` の後に `GROVE_TEST_KOTLINC=1 node --test test/ktor-http-draft.e2e.ts` を実行します。日英の Chromium で未保存の本文を編集し、古い解析結果の破棄、宣言への移動、競合時にコピーできないこと、マウント先を含む `.http` の明示送信を確かめます。`GROVE_KTOR_SCREENSHOTS` に既存のディレクトリーを指定すると、操作の検索、下書き、応答の画面を保存します。

## Karma のテスト結果を確かめる

通常の試験では、今回の出力先と履歴の照合、失敗・中断・無効なレポート、終了コードが 0 のときのテスト失敗、詳細を別のセッションから読めないことを確かめます。実 Karma を使うブラウザー試験には、Grove と別の試験用ディレクトリーに導入した `karma@6.4.4`、`karma-chrome-launcher@3.2.0`、`karma-junit-reporter@2.0.1`、`karma-jasmine@5.1.0`、`jasmine-core@4.6.1` と Chromium が必要です。

```sh
export GROVE_TEST_KARMA_PROJECT=/absolute/path/to/test-project
export GROVE_TEST_KARMA_CHROME=/absolute/path/to/chromium
pnpm run build
node --test test/karma-results.e2e.ts
```

Chromium から作業先を選び、成功、失敗の詳細、中断を確認します。Karma はループバック上の空きポートで起動し、ChromeHeadless のデバッグ用ポートも実行ごとに選ばせます。中断後は、起動した Karma とブラウザーが終了したことを確認します。`GROVE_KARMA_SCREENSHOTS` を指定すると、日本語と英語の確認画面と結果を保存します。

## Groovy スクリプトを実行する Chromium 試験

JDK と Apache Groovy 4.0.34 を Linux の PATH に入れます。`pnpm run build` の後に `GROVE_TEST_GROOVY="$(command -v groovy)" node --test test/groovy-run.e2e.ts` を実行します。日本語と英語の画面で確認をキャンセルし、実行後に両出力と終了コードを読みます。`LC_ALL=C` で日本語と絵文字、先頭が `@` の引数を表示どおり受け取ること、スクリプトで定義したクラスをコンテキストクラスローダーから読み込めること、確認だけでは `.groovy/startup` が呼ばれないこと、停止後に子プロセスが終了すること、確認後に本文が変わった場合に実行しないことも確かめます。`GROVE_GROOVY_RUN_SCREENSHOTS` に画像ファイル名の共通部分を指定すると、検索、確認、結果、停止、変更拒否の画面を撮影します。
