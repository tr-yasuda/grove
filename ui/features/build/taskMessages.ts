import { tr } from "../../shared/ja.ts";

export function taskDefinitionChangedMessage() {
  return tr(
    "タスクの定義が変更されています。ビルド・テストから選び直してください。",
    "This task changed or is no longer available. Choose a task in Build & test.",
  );
}

export function taskModuleTreeChangedMessage() {
  return tr(
    "確認後に作業ツリーが変わりました。ビルド・テストからタスクを選び直してください。",
    "The worktree changed after confirmation. Choose the task again in Build & test.",
  );
}

export function gradleTaskExecutionMessage() {
  return tr(
    "Gradle はローカルユーザーの権限でビルドを設定し、buildSrc などのビルドロジックを実行します。指定タスクに依存タスクや後続処理があれば、それらも実行します。信頼できるビルドだけ実行してください。",
    "Gradle configures the build and runs build logic such as buildSrc with your local user permissions. It may run dependencies and finalizer tasks. Only run trusted builds.",
  );
}

export function mavenPomPath(modulePath?: string) {
  return modulePath ? `${modulePath}/pom.xml` : "pom.xml";
}

export function mavenDependencyScopeMessage() {
  return tr(
    "選択した POM だけを対象に、依存関係をオフラインで調べます。同じ Maven ビルド内の別モジュールもローカルリポジトリにある版を使います。Grove はツリーの出力先に一時ファイルを指定します。",
    "Maven checks dependencies offline for the selected POM only. Sibling modules are resolved from the local repository. Grove directs the tree output to a temporary file.",
  );
}

export function mavenDependencyExecutionMessage() {
  return tr(
    "Maven Wrapper、拡張機能、POM の設定に従う処理はローカルユーザーの権限で動き、ファイルを書き込んだり通信したりすることがあります。信頼できるプロジェクトで実行してください。",
    "The Maven Wrapper, extensions, and code configured in the POM run with your local user permissions and may write files or access the network. Only run trusted projects.",
  );
}

export function gradleLaunchUnavailableMessage() {
  return tr(
    "Gradle の起動内容を確認できませんでした。作業先のビルド定義と、Gradle Wrapper または Grove の PATH 上の Gradle を確認してください。",
    "Could not prepare Gradle. Check the build files in the working directory and the Gradle Wrapper or Gradle on Grove's PATH.",
  );
}

export function taskSnapshotScopeMessage() {
  return tr(
    "作業ツリーの版は Git のスナップショットで照合します。Git の無視対象の追加設定や外部の依存関係はスナップショットに含まれません。",
    "Grove checks the worktree against its Git snapshot. The snapshot excludes ignored configuration files and external dependencies.",
  );
}

export function gradleTaskStopScopeMessage() {
  return tr(
    "中断は起動時のプロセスグループに送ります。Linux では追跡できた別グループも対象です。追跡前に切り離されたプロセスや、macOS で別セッションに移ったプロセスは残る場合があります。",
    "Stop signals the launch process group. On Linux, it also signals child groups Grove has tracked. Processes detached before tracking or in a separate macOS session may stay alive.",
  );
}
