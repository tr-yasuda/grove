# Gradle の依存関係を調べる

1. 信頼できる Gradle プロジェクトでセッションを開きます。**ビルド・テスト** の **作業先** でルートまたはビルド定義のある子ディレクトリを選び、**Gradle の依存関係** を開きます。
2. **Configuration** に `runtimeClasspath` などを入力します。**依存関係** を空欄にすると `dependencies` でツリーを表示します。両方を空欄にすると Gradle がすべての Configuration を一覧にします。
3. 採用版と経路を詳しく調べる場合は、Configuration と依存関係を指定します。依存関係は `group:name` または名前の一部で指定でき、Gradle の `dependencyInsight` が一致する項目を表示します。
4. **実行内容を確認** を押します。作業ツリーとコマンドを確認し、**Gradle を実行する** を押します。選んだディレクトリに最も近い Gradle Wrapper を使います。Wrapper がなければ PATH の絶対パスから `gradle` を探し、実行ファイルのパスを表示します。作業ツリー外の親にしか Gradle の settings ファイルがない場合は起動を拒否します。Wrapper と設定・ビルドスクリプトはローカルユーザーの権限で動きます。
5. **履歴** または **ツール** のタスク結果でレポートを読みます。最新の実行で採用した版は、ツリーの矢印の右側や詳しい調査の先頭に表示されます。調査では **Selection reasons** に採用理由が出ることがあり、その下に依存元までの経路が表示されます。[Gradle の依存関係レポート](https://docs.gradle.org/current/userguide/viewing_debugging_dependencies.html)

| 表記     | 意味                                                                     |
| -------- | ------------------------------------------------------------------------ |
| `(*)`    | Gradle が同じ枝をすでに表示したため、その枝の子を省略しました。          |
| `(c)`    | バージョンの制約です。対応する依存関係はツリーの別の位置に出ます。       |
| `(n)`    | その依存関係または Configuration は解決できません。                      |
| `FAILED` | その依存関係の解決に失敗しました。タスクが完了した場合にも表示されます。 |

照会は `--offline` と `--no-scan` を指定します。Gradle は依存関係を取得するためにリモートリポジトリへ接続せず、ローカルリポジトリとキャッシュを使います。必要な依存関係がローカルで見つからない場合は `FAILED` や実行エラーを確認してください。Gradle Wrapper の初回起動による配布物の取得や、ビルドスクリプト独自の処理は通信することがあります。[Gradle のオフラインモード](https://docs.gradle.org/current/userguide/dependency_caching.html#sec:offline-mode) · [Gradle Wrapper](https://docs.gradle.org/current/userguide/gradle_wrapper.html)

Gradle の起動時のメッセージは **Gradle の起動出力** を開くと読めます。Gradle 自体が失敗した場合は、タスク結果の終了状態と標準エラーを見ます。依存関係の解決失敗は、タスクの終了状態とは別に表示されます。表示上限を超えた場合は、標準出力の先頭と標準エラーの末尾が残ります。Configuration や依存関係を指定して再度照会すると、出力を絞れます。

同じ条件で調べ直す場合は履歴から **再実行を確認** を押します。起動に使った確認は再利用できません。確認後に作業ツリー、ビルド定義、実行ファイルが変わった場合は Grove が起動を拒否します。**ビルド・テスト** から最新の作業先と条件を確認してください。

実行中は **中断** を押せます。Linux では、Gradle が作った単回の daemon などの追跡済みの子プロセスが終了するまで、セッションで次の実行を開始できません。

## ローカルでの再現

ビルド後、JDK と Gradle 8.14.4 がある環境で `GROVE_TEST_GRADLE=/path/to/gradle node test/gradle-dependencies-browser.ts` を実行します。Chromium でアプリを開き、一時作業ツリーと Gradle の専用ホームを使います。モジュールと Configuration を指定し、ローカルの Maven リポジトリに置いた依存関係で採用版、依存元、枝の省略と解決失敗を照合します。
