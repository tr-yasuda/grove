# Apache Tomcat で保存済みの WAR を確認する

使用するセッションの作業ツリーで WAR をビルドしておきます。Apache Tomcat 10.1 の Core 配布を展開し、Grove を起動する環境の `PATH` または `JAVA_HOME` で、コンパイラーと JDI を含む JDK 17 以降を指定します。Grove は 256 MiB 以下の通常ファイルを読み取ります。 [Apache Tomcat 10 のダウンロード](https://tomcat.apache.org/download-10.cgi)

1. レビューまたはエディター上部の **Tomcat** を開きます。**作業ツリー内の WAR** に `target/example.war` のような相対パスを入力し、**Tomcat の配置先** に Core 配布を展開したディレクトリーの絶対パスを入力します。
2. **起動内容を確認** を押し、作業ツリー、WAR、SHA-256、Tomcat、Java、接続先を確認します。**起動する** を押すと、一時ディレクトリーにコピーした WAR がユーザー権限で実行されます。信頼できる WAR と Tomcat を選んでください。確認後に対象が変わった場合は、もう一度起動内容を確認します。
3. **デプロイ済み** が出たら、`127.0.0.1` に割り当てられた **接続先 URL** を使えます。**HTTP 応答を確認** を押すと `/` に GET を1件送り、応答のステータスを表示します。デプロイできていても、アプリが `/` にページを持たない場合は HTTP 404 が返ります。起動できない場合やアプリが 4xx または 5xx を返す場合は **Tomcat のログ** を開いて調べます。
4. **停止する** を押し、**停止しました** を確認します。画面を閉じても Tomcat は動き続けます。再度 **Tomcat** を開くと同じセッションの状態を確認できます。Grove の終了時にも停止します。

この確認では WAR をルートコンテキストにデプロイします。Grove が用意した専用の `CATALINA_BASE` を使い、既存の `server.xml`、WAR 内の `META-INF/context.xml`、JNDI リソース、親の環境変数を読み込みません。アプリケーションコードはユーザー権限で動作するため、ファイルやネットワークへ接続できます。ログは Grove の画面で実行ごとに末尾を確認できます。 [Tomcat の組み込み API](https://tomcat.apache.org/tomcat-10.1-doc/api/org/apache/catalina/startup/Tomcat.html)

## 開発時に再現する

Apache Tomcat 10.1 Core を試験専用の位置に展開し、JDK を `PATH` に追加します。ビルド後、次のコマンドで一時リポジトリに生成した WAR を試験します。既存サーバーとの通信は発生しません。

```sh
GROVE_TEST_TOMCAT_HOME=/absolute/path/to/apache-tomcat-10.1 pnpm exec vitest run test/tomcat-war.test.ts
GROVE_TEST_TOMCAT_HOME=/absolute/path/to/apache-tomcat-10.1 node test/tomcat-war.e2e.ts
```
