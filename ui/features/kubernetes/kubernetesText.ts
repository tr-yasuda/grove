import type { KubernetesErrorCode } from "../../../src/modules/kubernetes/contracts.ts";
import { tr } from "../../shared/ja.ts";

export const sourceLabel = {
  default: tr("既定のログ", "Default logs"),
  previous: tr("直前の終了ログ", "Previous terminated container"),
};

export const defaultLogHint = tr(
  "既定では、コンテナの状態によって直前の終了ログが返る場合があります。",
  "Kubernetes may return the previous terminated container’s logs, depending on its state.",
);

export const containerKindLabels = {
  app: tr("アプリ", "App"),
  init: tr("初期化", "Init"),
  ephemeral: tr("一時", "Ephemeral"),
};

export const containerStateLabels = {
  running: tr("実行中", "Running"),
  waiting: tr("待機中", "Waiting"),
  terminated: tr("終了", "Terminated"),
  unknown: tr("不明", "Unknown"),
};

const cannotRead = tr(
  "読み取れませんでした。対象と接続情報を確認して、もう一度取得してください。",
  "Could not read from Kubernetes. Check the target and connection, then try again.",
);
export const kubernetesMessages: Record<KubernetesErrorCode, string> = {
  target: tr(
    "API サーバーに HTTPS URL を入力してください。",
    "Enter an HTTPS URL for the API server.",
  ),
  certificate: tr(
    "CA 証明書を PEM 形式で入力してください。",
    "Enter the CA certificate in PEM format.",
  ),
  inactive: tr(
    "作業中のセッションを開き直してください。",
    "Reopen the active session.",
  ),
  denied: tr("取得を許可しませんでした。", "The request was declined."),
  cancelled: tr("取得を中断しました。", "The request was cancelled."),
  timeout: tr(
    "時間内に取得できませんでした。接続先を確認して、もう一度取得してください。",
    "The request timed out. Check the server and try again.",
  ),
  connection: tr(
    "TLS 接続を確立できませんでした。API サーバーと CA 証明書を確認してください。",
    "Could not establish a TLS connection. Check the API server and CA certificate.",
  ),
  redirect: tr(
    "API サーバーからリダイレクトされました。接続先を確認してください。",
    "The API server redirected the request. Check the server URL.",
  ),
  authentication: tr(
    "認証に失敗しました。トークンの対象と有効期限を確認してください。",
    "Authentication failed. Check the token's audience and expiry.",
  ),
  permission: tr(
    "アクセスが拒否されました。対象の名前空間で pods と pods/log を取得できるか確認してください。",
    "Access was denied. Check get permissions for pods and pods/log in this namespace.",
  ),
  missing: tr(
    "対象が見つかりません。名前空間と Pod 名を確認してください。",
    "The target was not found. Check the namespace and Pod name.",
  ),
  unavailable: tr(
    "クラスタが取得を拒否しました。コンテナの起動状態と、選んだログが残っているか確認してください。",
    "The cluster rejected the request. Check the container state and whether the selected logs are available.",
  ),
  changed: tr(
    "Pod またはコンテナが変わりました。状態を取得し直してください。",
    "The Pod or container changed. Get status again.",
  ),
  container: tr(
    "コンテナが見つかりません。状態を取得し直してください。",
    "The container was not found. Get status again.",
  ),
  response: tr(
    "Pod 情報が不正か、取得上限を超えました。",
    "The Pod response was invalid or too large.",
  ),
  logResponse: tr(
    "API サーバーからテキスト形式のログが返りませんでした。接続先と認証を確認してください。",
    "The API server did not return plain-text logs. Check the connection and authentication.",
  ),
  http: cannotRead,
  busy: tr(
    "先に開始した取得が終わってから再試行してください。",
    "Wait for the earlier request to finish, then try again.",
  ),
};
