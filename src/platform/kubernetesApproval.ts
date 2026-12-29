import { dialog, type BrowserWindow } from "electron";
import type { KubernetesApproval } from "../modules/kubernetes/contracts.ts";
import type { nativeDialogText } from "./nativeDialogText.ts";

function display(value: string) {
  return value.replace(/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/gu, "�");
}

export async function approveKubernetesRead(
  window: BrowserWindow,
  text: ReturnType<typeof nativeDialogText>,
  approval: KubernetesApproval,
  signal: AbortSignal,
) {
  if (window.isDestroyed() || signal.aborted) return false;
  const { log } = approval;
  const detail = [
    `${text("セッション")}  ${display(approval.sessionName)}`,
    `${text("作業ツリー")}  ${display(approval.worktree)}`,
    `${text("API サーバー")}  ${approval.server}`,
    `${text("名前空間")}  ${approval.namespace}`,
    `Pod  ${approval.pod}`,
    ...(log
      ? [
          `Pod UID  ${log.uid}`,
          `${text("コンテナ")}  ${log.container}`,
          text(
            log.kind === "previous"
              ? "直前の終了ログ"
              : "既定のログ（直前の終了ログが返る場合があります）",
          ),
        ]
      : []),
    text(
      approval.auth === "bearer"
        ? "Bearer トークンを送信します。"
        : "資格情報を送信せずに接続します。",
    ),
    text(
      approval.trust === "custom"
        ? "入力した CA 証明書を使います。"
        : "既定の CA 証明書を使います。",
    ),
  ].join("\n");
  const result = await dialog.showMessageBox(window, {
    type: "question",
    title: "Kubernetes Pod",
    message: text(
      log
        ? "このコンテナのログを取得しますか？"
        : "この Pod の状態を取得しますか？",
    ),
    detail,
    buttons: [text("キャンセル"), text("取得を許可")],
    defaultId: 0,
    cancelId: 0,
    signal,
  });
  return result.response === 1 && !signal.aborted;
}
