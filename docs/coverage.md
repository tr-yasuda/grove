# 参考調査　Ultimate 同梱機能の分類

この一覧は製品調査の記録。Grove は独自の実装で、IntelliJ Platform やそのプラグインを読み込まない。実装順は開発者の作業手順を基準に決める。

対象と数え方は [配布物の確認記録](ultimate.md) を参照。Grove 単体での利用目的を分類した。「部分対応」は表に示す利用目的の一部を Grove で達成できる場合を指す。部分対応はプラグイン互換性や同等性を示すものではない。同じ Grove の機能が複数行に対応する。未実装には汎用端末や色分けだけで可能な操作も含める。

Vitest の失敗は実行前のコードと照合し、LCOV の未実行行はレポート上の行番号として扱う。外部サービスとの連携では明示操作と認証の境界を保つ。現状不要の項目も目的に応じて Electron 向けの代替手段を見直す。

| 同梱 ID                                       | 優先度と状態   | 対応範囲・判断                                       |
| --------------------------------------------- | -------------- | ---------------------------------------------------- |
| AngularJS                                     | 中核・部分対応 | [コントローラー登録へ移動](editor.md)                |
| ByteCodeViewer                                | 中核・部分対応 | JDK の javap による class 表示                       |
| Coverage                                      | 中核・部分対応 | [LCOV と追加行](lcov.md)・[JaCoCo](jacoco.md)        |
| Docker                                        | 中核・部分対応 | build と [Compose の構成・状態・ログ](compose.md)    |
| Git4Idea                                      | 中核・部分対応 | 行の由来、履歴、比較、競合、ステージ、コミット取込   |
| HtmlTools                                     | 中核・部分対応 | [HTML のクラス名から CSS へ移動](editor.md)          |
| JSIntentionPowerPack                          | 中核・部分対応 | [入れ子の if の結合](editor.md)                      |
| JUnit                                         | 中核・部分対応 | [JUnit XML の失敗と例外を確認](junit-report.md)      |
| JavaScript                                    | 中核・部分対応 | [移動・改名・型・変換](editor.md)・[循環](impact.md) |
| JavaScriptDebugger                            | 中核・部分対応 | [Node.js](node-run.md)・[Vite の例外](design.md)     |
| Karma                                         | 中核・部分対応 | [Karma の実行結果と失敗の詳細](karma-results.md)     |
| Lombook Plugin                                | 中核・部分対応 | [Lombok の生成前後の Java を比較](java.md)           |
| NodeJS                                        | 中核・部分対応 | [pnpm 依存](editor.md)、[CPU 計測](node-run.md)      |
| Refactor-X                                    | 中核・部分対応 | [XML の属性を編集](editor.md)                        |
| TestNG-J                                      | 中核・部分対応 | TestNG XML の失敗・再試行・設定結果を確認            |
| Tomcat                                        | 中核・部分対応 | ローカル WAR を Tomcat 10.1 で起動・停止             |
| XPathView                                     | 中核・部分対応 | [編集中の XML を XPath で検索](editor.md)            |
| com.android.tools.gradle.dcl                  | 将来・未実装   | 言語環境、外部サービスや個別の開発手順に合わせて検討 |
| com.deadlock.scsyntax                         | 将来・未実装   | 言語環境、外部サービスや個別の開発手順に合わせて検討 |
| com.intellij                                  | 現状不要       | IDEA のホスト・計測・索引基盤に依存                  |
| com.intellij.LineProfiler                     | 中核・部分対応 | [JFR の行別実行サンプル](jfr.md)                     |
| com.intellij.air                              | 将来・未実装   | 言語環境、外部サービスや個別の開発手順に合わせて検討 |
| com.intellij.aop                              | 中核・部分対応 | [名前付きポイントカットの宣言を開く](java.md)        |
| com.intellij.beanValidation                   | 中核・部分対応 | Java の標準制約の引数を検査                          |
| com.intellij.bookmarks                        | 中核・部分対応 | ファイルと行の登録、名前付きの行への移動             |
| com.intellij.browserControl                   | 将来・未実装   | 言語環境、外部サービスや個別の開発手順に合わせて検討 |
| com.intellij.builtInBrowser                   | 将来・未実装   | 言語環境、外部サービスや個別の開発手順に合わせて検討 |
| com.intellij.cdi                              | 中核・部分対応 | [CDI の注入候補へ移動](java.md)                      |
| com.intellij.chromeConnect                    | 将来・未実装   | 言語環境、外部サービスや個別の開発手順に合わせて検討 |
| com.intellij.compose                          | 将来・未実装   | 言語環境、外部サービスや個別の開発手順に合わせて検討 |
| com.intellij.configurationScript              | 将来・未実装   | 言語環境、外部サービスや個別の開発手順に合わせて検討 |
| com.intellij.copyright                        | 中核・部分対応 | [著作権表示を追加・更新する](editor.md)              |
| com.intellij.cron                             | 中核・部分対応 | [Spring cron の時刻と変更前後の比較](spring-cron.md) |
| com.intellij.css                              | 中核・部分対応 | [CSS 支援とセレクターへの移動](editor.md)            |
| com.intellij.database                         | 中核・部分対応 | SQLite の定義・行比較、抽出、親行、計画、移行試行    |
| com.intellij.debugger.collections.visualizer  | 中核・部分対応 | [停止中の Java リストの要素とフィールド](java.md)    |
| com.intellij.dev                              | 将来・未実装   | 言語環境、外部サービスや個別の開発手順に合わせて検討 |
| com.intellij.dfa.analysis                     | 中核・部分対応 | [Java の値をたどる](java.md)                         |
| com.intellij.diagram                          | 中核・部分対応 | [Java 型階層](java.md)・[参照経路](impact.md)        |
| com.intellij.findusages.ml                    | 将来・未実装   | 言語環境、外部サービスや個別の開発手順に合わせて検討 |
| com.intellij.flyway                           | 中核・部分対応 | [SQL の作成と複数ルートの変更比較](flyway.md)        |
| com.intellij.gradle                           | 中核・部分対応 | 完全パスでのタスク実行、依存経路、採用版の調査       |
| com.intellij.grid                             | 部分対応       | [CSV・TSV のセル編集][delimited-table]               |
| com.intellij.groovy.scripting                 | 中核・部分対応 | [Groovy](groovy-run.md)・[文字列計算](editor.md)     |
| com.intellij.hibernate                        | 中核・部分対応 | [名前付き HQL の宣言移動](java.md)                   |
| com.intellij.ide.policies                     | 将来・未実装   | 言語環境、外部サービスや個別の開発手順に合わせて検討 |
| com.intellij.idea.customization               | 現状不要       | IDEA のホスト・計測・索引基盤に依存                  |
| com.intellij.ja                               | 中核・部分対応 | 日本語 UI と Monaco 翻訳                             |
| com.intellij.java                             | 中核・部分対応 | [検査・実行・デバッグ](java.md)・[構造](editor.md)   |
| com.intellij.java-i18n                        | 中核・部分対応 | [Java の翻訳定義と文字列の外部化](java.md)           |
| com.intellij.java.debugger.agent              | 将来・未実装   | 言語環境、外部サービスや個別の開発手順に合わせて検討 |
| com.intellij.java.ide                         | 将来・未実装   | 言語環境、外部サービスや個別の開発手順に合わせて検討 |
| com.intellij.javaee                           | 将来・未実装   | 言語環境、外部サービスや個別の開発手順に合わせて検討 |
| com.intellij.javaee.app.servers.integration   | 将来・未実装   | 言語環境、外部サービスや個別の開発手順に合わせて検討 |
| com.intellij.javaee.el                        | 中核・部分対応 | [Facelets から Java の読み書き先へ移動](java.md)     |
| com.intellij.javaee.extensions                | 将来・未実装   | 言語環境、外部サービスや個別の開発手順に合わせて検討 |
| com.intellij.javaee.jakarta.data              | 中核・部分対応 | [@Find の引数からフィールドへ移動](java.md)          |
| com.intellij.javaee.jpa                       | 中核・部分対応 | Java と XML の JPA 宣言を一覧から開く                |
| com.intellij.javaee.reverseEngineering        | 将来・未実装   | 言語環境、外部サービスや個別の開発手順に合わせて検討 |
| com.intellij.javaee.web                       | 中核・部分対応 | [Servlet マッピング](servlet-mappings.md)            |
| com.intellij.jsonpath                         | 中核・部分対応 | 編集中の JSON を JSONPath で検索                     |
| com.intellij.ko                               | 将来・未実装   | 言語環境、外部サービスや個別の開発手順に合わせて検討 |
| com.intellij.kubernetes                       | 中核・部分対応 | [Kustomize]・[Helm]・[Pod のログ](kubernetes.md)     |
| com.intellij.liquibase                        | 中核・部分対応 | [変更セットの比較](liquibase-review.md)              |
| com.intellij.lsp.ui                           | 中核・部分対応 | [言語サーバー・構造ツリー・実装検索](editor.md)      |
| com.intellij.mcpServer                        | 将来・未実装   | 言語環境、外部サービスや個別の開発手順に合わせて検討 |
| com.intellij.mermaid                          | 中核・部分対応 | [Markdown の Mermaid 図](editor.md)                  |
| com.intellij.micronaut                        | 中核・部分対応 | [コントローラー宣言から HTTP 下書き](java.md)        |
| com.intellij.microservices.jvm                | 将来・未実装   | 言語環境、外部サービスや個別の開発手順に合わせて検討 |
| com.intellij.microservices.ui                 | 将来・未実装   | 言語環境、外部サービスや個別の開発手順に合わせて検討 |
| com.intellij.modules.asyncProfiler            | 中核・部分対応 | [JFR の呼び出し経路と採取行](jfr.md)                 |
| com.intellij.modules.compose                  | 将来・未実装   | 言語環境、外部サービスや個別の開発手順に合わせて検討 |
| com.intellij.modules.jcef                     | 現状不要       | IDEA のホスト・計測・索引基盤に依存                  |
| com.intellij.modules.jna                      | 現状不要       | IDEA のホスト・計測・索引基盤に依存                  |
| com.intellij.modules.json                     | 中核・部分対応 | JSON の診断と整形                                    |
| com.intellij.modules.pty4j                    | 中核・部分対応 | node-pty による作業ツリー別端末                      |
| com.intellij.modules.ultimate                 | 現状不要       | IDEA のホスト・計測・索引基盤に依存                  |
| com.intellij.navbar                           | 中核・部分対応 | [周辺のファイルを開く](editor.md)                    |
| com.intellij.persistence                      | 中核・部分対応 | JPA の明示的なマッピングと宣言位置を確認             |
| com.intellij.platform.charts                  | 中核・部分対応 | [SQL の結果をグラフで調べる](editor.md)              |
| com.intellij.platform.daemon                  | 将来・未実装   | 言語環境、外部サービスや個別の開発手順に合わせて検討 |
| com.intellij.platform.images                  | 中核・部分対応 | ローカル画像の表示                                   |
| com.intellij.platform.serviceView             | 中核・部分対応 | 作業先を横断する実行・デバッグ一覧                   |
| com.intellij.platform.ssh                     | 将来・未実装   | 言語環境、外部サービスや個別の開発手順に合わせて検討 |
| com.intellij.platform.tasks                   | 中核・部分対応 | [作業項目と記録した差分](git.md)                     |
| com.intellij.platform.testRunner              | 中核・部分対応 | [Vitest の失敗箇所を確認](test-results.md)           |
| com.intellij.platform.vcs                     | 中核・部分対応 | Git のみ                                             |
| com.intellij.plugins.eclipsekeymap            | 中核・部分対応 | `Ctrl+3` をコマンドパレットに追加                    |
| com.intellij.plugins.netbeanskeymap           | 中核・部分対応 | `Ctrl+Shift+F` を作業ツリー内検索に追加              |
| com.intellij.plugins.visualstudiokeymap       | 中核・部分対応 | `Ctrl+T` と `Ctrl+Shift+F` を検索に追加              |
| com.intellij.plugins.webcomponents            | 中核・部分対応 | HTML の独自タグから JS・TS の静的登録へ移動          |
| com.intellij.problemsView                     | 中核・部分対応 | 開いているファイルの問題と位置への移動               |
| com.intellij.properties                       | 中核・部分対応 | Java 翻訳ファイルのキーと継承元を比較                |
| com.intellij.quarkus                          | 中核・部分対応 | [Maven の開発モードを起動・停止](quarkus-dev.md)     |
| com.intellij.react                            | 中核・部分対応 | [JSX の構造表示・React 属性補完](editor.md)          |
| com.intellij.recentFiles                      | 中核・部分対応 | 最近開いたファイルと閲覧・編集した位置へ戻る         |
| com.intellij.searcheverywhere.ml              | 将来・未実装   | 言語環境、外部サービスや個別の開発手順に合わせて検討 |
| com.intellij.settingsSync                     | 将来・未実装   | 言語環境、外部サービスや個別の開発手順に合わせて検討 |
| com.intellij.spring                           | 中核・部分対応 | [Spring Bean の宣言候補を開く](java.md)              |
| com.intellij.spring.boot                      | 中核・部分対応 | 設定メタデータによる properties の補完               |
| com.intellij.spring.boot.initializr           | 中核・部分対応 | [Spring Boot を作成](spring-initializr.md)           |
| com.intellij.spring.cloud                     | 中核・部分対応 | [OpenFeign の HTTP 下書き](java.md)                  |
| com.intellij.spring.data                      | 中核・部分対応 | [派生クエリのプロパティをたどる](java.md)            |
| com.intellij.spring.messaging                 | 中核・部分対応 | Kafka の送信元と受信候補をトピック名で照合           |
| com.intellij.spring.modulith                  | 中核・部分対応 | [境界](spring-modulith.md)・[依存](editor.md)        |
| com.intellij.spring.mvc                       | 中核・部分対応 | Java のマッピング候補から HTTP 下書きを作成          |
| com.intellij.spring.security                  | 中核・部分対応 | [SpEL の Bean 名から宣言を開く](java.md)             |
| com.intellij.srmi.ijs                         | 将来・未実装   | 言語環境、外部サービスや個別の開発手順に合わせて検討 |
| com.intellij.structuralSearch                 | 中核・部分対応 | [Java](java.md)・[Kotlin](kotlin.md)・JS/TS 構文検索 |
| com.intellij.structureView                    | 中核・部分対応 | ファイル構造から移動、JS・TS の階層表示              |
| com.intellij.stylelint                        | 中核・部分対応 | [未保存の CSS を検査](editor.md)                     |
| com.intellij.swagger                          | 中核・部分対応 | [OpenAPI から HTTP の下書きを作成](editor.md)        |
| com.intellij.tailwindcss                      | 中核・部分対応 | Tailwind v4 の言語サーバーによるクラス名補完         |
| com.intellij.thymeleaf                        | 中核・部分対応 | 静的なフラグメント参照から宣言へ移動                 |
| com.intellij.todo                             | 中核・部分対応 | [JS・TS の TODO と FIXME の検索](editor.md)          |
| com.intellij.xml                              | 中核・部分対応 | 整形式チェック。スキーマ検証なし                     |
| com.intellij.zh                               | 将来・未実装   | 言語環境、外部サービスや個別の開発手順に合わせて検討 |
| com.jetbrains.gateway                         | 将来・未実装   | 言語環境、外部サービスや個別の開発手順に合わせて検討 |
| com.jetbrains.performancePlugin               | 現状不要       | IDEA のホスト・計測・索引基盤に依存                  |
| com.jetbrains.plugins.webDeployment           | 将来・未実装   | 言語環境、外部サービスや個別の開発手順に合わせて検討 |
| com.jetbrains.remoteDevServer                 | 将来・未実装   | 言語環境、外部サービスや個別の開発手順に合わせて検討 |
| com.jetbrains.remoteDevelopment               | 将来・未実装   | 言語環境、外部サービスや個別の開発手順に合わせて検討 |
| com.jetbrains.restClient                      | 中核・部分対応 | ローカル送信、モックへの送信と固定 JSON 応答         |
| com.jetbrains.restWebServices                 | 中核・部分対応 | [Jakarta REST の HTTP 下書き](java.md)               |
| com.jetbrains.sh                              | 中核・部分対応 | [検査・整形](editor.md)・[実行](shell-run.md)        |
| com.jetbrains.station                         | 将来・未実装   | 言語環境、外部サービスや個別の開発手順に合わせて検討 |
| intellij.coverageMcp                          | 将来・未実装   | 言語環境、外部サービスや個別の開発手順に合わせて検討 |
| intellij.debuggerMcp                          | 将来・未実装   | 言語環境、外部サービスや個別の開発手順に合わせて検討 |
| intellij.git.commit.modal                     | 中核・部分対応 | [ステージ全体を確認してコミット](git.md)             |
| intellij.indexing.shared.core                 | 現状不要       | IDEA のホスト・計測・索引基盤に依存                  |
| intellij.java.aetherDependencyResolver.plugin | 将来・未実装   | 言語環境、外部サービスや個別の開発手順に合わせて検討 |
| intellij.javascript.eslint                    | 中核・部分対応 | 未保存の JS・TS の ESLint 検査と修正差分の適用       |
| intellij.ktor                                 | 中核・部分対応 | [Ktor の経路から HTTP 下書き](kotlin.md)             |
| intellij.nextjs                               | 中核・部分対応 | App Router のルート候補からソースを開く              |
| intellij.prettierJS                           | 中核・部分対応 | [Prettier の整形差分を確認して適用](editor.md)       |
| intellij.vitejs                               | 中核・部分対応 | [Vite 8 の起動とプレビュー](design.md)               |
| intellij.webp                                 | 中核・部分対応 | WebP 表示                                            |
| intellij.webpack                              | 中核・部分対応 | [別名からファイルへ移動](editor.md)                  |
| jshint                                        | 中核・部分対応 | [未保存の JavaScript を JSHint で検査](editor.md)    |
| org.editorconfig.editorconfigjetbrains        | 中核・部分対応 | インデントの形式と幅                                 |
| org.intellij.groovy                           | 中核・部分対応 | [Groovy の定型コードと構文の色分け](editor.md)       |
| org.intellij.groovy.live.templates            | 中核・部分対応 | [Groovy の定型コードと入力欄の変換](editor.md)       |
| org.intellij.plugins.markdown                 | 中核・部分対応 | 外部リソースを除くプレビュー                         |
| org.intellij.plugins.postcss                  | 中核・部分対応 | [PostCSS の色分け・検査・宣言移動](editor.md)        |
| org.intellij.qodana                           | 将来・未実装   | 言語環境、外部サービスや個別の開発手順に合わせて検討 |
| org.jetbrains.completion.full.line            | 将来・未実装   | 言語環境、外部サービスや個別の開発手順に合わせて検討 |
| org.jetbrains.idea.eclipse                    | 中核・部分対応 | [JDT LS の定義表示と増分ビルド](editor.md)           |
| org.jetbrains.idea.gradle.dsl                 | 中核・部分対応 | [別名から既定カタログへ移動](editor.md)              |
| org.jetbrains.idea.maven                      | 中核・部分対応 | 定義のあるディレクトリ別のビルド・テスト実行         |
| org.jetbrains.java.decompiler                 | 中核・部分対応 | [Vineflower で Java の復元結果を読む](java.md)       |
| org.jetbrains.kotlin                          | 中核・部分対応 | 未保存の .kt を kotlinc で単体検査し、診断位置に移動 |
| org.jetbrains.plugins.docker.gateway          | 将来・未実装   | 言語環境、外部サービスや個別の開発手順に合わせて検討 |
| org.jetbrains.plugins.github                  | 中核・部分対応 | [GitHub.com の PR・Issue・Actions](github.md)        |
| org.jetbrains.plugins.gitlab                  | 中核・部分対応 | [GitLab.com の公開 MR の差分と会話を照合](gitlab.md) |
| org.jetbrains.plugins.gradle                  | 中核・部分対応 | ビルド・[失敗したテストのデバッグ](java.md)          |
| org.jetbrains.plugins.javaFX                  | 中核・部分対応 | [FXML からコントローラーへ移動](java.md)             |
| org.jetbrains.plugins.less                    | 中核・部分対応 | Monaco の Less 支援                                  |
| org.jetbrains.plugins.node-remote-interpreter | 将来・未実装   | 言語環境、外部サービスや個別の開発手順に合わせて検討 |
| org.jetbrains.plugins.remote-run              | 将来・未実装   | 言語環境、外部サービスや個別の開発手順に合わせて検討 |
| org.jetbrains.plugins.sass                    | 中核・部分対応 | Monaco の SCSS 支援                                  |
| org.jetbrains.plugins.terminal                | 中核・部分対応 | xterm.js による入出力                                |
| org.jetbrains.plugins.textmate                | 中核・部分対応 | [TextMate 文法で編集と差分を色分け](editor.md)       |
| org.jetbrains.plugins.vue                     | 中核・部分対応 | [Vue 3 の属性・スロット補完と定義移動](editor.md)    |
| org.jetbrains.plugins.yaml                    | 中核・部分対応 | 構文診断                                             |
| org.jetbrains.security.package-checker        | 中核・部分対応 | 保存済みの pnpm audit レポートを確認                 |
| org.toml.lang                                 | 中核・部分対応 | 構文診断                                             |
| tanvd.grazi                                   | 将来・未実装   | 言語環境、外部サービスや個別の開発手順に合わせて検討 |
| training                                      | 中核・部分対応 | [差分レビューの練習][Review practice]                |
| tslint                                        | 将来・未実装   | 言語環境、外部サービスや個別の開発手順に合わせて検討 |

[Kustomize]: kustomize.md
[Helm]: helm-review.md
[delimited-table]: editor.md#csv-と-tsv-のセルを表で編集する
[Review practice]: design.md#差分レビューの練習
