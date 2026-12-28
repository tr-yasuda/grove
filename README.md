# Grove ADE

Linux・macOS 向けの開発版。左にセッションとファイル、中央に Codex または Claude Code の実行履歴とレビュー、右に Monaco とターミナルを置く。複数プロジェクトを同じ画面で扱える。初期言語は日本語。Ctrl+Alt+K から English に変更できる。メッセージとコメントには日本語を使用できる。

開発に参加する場合は [AGENTS.md](AGENTS.md) の設計方針、変更範囲ごとの検証手順、レビュー項目を確認する。

ツールバーの「プラグイン」から、Grove 用の拡張を追加できます。[導入・更新・開発手順](docs/plugins.md)を参照してください。

## インストール

NixOS x86_64 では次のコマンドで検証済みの開発版を起動する。継続して使う場合は [Home Manager での導入と更新](docs/release.md) を参照。

```bash
nix run https://github.com/tr-yasuda/grove/archive/refs/heads/development.tar.gz
```

一般の Linux x64 では [Releases](https://github.com/tr-yasuda/grove/releases) から同じリリースの `grove-<版>-linux-x64.tar.gz` と `SHA256SUMS` を空のディレクトリに保存し、そこで実行する。Git と Electron の実行ライブラリが必要。

```bash
sha256sum --check SHA256SUMS &&
  tar -xzf grove-*-linux-x64.tar.gz &&
  ./grove-*-x64/grove
```

利用する [Codex](docs/codex.md) または [Claude Code](docs/claude.md) の公式 CLI を導入してログインし、Grove を起動する環境の PATH に `codex` または `claude` を入れる。

## macOS で使う

Xcode Command Line Tools（未導入なら `xcode-select --install`）と下記の Node.js、Corepack、Python 3 を用意する。Apple Silicon では arm64 版、Intel Mac では x64 版の Node.js を使う。依存の導入前に同じターミナルで次を実行し、続けて「起動」の手順に進む。

```bash
export npm_config_build_from_source=true
```

これにより node-pty は端末の起動に必要な spawn-helper もローカルでビルドする。`pnpm start` で動作を確認したら、次の手順で自分の Mac 用のアプリを作成できる。

```bash
pnpm run package:mac
open release/Grove.app
```

既存の `release/Grove.app` と `release/app-only` は上書きしない。再作成時は先に退避する。ローカル用のアドホック署名のみで、Developer ID 署名・公証や自動配布は行わない。

Finder 起動では Homebrew の標準パスを補う。独自の PATH やバージョンマネージャーが必要なら、認証済みのシェルで `./release/Grove.app/Contents/MacOS/Electron` を実行する。横断検索は Shift 2 回または ⌘K、コマンドは ⌘⇧P、セッション切り替えは Control+Tab を使う。

## 起動

Node.js 24.24.0、Corepack、Git、Python 3、make、C++ コンパイラ、デスクトップ環境が必要。両 OS とも node-pty はネイティブビルドを行う。Debian 系では build-essential と通常の Electron 実行ライブラリを用意する。Grove 自体は pnpm 12.30.1 を使用する。リポジトリ直下で次のコマンドを実行すると、Corepack が `package.json` の `packageManager` に記録したバージョンと SHA-512 を使う。

```bash
node scripts/supply-chain.ts
corepack enable pnpm
corepack install
pnpm --version
```

Node のインストール先に書き込めない場合は、上の `corepack enable pnpm` を次の3行に置き換える。

```bash
mkdir -p "$HOME/.local/bin"
corepack enable --install-directory "$HOME/.local/bin" pnpm
export PATH="$HOME/.local/bin:$PATH"
```

依存関係のインストール時はスクリプトを実行せず、ローカルの Node ヘッダーを指定して PTY だけをビルドする。[依存関係の更新方針](docs/design.md#依存の取得と更新)も参照。

```bash
# Node のヘッダーを含むディレクトリを使う。Nix の設定があれば優先する。
export npm_config_nodedir="${npm_config_nodedir:-$(dirname "$(dirname "$(command -v node)")")}"
test -f "$npm_config_nodedir/include/node/node.h" &&
  pnpm install --frozen-lockfile --ignore-scripts &&
  pnpm run check:deps &&
  pnpm_config_offline=true pnpm rebuild node-pty &&
  pnpm run build
```

ビルド後、使うエージェントの公式 CLI を PATH に入れ、同じシェルから `pnpm start` を実行する。Grove の起動やファイル操作だけならログイン不要。初回は Electron 本体がダウンロードされる。

- [Codex](docs/codex.md) は `codex login status` で確認し、未認証なら `codex login` で ChatGPT にログインする。
- [Claude Code](docs/claude.md) は `claude auth login` で Claude プランにログインする。Grove は Claude Code の送信前に認証方式を確認し、API キーなどの別の認証を検出したら送信を止める。

NixOS で開発する場合は先に `nix-shell` を実行する。nixpkgs の Electron を使用するためバージョン差がある。Node のヘッダーが別の場所にある場合は `npm_config_nodedir` に `include/node/node.h` がある親ディレクトリを指定する。例えばキャッシュ済みの Node 24.24.0 なら `$HOME/.cache/node-gyp/24.24.0` を使う。

## 最初のレビュー

1. **新規セッション** の **エージェント** で Codex または Claude Code を選ぶ。実行先を変えるときは別のセッションを作成する。コミット済みの信頼できるローカル Git リポジトリを選ぶ。HEAD から新規ブランチと worktree が作られる。元の未コミット変更は元のディレクトリに残る。作業先は下部のパスで確認できる。
2. 初回は小さな修正を依頼する。例として「README の起動手順にこのプロジェクトのテストコマンドを追記して」。Ctrl+Enter で送信。実行中は 履歴とツール を確認し、承認時はコマンド、パッチ、権限を読んで判断する。
3. **変更** でファイルを開き、行を選んで Alt+C。コメントを追加し、必要なだけ繰り返す。次回はここからの変更だけを見たい場合、**この版をレビュー済みにする** を押す。**修正を依頼** で未送信分をまとめて依頼する。送信直前に再取得した tree が違う場合は送信を止める。未送信の下書きは「引き継ぎを確認」で旧版と最新の抜粋を確認し、「この位置に引き継ぐ」を選ぶ。候補が複数ある場合は開始行を指定する。抜粋が変わった場合は新しく指摘を作成する。
4. **前回レビュー以降** で記録した版から現在の作業ツリーまでの変更を確認する。**すべての変更** でセッション開始時からの比較に戻る。直近の実行分だけを見る場合は比較元を直近の **実行前**、比較先を **作業ツリー** にすると修正分を確認できる。履歴は中央の **レビュー** から開ける。外部エディタや端末で変更した場合は更新ボタンを押す。再起動時には保存されたセッションを選び、続きの依頼を送る。実行中だったターンは自動再送しない。
5. 次のコミットに含める内容は、レビューの **ステージ済みの差分** から確認する。コミットと取り込みはセッション内のターミナルで行う。GitHub.com を使う場合は、認証済みの GitHub CLI（`gh`）を PATH に入れ、中央の **GitHub** から [PR のレビュー、CI の確認、変更の公開](docs/github.md) を進める。アーカイブは履歴も作業フォルダも削除しない。

**保存範囲に注意**　無視されていない未追跡ファイルも Git のチェックポイントに残る。秘密情報を置く前に除外設定を確認する。全 ref を転送する `git push --mirror` はこれらも送信し得る。ローカルの会話・コード抜粋・ログは暗号化されていない。シェルは通常のユーザー権限で動く。詳細は [Git の保存範囲](docs/git.md)。

セッション作成が途中で止まった場合は、新規セッション画面から[作業ツリーを復旧](docs/git.md#セッション作成が中断されたとき)できる。実行結果を保存できないときは、空き容量や権限を確認して **保存を再試行** を選ぶ。依頼は再送されない。未保存の結果はプロセス内にあるため、保存が終わるまで強制終了しない。

「ビルド・テスト」の **カバレッジレポート** で、[LCOV の未実行行](docs/lcov.md)や [JaCoCo XML の未実行行、部分実行行、分岐](docs/jacoco.md)を確認できます。
**XML テストレポート** では、作業ツリーに生成された JUnit と TestNG の結果を開き、失敗や例外を確認できます。[XML レポートの読み込み方](docs/junit-report.md)
**pnpm 監査レポート** では、保存済みの指摘から影響を受ける版、修正版情報、依存経路を確認できます。[pnpm 監査レポートの読み込み方](docs/pnpm-audit-report.md)

## キーボード

| 操作                     | 初期設定                         |
| ------------------------ | -------------------------------- |
| 横断検索                 | Shift を単独で2回、または Ctrl+K |
| コマンド                 | Ctrl+Shift+P                     |
| 結果の移動・確定・閉じる | ↑ ↓ / Enter / Esc                |
| 新規セッション           | Ctrl+Alt+N                       |
| ファイル / 差分 / 再取得 | Ctrl+Alt+F / D / R               |
| ターミナル               | Ctrl + バッククォート            |
| 入力欄へ移動 / 送信      | Ctrl+Enter                       |
| コメント / 保存          | Alt+C / Ctrl+S                   |
| ショートカット設定       | Ctrl+Alt+K                       |
| ペイン移動・逆移動       | F6 / Shift+F6                    |
| セッション切り替え       | Ctrl+Tab / Ctrl+Shift+Tab        |
| ビルドとテスト           | Ctrl+Shift+F10                   |
| 区切り線の調整           | 矢印で12px、Shift併用で1px       |

設定では変更対象の入力欄を選び、Ctrl か Alt を含むキーを押す。重複する割り当ては拒否する。Shift 連打、セッション切り替え、保存（Ctrl+S）、コメント（Alt+C）は固定。以前の設定でこれらと競合する操作と、その復元で重複する操作は初期値に戻る。ブランチ検索は先端コミットと内容比較、worktree 検索は対応するセッションへの移動に使う。未登録 worktree はパスを表示する。

## 開発とテスト

テスト名は日本語で、操作の条件と期待する結果を書く。プロトコルの識別子や外部ツールの出力は原文のまま扱う。

`pnpm test` は Vitest で UI・単体・統合テストを実行する。Node 環境で実行する統合テストに絞る場合は `pnpm run test:integration`。Git の1万ファイル計測も含める場合は `ADE_BENCH=1 pnpm test`。ブラウザーと Electron の実機能は別途 E2E で確認する。

新しいブラウザー試験は `test/*.e2e.ts` に置く。ビルド後に `pnpm run e2e` を実行すると、既存の試験に続いて Node.js がファイルごとに別プロセスで1件ずつ実行する。

[本番依存](docs/package-ui.md)と[開発・テスト用依存](docs/package-tools.md)の使い方、公式資料、互換APIを残した理由を記録している。

Vite と Vitest は `vite.config.ts` を共有する。編集後は `pnpm run format` で Oxfmt を適用する。CI は `.oxlintrc.json` と `.oxfmtrc.json` に従って警告・不要な抑制・整形違反を検出する。

```bash
pnpm run check:deps
pnpm run check
pnpm run lint
pnpm run format:check
pnpm test
node scripts/lean-linux.ts "$PWD/node_modules/.grove-lean"
PATH="$PWD/node_modules/.grove-lean/bin:$PATH" pnpm run specs
pnpm run build
export CHROMIUM_CHANNEL=chrome
pnpm run e2e
node test/native.ts
```

通信処理のファジングは `pnpm run fuzz`。V8 の実行範囲を使って入力を選ぶ。[対象、反例の再実行、制約](docs/fuzzing.md)を参照。

`pnpm run test:coverage` で Vitest の実行範囲を、`pnpm run test:mutation` で誤実装の検出力を確認する。[試験の選び方と全体100%の判定](docs/test-quality.md)を参照。

fast-check公式の `@fast-check/vitest` を使ったプロパティベーステストだけを実行する場合は `pnpm run test:pbt`。通常の `pnpm test` にも含まれる。[検査内容と失敗の再現方法](docs/properties.md)を参照。

形式検査には Quint と Lean 4 を使用する。Lean の取得には curl、tar、zstd を使う。Lean の取得コマンドは Linux x64 で初回のみ必要。既存の Lean 4.24.0 があれば PATH から利用できる。UI 単体は `pnpm run test:ui`。

テストは一時リポジトリと専用プロファイルを使用する。実際のモデルへのリクエストは送らない。ブラウザ試験はインストール済みのGoogle Chromeを使う例。PlaywrightのChromiumを使う場合は `CHROMIUM_CHANNEL` を設定しない。任意の実行ファイルは `CHROMIUM` で指定できる。Electron 試験は画面が必要。CI は仮想画面で実施する。通常起動のサンドボックス設定は変更しない。

[設計と進捗](docs/design.md) · [検証結果と残課題](docs/quality.md) · [エディタ](docs/editor.md) · [Codex](docs/codex.md) · [Git](docs/git.md)

## エディターと開発ツール

- コマンドパレットの **Spring cron の実行予定** で、式とタイムゾーンから次の一致時刻を計算し、[変更前後の式を比較](docs/spring-cron.md)できます。
- 行を記録するには、ファイルを開いてカーソルを置き、**現在行をブックマーク** を押す。サイドバーの **ファイル** → **ブックマーク** から項目を選ぶとエディターに戻る。名前の変更と解除は各項目から行う。行を照合できないときは、ファイルを開いて目的の行を確認し、登録し直す。ブックマークはセッションごとに保存する。
- ツールバーの **スクラッチ** から、作業ツリーの外でコード片やメモを書き、再起動後も編集できます。[スクラッチの保存と再開](docs/editor.md#スクラッチを書く)
- **Docker Compose サービス** では、選択中の作業ツリーのコンテナ状態と末尾ログを確認できます。[操作と取得範囲](docs/compose.md)を参照してください。
- **すべてを検索** から **作業ツリー内を検索** を開きます。保存済みの本文を大文字と小文字を区別して検索し、結果を選ぶとエディターで一致行を開きます。上限に達したら **続きを検索** で先へ進めます。ファイルの変更で一致行を開けなくなった場合は検索し直してください。
- **コマンドパレット**から **Next.js のファイルルートを開く** を選ぶと、App Router の候補をパスで絞り込んでページやルートハンドラーを開けます。[Next.js のファイルルート](docs/editor.md#nextjs-のファイルルートを開く)
- 保存済みの JavaScript を開き、**Node.js** から[実行、停止点での調査、ステップ操作](docs/node-run.md)を行えます。
- JavaScript・TypeScript の編集中に **ESLint で検査** を選び、対象と実行ファイルを確認して実行します。作業ツリーに導入済みの ESLint が未保存の本文を検査し、**問題** の指摘から行へ移動できます。[実行条件と失敗時の確認先](docs/editor.md#eslint-で未保存の本文を調べる)
- CSS の編集中に **Stylelint で検査** を選ぶと、作業ツリーの設定で未保存の本文を検査し、**問題** から指摘の位置へ移動できます。[Stylelint の実行条件](docs/editor.md#stylelint-で未保存の-css-を調べる)
- **最近開いたファイル**から**最近の位置**を開くと、同じセッションで閲覧した行や保存した編集箇所へ戻れます。[記録される位置と再開方法](docs/editor.md#最近の閲覧位置や編集箇所へ戻る)を参照してください。
- **Prettier で整形** から作業ツリーの Prettier を実行し、未保存の本文との差分を確認できます。**適用** した変更はエディターで元に戻せます。[実行条件と差分の確認](docs/editor.md#prettier-で整形する)
- Angular の TypeScript、テンプレート、スタイルを開き、**Angular の関連ファイル** でコンポーネントが宣言したファイルを行き来できます。[Angular の関連ファイル](docs/editor.md#angular-の関連ファイルを開く)
- エディターで **言語サーバー** を開き、作業ツリーと実行内容を確認して、事前に導入したローカルサーバーに接続できます。gopls では未保存の Go の本文で構造ツリーを開き、診断・定義・参照・補完・ドキュメントも確認できます。[設定と起動手順](docs/editor.md#ローカルの言語サーバーを接続する)を参照。
- Vue 3 の単一ファイルコンポーネントでは、子コンポーネントの props やスロットを補完し、定義へ移動できます。[Vue の設定と起動手順](docs/editor.md#vue-3-の単一ファイルコンポーネントを補完する)を参照してください。
- `application.properties` や `application-dev.properties` の **Spring Boot 設定候補** では、作業先のモジュールが宣言したキーや値をエディターに挿入できます。[Spring Boot の設定補完](docs/editor.md#spring-boot-の設定を補完する)を参照。
- エディターの**ファイルの変更履歴**から、同じセッションのチェックポイントと現在の本文を比較できます。[過去の本文を比較して取り込む](docs/editor.md#チェックポイントからファイルの変更履歴を確認する)を参照。
- エディターに戻ったとき「下書きを復元」で未保存の内容を確認する。ディスクの内容も変わっていれば復元で上書きせず、コピーして照合する。入力中のコメントも比較リビジョンとファイルごとに保存する。秘密情報に注意。
- 「問題」で現在のファイルの診断へ移動する。Java の構文検査・型検査と class 表示には [JDK 17 以上](docs/java.md) が必要。[形式検査](specs/README.md)には Java は不要。
- `.properties` を開いてエディター下の **翻訳差分** を選ぶと、基準文、ロケールの定義、継承元と確認が必要なキーを確認できます。[Java の翻訳差分](docs/java.md#リソースバンドルの翻訳を比較する)を参照してください。
- 保存した単一の Java ソースは、エディターの **Java** から起動できます。停止点で実行を止め、コールスタックとローカル変数を確認できます。[Java の実行とデバッグ](docs/java.md#保存した-java-ソースを実行する)
- Kotlin の編集中に **Kotlin で検査** を選ぶと、`kotlinc` が未保存の本文を単体でコンパイルします。**問題** の指摘から行へ移動できます。[Kotlin/JVM の実行条件](docs/kotlin.md)
- Markdown の「プレビュー」では外部画像やリンクを無効化。SQL の「一時DBで実行」は実行ごとに空の SQLite から始まり、作業ファイルやセッション DB に接続しない。制限は5秒、10表、各200行、合計5千セル・50万文字まで。長いセルは表示を省略する。 既存データがある場合は **移行を試す** から[静止コピーで SQL の移行を試せます](docs/editor.md#sql-の移行を静止コピーで試す)。
- 画面上部の **ビルド・テスト** の隣にある **JFR** で、書き出し済みの `.jfr` を選んで実行サンプルを分析できます。記録全体を Git に残したくない場合は、作業ツリーの外か Git の無視対象に置いてください。[JFR を調べる](docs/jfr.md)
- **ビルド・テスト** を開き、**作業先** からルートまたは `packages/api` のような相対パスを選ぶ。タスクを選び、表示された作業先とコマンドを確認して **実行する**。履歴とセットアップ手順にも作業先が残る。モジュールを移動・削除した場合は、一覧からタスクを選び直す。[対応する定義と実行条件](docs/design.md#モジュールのビルドとテスト)
- Shift 2 回の候補は最大60件。履歴は全セッションの直近の会話イベント最大1万件、各先頭4096文字。古い記録は「以前の履歴」から150件ずつ遡る。

## 配布物を作る

Linux x64 では依存導入と PTY ビルドの後に `pnpm run package:linux` を実行する。NixOS ではクリーンなソースで `nix build "path:$PWD"` を使う。[開発版の配布と安定版のリリース手順](docs/release.md) を参照。

[実測と再現方法](docs/performance.md) · [同梱 ID の調査](docs/ultimate.md) · [機能調査](docs/coverage.md) · [品質評価と引き継ぎ](docs/quality.md)

## 要対応セッション

左の「要対応」で承認・質問待ち、失敗、中断を絞り込む。Ctrl+Tab と Ctrl+Shift+Tab は表示中の一覧だけを順方向・逆方向に切り替える。検索で一覧外のセッションへ移動すると「要対応」は解除される。Shift 2回からも `@inbox`、`@waiting`、`@failed`、`@interrupted`、`@review`（実行完了）、`@running` を指定できる。続けて空白とセッション名を入力し、Enter で移動する。アーカイブは対象外。実行完了には差分がない場合も含まれる。

## レビューと作業の確認

- 変更一覧でファイルを選び「確認済み」を付ける。「未確認のみ」にすると、再変更されたファイルも残る。確認状況は端末のローカル設定に保存する。
- **Git のコミットを比較** またはエディターの **ファイルの変更履歴** から **コミット履歴** を開き、過去のコミットと第一親との差分を確認できます。[コミット履歴を調べる](docs/git.md#コミット履歴を調べる)を参照。
- 差分で行を選び、**行の由来** から変更したコミットとその差分を調べる。[行の選び方と履歴が見つからない条件](docs/git.md#レビューの行を変更したコミットを調べる)
- 「この版をレビュー済みにする」を押すと、ファイルごとの確認状況を変えずに、表示中の比較先をセッションの完了地点として記録する。バイナリなど画面で内容を確認できないファイルは、記録する前に外部で確認する。「前回レビュー以降」で比較中に記録すると、比較元もその版に進む。
- 確認済みファイルの一覧はセッションと比較元の組み合わせごとに1件、完了地点はセッションごとに1件として、更新が新しい順に合計32件、512 KiBまで保持する。起動時には旧形式の記録も整理する。1件で上限を超える場合、確認状況は表示中の画面だけで保持する。依頼やコメントの下書きを保存する容量が足りないときは、最近開いたファイルの履歴を解放して再試行する。まだ足りない場合は、古い確認状況や完了地点から解放する。GitLab の指摘を下書きに追加するときは、確認状況と完了地点を保持する。
- **ビルド・テスト** の **Gradle の依存関係** で、作業先を選び、Configuration を指定して [依存関係のツリー、採用版とその経路](docs/gradle-dependencies.md) を確認できます。
- **ビルド・テスト** の **SARIF レポート** で、[静的解析の指摘を絞り込み、解析時の版のソースを開く](docs/sarif.md)ことができます。
- ローカルのビルド・テスト履歴には実行前の Git tree を表示する。失敗箇所のボタンで実行前のコードを読む。作業先内の絶対パスまたは file URL を含む出力から最大12か所と集計1件を抽出する。実行中の書き換えや無視ファイルの違いは検知できないため、再現性の保証には使わない。Vitest の失敗を名前で絞り込む場合は、[失敗テストの表示を設定する](docs/test-results.md)。
- 「履歴」または「ツール」でタスク結果の **再実行を確認** を選ぶ。現在の作業ツリーのパスとコマンドを確認し、**再実行する** を押すと現在の版で実行し、最新の履歴に結果を追加する。タスクの定義が見つからない場合や、旧版で記録した結果から実行したい場合は、**ビルド・テスト** で現在のタスクを選び直す。確認後に Git のスナップショットが変わった場合は開始を拒否し、エラーを履歴に記録する。Git の無視対象や外部の依存関係の変更はスナップショットから検知できないので、実行前に確認する。
- セッション欄のフォルダーから「作業ツリーの管理」を開く。容量、未追跡・無視ファイルの有無、元の HEAD に含まれないコミットを確認できる。作業先を開いてアーカイブ・復元する。アーカイブしてもディスク使用量は減らない。

## 並行作業と統合

- [作業の分岐とセットアップ](docs/fork-setup.md) · [差分の部分操作](docs/partial.md)
- セッションの **Git stash** から [リポジトリに保存された stash の差分](docs/git.md#stash-に保存された変更を確認する)を閲覧できます。
- セッションの **Git の競合** で実際に競合しているファイルを探し、各版と保存済みの本文を比較してから解消内容をステージします。[競合を解消する手順](docs/git.md#セッション内で-git-の競合を解消する)
- 作業ツリーの管理から同じリポジトリの2件を選ぶ。コミット間は Git の `merge-tree --write-tree` で確認する。Git オブジェクトが生成され、設定済みのマージドライバーが動く可能性がある。未コミットを含む重複は共通祖先からの同一パスに限定。ファイル対ディレクトリ、コードの意味上の衝突は分からない。結果は各100件まで。
- 中央の **GitHub** から [PR の表示と公開](docs/github.md) を操作する。コミットはセッション内のターミナルで行う。
- 中央の **GitLab** から [公開 MR の差分と行の会話](docs/gitlab.md) を開き、確認した指摘を修正依頼の下書きに追加できる。
- マージ方式にはリポジトリで許可された `merge`（マージコミットを作る）、`squash`（1コミットにまとめる）、`rebase`（コミットを積み直す）のいずれかを選ぶ。方式を変更した場合は再確認が必要。指定した方式で即時マージを要求し、キューへの登録・自動マージ・再送は行わない。同一プロセス内で同じ PR に同時にマージを要求できない。
- GitHub CLI の検査一覧は先頭100件で切れる場合がある。100件以上なら Grove からはマージせず、GitHub で確認する。

## 候補を比較する

- [Best-of-N と独立レビュー](docs/candidates.md) で複数の実装を同じ版から試せる。候補の生成や別の作業ツリーでのレビューは実際に利用枠を消費する。
- [変更前後のタスク比較](docs/compare-jobs.md) では2つの版で同じタスクを実行し、タスクが出力した PNG を横に並べて確認できる。
- [Codex の利用量](docs/usage.md) は受信した値だけを表示する。

## 依存関係と仕様

- 「依存関係」で、現在のセッションを開始する前に完了してほしいセッションを選ぶ。間接依存も検査し、循環を拒否する。更新後に依存先の新しい履歴やチェックポイントがあれば確認し、依頼内容を入力して明示的に開始する。依存関係からの起動では、エージェントの初期化後にも開始時の Git ツリーと一致することを確認してから送信する。通常の入力欄には制限をかけない。ビルドを含む最後の実行結果で完了を判定し、他の作業ツリーの変更は自動統合しない。
- [Quint の検査と実装・テストの対応](docs/quint-integration.md) · [変更の影響範囲](docs/impact.md)
