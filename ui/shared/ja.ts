export function savedLocale() {
  try {
    return localStorage.getItem("grove.locale") === "en" ? "en" : "ja";
  } catch {
    return "ja";
  }
}
export const english = savedLocale() === "en";
export const tr = (ja: string, en: string) => (english ? en : ja);

// Stable identifiers also appear in saved shortcuts and provider messages.
// Translate only UI labels. Never rewrite the user's text, paths or command output.
const labels = new Map(
  Object.entries({
    "Run tasks": "ビルド・テスト",
    "Spring cron preview": "Spring cron の実行予定",
    "Create Flyway SQL": "Flyway SQL を作成",
    "Docker Compose services": "Docker Compose サービス",
    "Search everywhere": "すべてを検索",
    "Find in worktree": "作業ツリー内を検索",
    "Open Next.js file routes": "Next.js のファイルルートを開く",
    "TODO & FIXME": "TODO・FIXME",
    Commands: "コマンドパレット",
    Plugins: "プラグイン",
    Plugin: "プラグインの結果",
    Dependencies: "依存関係",
    "New session": "新規セッション",
    "Refresh changes": "変更を再読み込み",
    "Toggle terminal": "ターミナルの表示切り替え",
    Files: "ファイル",
    "Recent files": "最近開いたファイル",
    "Open JFR recording": "JFR 記録を開く",
    "Recent locations": "最近の位置",
    Review: "レビュー",
    "Compare Git commits": "Git のコミットを比較",
    "Scratch notes": "スクラッチ",
    "Focus prompt": "依頼欄へ移動・送信",
    "Key bindings": "キーボードショートカット",
    Rename: "名前を変更",
    File: "ファイル",
    Worktree: "作業ツリー",
    Branch: "ブランチ",
    History: "会話履歴",
    Session: "セッション",
    Command: "コマンド",
    Activity: "履歴",
    Tools: "ツール",
    Before: "実行前",
    After: "実行後",
    Snapshot: "記録時点",
    ready: "準備完了",
    running: "実行中",
    waiting: "入力待ち",
    failed: "失敗",
    completed: "完了",
    interrupted: "中断",
    user: "あなた",
    delta: "Codex",
    assistant: "Codex",
    command: "コマンド",
    output: "出力",
    file: "ファイル変更",
    tool: "ツール",
    warning: "警告",
    error: "エラー",
    approval: "承認依頼",
    decision: "承認の選択",
    input: "入力依頼",
    accept: "許可",
    decline: "拒否",
    cancel: "キャンセル",
  }),
);
const englishLabels = new Map(
  Object.entries({
    "Focus prompt": "Focus prompt or send",
    Commands: "Command palette",
    Dependencies: "Dependencies",
    "Key bindings": "Keyboard shortcuts",
    "Run tasks": "Build & test",
    History: "History",
    Activity: "Activity",
    Snapshot: "Snapshot",
    ready: "Ready",
    running: "Running",
    waiting: "Waiting",
    failed: "Failed",
    completed: "Completed",
    interrupted: "Interrupted",
    user: "You",
    delta: "Codex",
    assistant: "Codex",
    command: "Command",
    output: "Output",
    file: "File change",
    tool: "Tool",
    warning: "Warning",
    error: "Error",
    approval: "Approval required",
    decision: "Approval choice",
    input: "Input requested",
    accept: "Allow",
    decline: "Decline",
    cancel: "Cancel",
  }),
);
export function ja(key: string) {
  return (english ? englishLabels : labels).get(key) ?? key;
}
