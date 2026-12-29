# Quarkus を開発モードで実行する

Linux で Quarkus Maven プロジェクトのセッションを開きます。作業ツリーのルートにある単一モジュールの `pom.xml` の `build/plugins` に Quarkus Maven プラグインが必要です。グループ ID は直接指定するか、同じ POM のプロパティから参照します。親 POM を使う場合は、`parent` に `<relativePath/>` を指定して Maven リポジトリーから解決します。Grove は実行可能な `mvnw` を優先し、作業ツリーに Wrapper がない場合は Grove の `PATH` から `mvn` を選びます。プロジェクトに合う JDK を Grove の `PATH` または `JAVA_HOME` に指定してください。 [Quarkus と Maven](https://quarkus.io/version/3.40/guides/maven-tooling/)

1. レビューまたはエディター上部の **Quarkus** を開き、**起動内容を確認** を押します。作業ツリー、Java、Maven のコマンドと設定ファイルを確認し、**起動する** を押します。起動直前の照合で設定の変更を検出すると、再確認を求めます。Wrapper が Maven を準備している間も、Grove や別のエディターで保存した設定を Maven が読み込む場合があります。起動設定を変更するときは、先に開発モードを停止してください。
2. **Maven のログ** を読みます。Maven の実行中は、依存の解決やコンパイルにも時間がかかります。応答を調べるときは、対象の URL を記述した `.http` を開き、[**HTTP リクエスト** から送信](editor.md#ローカル-api-に-http-リクエストを送る)します。接続できない場合や別のサービスが同じポートを使っている場合は、ログとプロジェクトのポート設定を確認してください。
3. Java ソースやリソースを保存し、同じリクエストを再度送信すると、Quarkus の開発モードが保存した変更を反映します。Maven の起動設定を変えた場合は、停止してから確認し直してください。
4. **停止する** を押し、**停止しました** が出てからアーカイブします。画面を閉じたり別のセッションへ移動したりしても、Maven は動き続けます。**Quarkus** を開き直すとそのセッションの状態とログを読めます。Grove の終了時にも各セッションのプロセスを止めます。終了を確認できない場合は、**終了を再確認** を押します。

Grove は確認画面に表示した引数でデバッガー、Dev Services、Quarkus のビルド分析を無効にし、HTTP と管理インターフェースに `127.0.0.1` を指定します。`--file` で確認済みのルート POM を指定します。ポートはプロジェクトの Quarkus 設定に従います。Wrapper、Maven プラグイン、プロジェクトのコードはユーザー権限で実行され、依存のダウンロードや別のネットワーク接続もできます。信頼できるプロジェクトと実行元を確認してください。 [Dev Services](https://quarkus.io/version/3.40/guides/dev-services/) · [管理インターフェース](https://quarkus.io/version/3.40/guides/management-interface-reference/) · [ビルド分析](https://quarkus.io/version/3.40/guides/build-analytics/)

Maven には一時ホームと、Grove プロファイルにあるセッション専用依存キャッシュを渡します。起動元のシェルの環境変数と普段の Maven ユーザー設定は引き継がれないため、プロジェクトが独自リポジトリーや認証を必要とする場合は、その要件に合う設定を用意してください。

## 実 Maven で検証する

Linux で Maven 3.9.16 と JDK 17 以降を用意します。[試験フィクスチャ](../test/fixtures/quarkusProject.ts) の Quarkus 3.40.1 プロジェクトを使い、専用の Maven ホームとローカルリポジトリーで一度 `quarkus:dev` を起動して依存を取得し、停止します。そのローカルリポジトリーを指定して、ビルド済みの Grove を Chromium で操作します。試験時は Maven のオフラインモードを使います。

```sh
pnpm run build
GROVE_TEST_MAVEN=/absolute/path/apache-maven-3.9.16/bin/mvn \
GROVE_TEST_MAVEN_REPOSITORY=/absolute/path/fixture-repository \
  node --test test/quarkus-dev.e2e.ts
```
