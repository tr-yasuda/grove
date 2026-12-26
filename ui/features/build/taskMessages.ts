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
