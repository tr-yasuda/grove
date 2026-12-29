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

PR では依存関係のレビューと Linux、macOS、Nix、ブラウザー、テスト品質の検証を実行する。配布は行わない。通常の PR を main にマージすると、検証が通った時点で GitHub Actions が `dev-<コミットID>` タグを付け、Linux x64 アーカイブと SHA-256 を GitHub のプレリリースとして公開する。開発版は Latest に指定しない。NixOS の更新先の `development` は main の配布に成功した後でのみ早送りする。

GitHub がマージ済み PR と比較リンクを本文に載せる。開発版は main の履歴を親方向にたどり、直近の公開済み開発版と比較する。PR の作成者またはレビュー担当者はマージ前に、新機能・改善に `enhancement`、不具合修正に `bug`、文書に `documentation`、依存更新に `dependencies` を付ける。該当するラベルがない PR は「その他の変更」に入る。[分類の設定](../.github/release.yml)を参照。

## 安定版を公開する

**版更新 PR のマージが公開の決定になる。** main への通常の変更を配布すると、[release-please](https://github.com/googleapis/release-please-action) が次の版を計算し、package.json、.release-please-manifest.json、CHANGELOG.md を更新する PR を作る。次の変更も同じ PR に反映される。破壊的変更は major、`feat` は minor、その他の Conventional Commits は patch を上げる。通常の PR は安定版を公開しない。

1. リリース担当者は `autorelease: pending` ラベルが付いた版更新 PR を開く。Actions に実行の承認待ちが表示されたら、差分とワークフローを確認して承認する。main が進んでいたら最新の変更が反映されるまで待つ。
2. 版番号、変更一覧、CI の結果を確認する。保存形式を変更した場合はマージ前に旧版のテスト用プロファイルのコピーで復旧を試す。認証済み Codex との接続など、CI が代替プロセスを使う操作も必要に応じて確認する。移行や復旧の注意事項は CHANGELOG.md の対象版の見出し直下、GitHub の自動生成部分の前に書く。PR の自動更新で書き換わるため、マージ直前に内容を確認する。
3. 公開してよければ版更新 PR を main にマージする。Actions がマージ後の linux、nix、test-quality、e2e の全ジョブに成功すると、タグを作り、Linux アーカイブと SHA256SUMS を添えて通常の Release を Latest として公開する。別途ワークフローを手動実行する必要はない。Releases で前の公開済み安定版からの変更と添付ファイルを確認する。

## 配布が止まった場合

- 版更新 PR が作成・更新されない場合は、対象の main の **Grove** で `publish` と `release-please` を確認する。リポジトリの **Settings → Actions → General → Workflow permissions** では **Allow GitHub Actions to create and approve pull requests** が必要になる。既定の権限は読み取りのままでよい。
- マージ後の検証に失敗した場合は原因を確認する。一時的な障害なら同じ実行で失敗したジョブを再実行する。タグがある場合は対象コミットと一致するか確かめる。既存のタグや配布物は上書きしない。
- 添付中に Draft が残った場合は、同じ実行の **linux-x64** と照合して不足分だけを補う。本文、アーカイブ、SHA256SUMS を確認し、開発版は Pre-release、安定版は通常の Release として公開してから元の配布ジョブを再実行する。公開が完了するまで版更新 PR の `autorelease: pending` は外さない。このラベルがマージ済み PR に残ると次の版更新 PR が作成されない。
