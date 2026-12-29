import type {
  NodeRunFailure,
  ScriptRunner,
} from "../../../src/modules/nodeRun/contract.ts";
import { tr } from "../../shared/ja.ts";

export const scriptLaunchTitles: Record<
  ScriptRunner,
  readonly [string, string]
> = {
  node: ["Node.js を実行またはデバッグ", "Run or debug Node.js"],
  shell: ["シェルスクリプトを実行", "Run shell script"],
  groovy: ["Groovy スクリプトを実行", "Run Groovy script"],
};

export function nodeRunMessage(kind: NodeRunFailure, runner: ScriptRunner) {
  switch (kind) {
    case "unavailable":
      if (runner === "groovy")
        return tr(
          "Groovy を起動できません。Grove の起動環境の PATH に groovy と対応する JDK があることを確認してください。",
          "Groovy is unavailable. Check that groovy and a compatible JDK are on the PATH Grove was started with.",
        );
      if (runner === "shell")
        return tr(
          "シェルを起動できません。先頭行で指定した実行ファイル、または Grove の起動環境の PATH を確認してください。",
          "The shell is unavailable. Check the executable in the first line or the PATH Grove was started with.",
        );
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
    case "groovyBom":
    case "shellBom":
      return tr(
        "先頭の UTF-8 BOM を取り除き、保存してから実行してください。",
        "Remove the UTF-8 byte order mark (BOM), save the file, then try again.",
      );
    case "shellShebang":
      return tr(
        "先頭行で指定したシェルを実行できません。引数を伴わない sh または bash の指定を確認してください。",
        "Grove could not use the interpreter in the first line. Specify sh or bash without options.",
      );
    case "failed":
      if (runner === "groovy")
        return tr(
          "Groovy スクリプトの実行に失敗しました。",
          "The Groovy script run failed.",
        );
      return runner === "shell"
        ? tr(
            "シェルスクリプトの実行に失敗しました。",
            "The shell script run failed.",
          )
        : tr("Node.js の実行に失敗しました。", "The Node.js run failed.");
  }
}
