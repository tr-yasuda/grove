# テストで実行した行を確認する

## レビューの追加行を計測する

セッションの作業ツリーのルートで Vitest 4.1 以降の 4.x または 5.x と、同じ版の `@vitest/coverage-v8` を `node_modules` に導入します。依存パッケージの実体はその `node_modules` 内に置きます。Grove から実行するとそのプロジェクトのテストや設定を読み込むため、信頼できる作業ツリーで使います。[Vitest の V8 provider](https://vitest.dev/guide/coverage#v8-provider)

1. レビューの変更一覧から、追加行がある JavaScript または TypeScript ファイルを開きます。
2. **追加行のカバレッジ** → **Vitest で計測する** を押します。Grove が作業ツリーのルートからテストを実行し、その実行で生成した LCOV を読み込みます。
3. 変更後の行番号の横と結果欄で、**実行済み・未実行・未記録**を確認します。未記録には TypeScript の型定義など、レポートに記録されない追加行が含まれます。未実行は LCOV に実行回数ゼロと記録された行です。

作業ツリーを変更した場合は **変更を再読み込み** してから計測し直します。レビューの比較先が過去の版の場合は、**変更を再読み込み** で現在の作業ツリーに切り替えて計測します。

Vitest が失敗した場合は、作業ツリーのルートで次のコマンドを実行し、Vitest が端末に出すエラーを確認します。レポートは `mktemp -d` が作成した一時ディレクトリに出力します。

```sh
./node_modules/.bin/vitest run --coverage.enabled --coverage.provider v8 \
  --coverage.reporter lcovonly --coverage.reportsDirectory "$(mktemp -d)" \
  --coverage.allowExternal=false --coverage.reportOnFailure=false \
  --coverage.thresholds.autoUpdate=false --passWithNoTests=false --update=none
```

### 実 Vitest を使うレビューのブラウザー試験

Grove をビルドし、Vitest と同じ版の `@vitest/coverage-v8` を導入したテスト用プロジェクトを用意します。導入先の絶対パスを指定して試験を実行します。試験は一時作業ツリーにテストデータを作り、指定した依存を作業ツリーへコピーします。変数を指定しない場合も、作業ツリーの版の照合と LCOV から行への反映を試験します。

```sh
GROVE_LCOV_VITEST_PROJECT=/absolute/path/to/test-project node --test test/lcov-changes.e2e.ts
```

## LCOV レポートを読み込む

[LCOV 2.6 の形式](https://github.com/linux-test-project/lcov/blob/v2.6/docs/man/geninfo.rst#tracefile-format) の行別記録（`DA`）を使います。関数と分岐のカバレッジは集計しません。

1. テストツールで、セッションの作業ツリー内に LCOV レポートを生成します。
2. セッションを選び、**ビルド・テスト** の **カバレッジレポート** を開きます。作業ツリーからの相対パスを入力し、**レポートを読み込む** を押します。既定のパスは `coverage/lcov.info` です。
3. 複数のファイルがある場合は、ファイル名で絞り込めます。未実行の行があるファイルを開くと、**未実行の行** に行番号が表示されます。レポートに記録されたファイルパスの表記と行番号が複数のテスト結果で一致するときは、1件でも実行された行を実行済みとして数えます。レポートに行の記録がないファイルには **行の計測記録なし** と表示します。

同じパスの版（`VER`）や同じ行のチェックサムが食い違う場合、レポート全体を読み込めません。対象の版を揃えてレポートを生成し直してください。

表示するファイルと行番号はレポートの記録です。計測時のソース版は未確認なので、行番号を使う前に対象の版を確認してください。取り込みには作業ツリー内の通常ファイルを使います。コメントを含む空でない行が25万行を超える場合、またはファイルが8 MiBを超える場合は、テストツールで対象ファイルを絞って出力し直してください。
