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

## 安定版を準備する

1. リリース担当者は最新の main から専用ブランチを作り、`git fetch origin --tags` の後に変更のない状態で `pnpm run release` を実行する。現在の package.json に対応する `v<版>` タグからの変更がない場合は停止する。
2. package.json の次の版と CHANGELOG.md を確認する。`!` 付きの Conventional Commit または `BREAKING CHANGE:` は major、`feat` は minor、それ以外は patch を上げる。変更履歴にはマージされたコミットの件名が入る。利用者への影響と復旧条件を補って両ファイルを一緒に PR に出す。マージ前に main が進んだ場合は追加分も反映する。
3. 版を更新した PR を main にマージすると、検証後に Actions が `v<版>` タグを作り、配布物と変更履歴を添えて Draft Release を作る。タグとソースはこの時点で公開される。既存の手動タグによる起動も、タグ名と package.json の版が一致するときに使える。
4. 担当者は下書きからダウンロードした配布物を [インストール手順](../README.md#インストール) で確認する。Nix では対象タグを指定する。通常のサンドボックスで一時 Git リポジトリ、内蔵端末、認証済み Codex、再起動後の履歴を確認する。旧版のテスト用プロファイルのコピーでも復旧を検証し、下書きの内容を確認して手動で公開する。

タグ作成後に通信が止まった場合は、タグのコミットと既存の Release を確認する。同じコミットの処理は Actions から再実行できる。添付に失敗した下書きがある場合は、同じ実行の `linux-x64` 成果物を照合して不足分を補う。開発版の下書きはプレリリースとして公開してから再実行する。既存のタグや配布物は上書きしない。ソースに修正が必要なら新しい版を用意する。
