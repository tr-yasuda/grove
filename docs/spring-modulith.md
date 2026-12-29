# Spring Modulith の境界宣言をレビューする

JDK 17 以降の `java` が PATH にある環境で Grove を起動します。

1. レビューの **比較元** と **比較先** で版を選びます。比較先が **作業ツリー** の場合、ファイルを保存し、**変更を再読み込み** でレビューの版を更新します。
2. **Modulith** を開き、表示された版を確認して **宣言を比較** を選びます。Grove は、変更された Java の `package-info.java` にある境界宣言を比べます。
3. 比較元か比較先の行番号を選びます。Grove はその版のパス、行、Git オブジェクト ID、読み取り専用の宣言本文を表示します。削除した宣言は比較元から開けます。比較後に作業ツリーの対象ファイルが変わった場合は、変更を再読み込みして比較し直します。Git の属性で本文が変換されているなど、作業ツリー側を照合できない場合は **比較時の Git 版を開く** で記録された宣言を確認できます。

レビューの版が更新されても、開いている結果には比較した版が表示されます。**宣言を比較** を押すと更新後の版に切り替わります。Git の置換参照がある場合は、通常のレビューが表示する版と確認できる Git オブジェクトが一致しないため、比較を開始できません。

`@ApplicationModule` では `id`、`type`、`allowedDependencies` を比べます。`id` の省略と空白だけの指定では、Spring Modulith が決める既定の ID が使われます。`type` を省略すると `CLOSED` になります。`allowedDependencies` を省略するか、既定値と同じ文字列リテラル 1 件を指定した場合、宣言による許可先の制限はありません。明示的に `{}` にすると、他のアプリケーションモジュールへの依存を許す項目が空になります。共有モジュールなど、実際のアクセスの判定は Spring Modulith が行います。[ApplicationModule API](https://docs.spring.io/spring-modulith/docs/current/api/org/springframework/modulith/ApplicationModule.html)

`@NamedInterface` では `name` と `value` に指定した名前を比べます。両方が既定値の場合はパッケージ名の最後の部分が使われます。パスが変わった宣言は元のパスで削除、新しいパスで追加と表示します。[NamedInterface API](https://docs.spring.io/spring-modulith/docs/current/api/org/springframework/modulith/NamedInterface.html)

Grove は修飾名か明示的な import でアノテーションを識別し、指定値を Java のリテラルと列挙定数から読み取ります。ワイルドカード import でしか識別できない宣言、定数参照、構文エラー、リンクのあるファイルは判定できなかったファイルとして表示します。一度に 128 ファイルの変更、各版のファイルごとに 64 KiB、両版の解析対象の合計 2 MiB まで読み取ります。全体の上限に達した場合は差分が小さい版を選びます。

暗黙のモジュール、型に付いた宣言、検出戦略や実際の依存関係は、プロジェクトの `ApplicationModules.verify()` を実行して確認します。[Spring Modulith の検証手順](https://docs.spring.io/spring-modulith/reference/verification.html)
