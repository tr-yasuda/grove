import type { NodeRunFailure } from "../../../src/modules/nodeRun/contract.ts";
import { tr } from "../../shared/ja.ts";

export function nodeRunMessage(kind: NodeRunFailure) {
  switch (kind) {
    case "unavailable":
      return tr(
        "Node.js を起動できません。Grove の起動環境の PATH を確認してください。",
        "Node.js is unavailable. Check the PATH Grove was started with.",
      );
    case "changed":
      return tr(
        "確認した作業ツリー、ファイル、実行ファイルの状態が変わりました。ファイルを開き直して再確認してください。",
        "The confirmed worktree, file or executable changed. Reopen the file and confirm a new run.",
      );
    case "busy":
      return tr(
        "このセッションでは別の処理が実行中です。停止または完了してから再試行してください。",
        "Another operation is active in this session. Wait for it to finish or stop it, then retry.",
      );
    case "inspector":
      return tr(
        "Inspector と通信できなかったため実行を終了しました。",
        "The run ended because Grove could not communicate with the Inspector.",
      );
    case "exceptionSettings":
      return tr(
        "Inspector で例外停止を設定できなかったため、スクリプトを開始せずに終了しました。",
        "Grove could not configure exception pauses in the Inspector. The script did not start.",
      );
    case "lineSeparators":
      return tr(
        "このファイルの Unicode 行区切り（U+2028 または U+2029）はデバッガーとエディターで行番号が異なります。通常実行を選ぶか、ファイルの行区切りを確認してください。",
        "This file contains a Unicode line separator (U+2028 or U+2029) that the debugger and editor count differently. Run it normally or check its line separators.",
      );
    case "sourceChanged":
      return tr(
        "確認した JavaScript と読み込まれた内容が一致しなかったため停止しました。ファイルを開き直して再確認してください。",
        "The JavaScript loaded by Node.js did not match the confirmed file. Reopen it and confirm a new run.",
      );
    case "failed":
      return tr("Node.js の実行に失敗しました。", "The Node.js run failed.");
  }
}
