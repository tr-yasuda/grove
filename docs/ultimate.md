# IntelliJ IDEA Ultimate の同梱プラグインを特定する

2026年12月25日時点の対象は、JetBrains が [製品リリース API](https://data.services.jetbrains.com/products/releases?code=IIU&latest=true&type=release) の `IIU` で返した安定版 2026.3.2（2026年12月17日公開、IU-263.9005.84）。[Linux x64 版](https://download.jetbrains.com/idea/idea-2026.3.2.tar.gz) の `idea-IU-263.9005.84/product-info.json` から得た **169件の ID** を [ultimate.json](ultimate.json) に収録した。ID は空白や大文字小文字を含め配布元の表記を維持している。

## 数え方

- [JetBrains のプラグイン設定](https://www.jetbrains.com/help/idea/plugins-settings.html) でいう Bundled が対象。導入後に提案される Suggested や利用者が追加したプラグインは含めない。
- [IntelliJ Platform の製品情報仕様](https://plugins.jetbrains.com/docs/intellij/tools-intellij-platform-gradle-plugin-types.html) に従い、`bundledPlugins` にある ID を数えた。同じ配布物の `layout` で `kind` が `plugin` の項目とも重複なしで一致した。別名やサブモジュール、個別 JAR は加算していない。
- 集計には `com.intellij` や `com.intellij.modules.ultimate` などの基盤 ID も含まれる。各 ID が単独で切り替え可能とは限らない。配布時の同梱と初回起動時の有効状態、契約で使用できる機能、Grove の対応状況は別々に扱う。初回起動時の有効状態は調べていない。
- 配布物末尾を部分取得し、メタデータを取り出した。Linux 版は tar ヘッダを確認し、JSON をパースした。[Windows x64 ZIP](https://download.jetbrains.com/idea/idea-2026.3.2.win.zip) と [JetBrains Maven の共通 ZIP](https://www.jetbrains.com/intellij-repository/releases/com/jetbrains/intellij/idea/ideaIU/2026.3.2/ideaIU-2026.3.2.zip) の同一ビルドでも、各 JSON の `bundledPlugins` が順序を含め一致した。配布ファイル全体のハッシュは未検証。プラグイン本体は収録していない。

## 手元の配布物で照合する

リポジトリのルートで Node.js 24 から実行する。

```sh
node scripts/verify-ultimate.ts /path/to/idea-IU-263.9005.84/product-info.json
```

製品コード、版、ビルド、対象 OS と CPU、ID 集合、重複、layout との一致を検査する。別ビルドや ID の差分は失敗として返す。Linux x64 版の JSON 自体の SHA-256 は [収録データ](ultimate.json) に記載した。対象の OS と CPU を含む共通配布物では同梱プラグインが同じでも JSON 全体が異なるので、その場合は注意を表示する。
