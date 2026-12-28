# Kustomize の生成差分を確認する

Kubernetes に適用する前に、レビューの比較元と現在の作業ツリーから同じ Overlay を生成し、追加・削除・変更されたリソースを確認できます。ファイルに直接書かれていない `replicas` や `images` などの変更も、生成後のフィールドから調べられます。

1. Linux に Bubblewrap と公式の `kubectl` バイナリを導入し、Grove を起動する環境の `PATH` に入れます。Bubblewrap が作業用のユーザー名前空間を作成できる環境が必要です。`kubectl` v1.35.0 の Kustomize v5.7.1 で確認しています。[kubectl の Linux への導入](https://kubernetes.io/docs/tasks/tools/install-kubectl-linux/)
2. セッションのレビューを開き、**比較元** と **作業ツリー** を選びます。**Kustomize** を開きます。
3. **プロジェクトの範囲** に、Overlay とそこから参照する base、パッチ、入力ファイルを含むフォルダーを作業ツリーからの相対パスで指定します。**Overlay** はそのフォルダーからの相対パスで指定します。たとえば `deploy/overlays/production` が `deploy/base` を参照する場合、範囲は `deploy`、Overlay は `overlays/production` です。同じフォルダーは `.` で指定できます。
4. **比較する** を押します。リソースは API バージョン、種別、名前空間、名前で照合します。変更したフィールドは `/spec/replicas` などの JSON Pointer で表示します。値は表示せず、Secret の `/data` と `/stringData` は配下のキー名も伏せます。Overlay が片方の版にだけ存在する場合は、生成されたリソースを追加または削除として表示します。保存してからもう一度 **比較する** を押すと、最新の作業ツリーで生成します。

Grove は選んだ Git オブジェクトをローカルで読み、作業ツリーは追跡中のファイルと無視されていない未追跡ファイルから取得します。作業ツリーの未保存の編集、シンボリックリンク、ハードリンク、サブモジュール内のファイルは対象外です。指定した Overlay のフォルダー、親フォルダーがリンクの場合や、設定ファイルと同じ名前のディレクトリやリンクがある場合は、比較を中断します。各版に指定できる範囲は 240 ファイル・合計 8 MiB までです。生成は各版 8 秒・出力 4 MiB までです。比較に 8 秒を超える場合や、差分が 300 リソース、1 リソースあたり 100 フィールド、差分の出力 512 KiB のいずれかを超えた場合は、より小さな Overlay で試してください。

Grove は入力を別々の隔離環境に渡し、各環境で `kubectl kustomize` を実行します。作業ツリーへの書き込み、ホスト上の Kubernetes 設定の読み取り、ネットワーク接続を許可しません。リモートの base、Helm chart、外部プラグインが必要な構成は生成できません。失敗が表示されたときは、表示された版の参照先が指定範囲にあり、ローカルのファイルだけで構成されていることを確認します。[kubectl kustomize のリファレンス](https://kubernetes.io/docs/reference/kubectl/generated/kubectl_kustomize/)

## 開発時に確認する

Linux で Bubblewrap と公式の `kubectl` バイナリを `PATH` に入れてから、次を実行します。試験は一時リポジトリで行います。ブラウザーの実行ファイルは [README の検証手順](../README.md#開発とテスト)に従って指定できます。

```sh
GROVE_TEST_KUSTOMIZE=1 pnpm test test/kustomize-review.test.ts
pnpm run build
GROVE_TEST_KUSTOMIZE=1 node --test test/kustomize-review.e2e.ts
```
