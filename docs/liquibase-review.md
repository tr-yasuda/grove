# Liquibase の changelog を比較する

レビューの **比較元** にコミットまたはセッションのチェックポイントを選び、**比較先** を **作業ツリー** にして **Liquibase** を開きます。Grove が作業ツリーの保存済みファイルを読み取るので、比較したい変更は先に保存してください。

1. **ルート changelog** に起点となる XML・YAML ファイルを、作業ツリーからの相対パスで入力します。たとえば `src/main/resources/db/changelog/master.xml` を指定します。
2. **検索ディレクトリー** に Liquibase の検索パスに相当する作業ツリー内のディレクトリーを一つ指定します。たとえば `src/main/resources` を入力します。作業ツリーのルートを起点にする場合は `.` を入力します。`relativeToChangelogFile: true` の `include` と `sqlFile` は、それぞれを記載した changelog のディレクトリーから解決します。
3. **比較する** を押します。追加・変更・削除と、両方の版にある changeset の宣言順の入れ替わりを表示します。識別子は `logicalFilePath::id::author` の順で表示し、論理パスの指定がない場合は検索ディレクトリーからのパスを使います。
4. 差分の **比較元** を押すと、指定した版の宣言行が表示されます。**作業ツリー** を押すと、比較した版の宣言行をエディターで開きます。比較の後にファイルが変わっていたら、保存して比較し直してください。

`include` は記載された位置で展開します。changeset の宣言に加え、親の `context`、`contextFilter`、`labels`、`ignore`、changelog 全体の `preConditions`、`sqlFile` の内容を比較します。rollback にある `sqlFile` も対象です。論理パスの優先順位は Liquibase Community 5.0.4 の既定設定で、新規に適用する場合に合わせています。changeset の `logicalFilePath` を優先し、直接記載された changelog、直近の `include` の指定、先祖 changelog の宣言の順で次の候補を選びます。

**比較できなかった箇所** が出た場合は、版、パス、行を確認します。重複する識別子、循環、参照切れ、リンク、`includeAll`、変数展開、対応外の形式や宣言があると、比較できた箇所の差分と診断を表示します。必須の参照などを調べられなかった場合は、診断の原因を解消して再比較してください。`errorIfMissing: false` の `include` が存在しない場合は、その参照を除いた宣言で比較します。入力は UTF-8 のローカルファイルに限ります。1 ファイルは 256 KiB、読み取った入力は片側 4 MiB、changeset は片側 400 件までです。

この比較は保存済みの宣言を対象とします。実行順、DB の適用状態、適用の可否や Liquibase のチェックサムは、対象環境の Liquibase で確認してください。Grove の比較に Liquibase CLI や DB 接続は不要です。

[Liquibase の include](https://docs.liquibase.com/community/reference-guide-5-0-3/changelog-attributes/include) · [logicalFilePath](https://docs.liquibase.com/community/reference-guide-5-0-3/changelog-attributes/logicalfilepath) · [sqlFile](https://docs.liquibase.com/community/reference-guide-5-0-4/change-types/sqlfile)
