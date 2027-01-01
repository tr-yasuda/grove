const englishDialogs = {
  比較する左のフォルダーを選択: "Choose the left folder to compare",
  比較する右のフォルダーを選択: "Choose the right folder to compare",
  "Word 文書を保存できませんでした。": "Could not save the Word document.",
  "PDF を保存できませんでした。": "Could not save the PDF.",
  "元の Markdown は変更していません。保存先と空き容量を確認してから、もう一度書き出してください。":
    "Your Markdown is unchanged. Check the destination and free space, then export again.",
  "未保存の変更があります。最後の入力は下書きに残らない場合があります。":
    "You have unsaved changes. Your draft may be missing your latest edits.",
  作業に戻る: "Keep working",
  保存せずに離れる: "Leave without saving",
  "Git リポジトリを選択": "Choose a Git repository",
  "TextMate バンドルを選択": "Choose a TextMate bundle",
  "Spring プロジェクトの親フォルダーを選択":
    "Choose a parent folder for the Spring project",
  "Spring プロジェクトの作成結果を確認してから終了してください。":
    "Wait for the Spring project result before quitting.",
  "Spring プロジェクトを作成中です。画面を再読み込みして、作成結果を確認してください。":
    "Spring project creation is in progress. Reload the window to check the result.",
  "この Pod の状態を取得しますか？": "Read the status of this Pod?",
  "このコンテナのログを取得しますか？": "Read logs from this container?",
  セッション: "Session",
  作業ツリー: "Worktree",
  "API サーバー": "API server",
  名前空間: "Namespace",
  コンテナ: "Container",
  "既定のログ（直前の終了ログが返る場合があります）":
    "Default logs (may return logs from the previous terminated container)",
  直前の終了ログ: "Previous terminated container",
  "Bearer トークンを送信します。": "Send the bearer token to this server.",
  "資格情報を送信せずに接続します。": "Connect without sending credentials.",
  "入力した CA 証明書を使います。": "Use the CA certificate you entered.",
  "既定の CA 証明書を使います。": "Use the default CA certificates.",
  キャンセル: "Cancel",
  取得を許可: "Allow read",
  "JFR 記録を選択": "Choose a JFR recording",
  選択: "Open",
  "未保存の実行結果があります。終了すると保存を再試行できません。作業に戻り、実行結果を保存してください。":
    "Some results are still in memory. Go back and save them before quitting. Once you quit, you won’t be able to retry.",
  "先に Vite プレビューを停止してください。": "Stop the Vite preview first.",
  "実行中のタスクを中断して終了しますか？": "Stop running tasks and quit?",
  "実行結果を保存せずに終了しますか？": "Quit without saving results?",
  中断して終了: "Stop and quit",
  保存せずに終了: "Quit without saving",
  "表示プロセスが終了しました。画面を再読み込みして、タスクの実行状態を確認してください。":
    "The window crashed. Reload the window to check the status of your tasks.",
  "表示プロセスが終了しました。": "The window crashed.",
  画面を再読み込み: "Reload window",
  閉じる: "Close",
  "終了処理中に実行結果を保存できませんでした。":
    "Couldn’t save results while quitting.",
  "保存先を確認してください。再試行してもエージェントへの依頼は繰り返しません。":
    "Check your storage and try again. This won’t resend the request to the agent.",
  保存を再試行: "Retry save",
  "スクリプトのプロセスグループが終了したか確認できませんでした。":
    "Grove could not confirm that the script process group stopped.",
  "Java のプロセスグループが終了したか確認できませんでした。":
    "Could not verify that the Java process group exited.",
  "Vite のプロセスグループが終了したか確認できませんでした。":
    "Could not verify that the Vite process group exited.",
  "Quarkus の開発プロセスが終了したか確認できませんでした。":
    "Could not confirm that the Quarkus dev process stopped.",
  "Tomcat のプロセスと一時ファイルが片付いたか確認できませんでした。":
    "Could not verify that Tomcat stopped and its temporary files were removed.",
  終了を再確認: "Check exit again",
  確認せずに終了: "Quit without verification",
} as const;
export function nativeDialogText(locale: "ja" | "en") {
  return (label: keyof typeof englishDialogs) =>
    locale === "en" ? englishDialogs[label] : label;
}
