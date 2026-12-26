# Grove の導入とリリース

## NixOS で使う

x86_64 の Home Manager 構成に次の入力を追加し、outputs で受け取った `grove` を Home Manager モジュールに渡す。Git の SHA-256 形式に未対応の Nix でも取得できるように、GitHub のソースアーカイブを指定する。

```nix
inputs.grove.url = "https://github.com/tr-yasuda/grove/archive/refs/heads/development.tar.gz";
```

```nix
home.packages = [ grove.packages.x86_64-linux.default ];
```

構成をビルドして適用し、アプリ一覧の「Grove ADE」か `grove` から起動する。Codex と Claude Code はそれぞれ既存の CLI と認証を使う。端末からだけ接続できる場合はデスクトップセッションの PATH を確認する。

`development` は main の Linux 配布と Nix ビルドが成功したコミットを指す。更新時は `nix flake update grove` を実行し、lock の差分を確認して構成を再適用する。直前のアーカイブがキャッシュされている場合は `nix flake update grove --refresh` を使う。版を固定する場合は URL の `refs/heads/development` を Releases で選んだ `refs/tags/<タグ名>` に置き換える。アプリ内の自動更新はない。

## 更新と復旧

更新前に編集中の内容を保存し、実行中の依頼が終わってから Grove を終了する。Linux の標準プロファイルは `${XDG_CONFIG_HOME:-$HOME/.config}/grove-ade` にある。プロファイル全体を自分だけが読める別の場所にコピーする。会話とコードが含まれるため公開しない。Git の作業ツリーは別に保存されるので、未コミットの変更も保全する。

以前の世代に戻しても SQLite は更新後のまま残る。旧版が開けない場合は Grove を終了し、更新後のプロファイルを別名に退避してからバックアップのコピーを元の場所に戻す。バックアップ後の履歴はそのコピーには含まれない。作業ツリーとの差分と依頼の送達状況を確認してから作業を再開する。

## 配布を検証する

- 一般 Linux x64 では [起動手順](../README.md#起動) の依存検証と PTY 再構築を済ませ、クリーンな作業先で `pnpm run package:linux` を実行する。既存の同名ディレクトリは上書きしない。`release/assets` にアーカイブと SHA-256 ができる。ハッシュは破損検出用で、署名ではない。
- 隔離した CI 環境で `sh test/staged-linux.sh` を実行する。展開後の起動と、試験用の入口と Codex 代替プロセスを使った操作・再起動を検査する。通常利用でサンドボックスを無効化しない。
- NixOS では `path:` が未追跡ファイルも Nix ストアにコピーするため、タグのアーカイブを展開したクリーンなソースで `nix build "path:$PWD" --no-update-lock-file` を実行する。pnpm の版と実行ファイルのハッシュ、依存ストアのハッシュは package.nix にある。依存更新時は固定版、署名、監査結果を確認し、依存ストアの hash を一時的に `lib.fakeHash` にして再取得し、検証したハッシュに置き換えて再ビルドする。Electron の版は package.json と一致させる。

## main の変更を配布する

PR では依存関係のレビューと Linux、macOS、Nix の検証を実行する。配布は行わない。通常の PR を main にマージすると、検証が通った時点で GitHub Actions が `dev-<コミットID>` タグを付け、Linux x64 アーカイブと SHA-256 を GitHub のプレリリースとして公開する。開発版は Latest に指定しない。NixOS の更新先の `development` は main の配布に成功した後でのみ早送りする。

GitHub がマージ済み PR と比較リンクを本文に載せる。開発版は main の履歴を親方向にたどり、直近の公開済み開発版と比較する。PR の作成者またはレビュー担当者はマージ前に、新機能・改善に `enhancement`、不具合修正に `bug`、文書に `documentation`、依存更新に `dependencies` を付ける。該当するラベルがない PR は「その他の変更」に入る。[分類の設定](../.github/release.yml)を参照。

## 安定版を準備する

1. リリース担当者は最新の main から専用ブランチを作り、`git fetch origin --tags` の後に変更のない状態で `pnpm run release` を実行する。現在の package.json に対応する `v<版>` タグからの変更がない場合は停止する。
2. package.json の次の版と CHANGELOG.md の見出しを確認する。`!` 付きの Conventional Commit または `BREAKING CHANGE:` は major、`feat` は minor、それ以外は patch を上げる。移行・復旧の注意事項や PR 一覧に出ない変更は見出しの下に書き、両ファイルを一緒に PR に出す。マージ前に main が進んだ場合は版と注意事項を再確認する。
3. 版を更新した PR を main にマージすると、検証後に Actions が `v<版>` タグを作る。タグとソースはこの時点で公開される。手動でタグを push する場合もタグ名と package.json の版を一致させる。この段階では Release は作られない。
4. Actions の **Grove** で対象コミットの push が成功したことを確認する。実行 URL の `/actions/runs/` 直後の数値を控え、同じ実行の **linux-x64** をダウンロードして空のディレクトリに展開する。[インストール手順](../README.md#インストール)で SHA-256 を照合して起動する。Nix では対象タグを指定する。通常のサンドボックスで一時 Git リポジトリ、内蔵端末、認証済み Codex、再起動後の履歴を確認する。旧版のテスト用プロファイルのコピーでも復旧を検証する。失敗した場合は公開しない。
5. 確認したアーカイブの SHA-256 と実行 ID を使い、リポジトリ直下から次を実行する。タグ、実行 ID、ハッシュは対象の値に置き換える。

   ```bash
   gh workflow run publish-stable.yml --ref 'v<版>' -f run_id='<実行ID>' -f sha256='<SHA256SUMSの先頭64文字>'
   ```

   **安定版の公開** が同じコミットの成功した push から配布物を取得し、ハッシュが一致すると通常の Release を Latest として公開する。Releases でアーカイブと SHA256SUMS、注意事項、前の公開済み安定版からの PR 一覧を確認する。以前の安定版がまだ公開されていない場合は最初の安定版タグから比較する。

## 公開を再試行する

タグや添付の途中で通信が止まった場合は、タグのコミットと既存の Release を照合する。タグ作成前なら元の CI を、安定版のタグ作成後で Release がなければ確認済みの実行 ID とハッシュで公開を再試行する。成果物が期限切れなら同じコミットの CI を再実行し、新しい成果物を再確認する。

添付中に残った Draft は自動公開しない。元の実行の配布物と照合して不足分だけを補い、本文と両ファイルを確認してから、開発版は Pre-release、安定版は通常の Release として公開する。開発版では元の CI を再実行して development の更新を確認する。既存のタグや配布物は上書きしない。ソースに修正が必要なら新しい版を用意する。
