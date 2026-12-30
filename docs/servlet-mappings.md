# web.xml の Servlet マッピングを調べる

1. セッションのエディターで `WEB-INF/web.xml` を開き、このファイルの操作から **Servlet マッピング** を選びます。
2. URL パターン、`servlet-name`、クラス名、JSP のパスで一覧を絞り込めます。URL パターンを選ぶと、現在のエディターで `url-pattern` の行に移動します。宣言が同じファイルにあり一意なら、`servlet-name` と `servlet-class` または `jsp-file` の行も開けます。
3. **Java ソース候補** が表示されたら、パスを確認して選びます。保存済みの `src/main/webapp/WEB-INF/web.xml` から、同じモジュールの `src/main/java` に対応する型が一つ見つかった場合に表示します。Git 管理下の Java ファイルと、Git が除外していない未追跡の Java ファイルを調べます。Grove を起動した環境の PATH に JDK 17 以降の `java` が必要です。
4. XML を編集中は、その本文の XML 行に移動できます。Java の候補を開くには文書を保存して、一覧を開き直してください。外部でファイルが変わった場合は **変更を再読み込み** を押してから一覧を開き直します。

`/` は既定の Servlet、空の `url-pattern` はアプリケーションのコンテキストルートを指します。重複、無効なパターン、この記述子内で宣言を確認できない名前、JSP、Java ソースが見つからない場合は、それぞれ一覧に表示します。 [Jakarta Servlet 6.0 §12.2](https://jakarta.ee/specifications/servlet/6.0/jakarta-servlet-spec-6.0.html#specification-of-mappings)

一覧には、開いている記述子の内容を表示します。DOCTYPE を含む文書は解析できません。Java の検索中も XML の行を開けます。コンテナーで使う実効構成を確認するには、`web-fragment.xml`、注釈、プログラムによる登録、配布された WAR の内容も確認してください。 [Jakarta Servlet 6.0 §8](https://jakarta.ee/specifications/servlet/6.0/jakarta-servlet-spec-6.0.html#annotations-and-pluggability)
