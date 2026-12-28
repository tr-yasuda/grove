# Docker Compose の構成・状態・ログを確認する

## 起動前に実効構成を確認する

1. 設定ファイルのある作業ツリーのセッションを開く。
2. コマンドパレットから **Docker Compose の実効構成** を開く。
3. **設定ファイル（上から適用）** に、作業ツリーからの相対パスを1行に1件入力する。例として `compose.yaml` の次の行に `compose.local.yaml` を入力すると、後者が上書きに使われる。設定ファイルは8件まで指定できる。
4. プロファイルを使う場合は **プロファイル** に名前を入力する。複数の名前は空白またはカンマで区切る。
5. **構成を取得** を押す。プロジェクト名の下に有効なサービスが並び、各サービスのイメージ、依存先、公開ポートを確認できる。公開ポート欄には、`ports` に設定したホスト側とコンテナ側のポートが並ぶ。`expose` はコンテナ間で使うポートを指定する。ホスト側のポートを使えるかどうかは、コンテナを起動するときに Docker が判定する。

作業ツリー上に保存した YAML を使う。設定を変えたら保存して構成を取り直す。取得中に設定ファイルが書き換わった場合は、Grove が結果を破棄し、再取得を案内する。

Grove は Docker CLI の Compose プラグインを使う。プラグインをユーザー専用の Docker 設定ディレクトリーにだけ置いている場合は、Docker CLI がシステム設定で発見できる場所に置く。この確認では Docker Engine への接続は不要。[Docker CLI プラグインのインストール](https://docs.docker.com/compose/install/linux/)

設定ファイルには、1件128 KiBまでの YAML 1.2 文書を指定する。シンボリックリンクとハードリンクは使えない。追加のファイルを読み込む `include`、`extends`、`env_file`、`label_file`、ファイル参照の `configs`・`secrets` を含む場合、Grove は対象の設定ファイルを示して取得を止める。作業ツリーの `.env` や Grove の起動環境の変数は Compose に渡さない。変数の展開には、Compose が定義する値と設定ファイルの既定値を使う。`PWD` は確認用の一時ディレクトリーを指す。普段の起動が外部の変数値を必要とする場合は、ターミナルで普段の引数を使って `docker compose config` を実行する。[Compose のファイルの上書き順序](https://docs.docker.com/compose/how-tos/multiple-compose-files/merge/) [Compose の信頼モデル](https://docs.docker.com/compose/trust-model/)

## 作成済みコンテナの状態とログを確認する

1. 確認する作業ツリーのセッションを開く。
2. コマンドパレット（初期設定では `Ctrl+Shift+P`）から **Docker Compose サービス** を開く。
3. 表示された作業ツリーを確認して **状態を取得** を押す。Grove は起動環境の Docker コンテキスト名と Unix ソケットを表示し、作業ツリーのルートを使うコンテナを Compose プロジェクトとサービスごとに並べる。サービスに複数のコンテナがあれば、各コンテナの状態を確認できる。
4. 対象のコンテナの **ログを表示** を押す。Grove は時刻付きの末尾200行を取得し、末尾64 KiBまでを表示する。先頭を省いたときは画面に表示する。取得中は **中断** を押せる。Docker からの取得が8秒で完了しなければ Grove が中断する。

停止したコンテナも一覧に残る。まだ作成されていないサービス、別の作業ツリーで作成したコンテナ、`docker compose run` の一時コンテナは一覧に出ない。空の一覧が表示されたら、Docker コンテキストと Compose のプロジェクトディレクトリを確かめる。`-f` を使う場合、既定のプロジェクトディレクトリは最初の設定ファイルのあるディレクトリになる。`--project-directory` を指定した場合はそのディレクトリになる。シンボリックリンク経由で作成したコンテナは、ラベルのパス表記が異なると表示されない。コンテナを作成するときは、Grove に表示される実パスを `--project-directory` に指定する。[Compose のプロジェクトディレクトリ](https://docs.docker.com/reference/cli/docker/compose/#use--f-to-specify-the-name-and-path-of-one-or-more-compose-files)

Docker CLI は Grove の起動環境の `PATH` に置く。リモートの Docker コンテキストを選んでいる場合は、ローカルの Unix ソケットを使うコンテキストで状態を取得し直す。[Docker コンテキスト](https://docs.docker.com/engine/manage-resources/contexts/)

コンテナが置き換わったり、Docker コンテキストが切り替わったりした場合は **状態を取得** を押して一覧を取り直す。状態が表示されてもログを取得できない場合は、コンテナの `logging.driver` を確かめる。`none` の場合はログが記録されない。ログ本文はダイアログを閉じると破棄され、会話の履歴や Grove のデータベースには保存されない。[Docker のログドライバー](https://docs.docker.com/engine/logging/configure/#supported-logging-drivers)

## 照合方法

Docker Compose のプロジェクト名は、別の作業ツリーと重複しうる。Compose 設定からプロジェクト名を解決して一覧を取る案では、設定を変更したときに同名の別作業ツリーのコンテナを表示するおそれがある。Grove は Docker のラベルフィルターと Compose のラベルを使い、Git が登録した Grove の作業ツリーのルートとラベルの作業ディレクトリを照合する。[Compose のラベル](https://github.com/docker/compose/blob/v5.7.1/pkg/api/labels.go) · [Docker のラベルフィルター](https://docs.docker.com/reference/cli/docker/container/ls/#label)

ログを取得するたびに、Docker コンテキストと対象を照合し直してから、一覧にあった完全なコンテナ ID を `docker container logs` に渡す。ログの表示前にも同じソケットでコンテナを照合し、不一致なら取得した内容を破棄する。Compose 設定ファイルや環境ファイルの評価、起動・停止・削除は発生しない。Grove の保存形式は変わらず、旧版に戻す際も DB の移行は不要。[Docker のログ取得](https://docs.docker.com/reference/cli/docker/container/logs/)
