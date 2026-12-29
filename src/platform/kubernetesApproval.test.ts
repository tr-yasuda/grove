import type { BrowserWindow } from "electron";
import { expect, test, vi } from "vitest";
import type { KubernetesApproval } from "../modules/kubernetes/contracts.ts";
import { approveKubernetesRead } from "./kubernetesApproval.ts";
import { nativeDialogText } from "./nativeDialogText.ts";

const dialog = vi.hoisted(() => ({ showMessageBox: vi.fn() }));
vi.mock("electron", () => ({ dialog }));
const text = nativeDialogText("en");
const approval = {
  sessionName: "orders\nPod  other",
  worktree: "/tmp/session-orders",
  server: "https://kubernetes.invalid/team",
  namespace: "payments",
  pod: "receipts-7",
  auth: "bearer",
  trust: "custom",
} satisfies KubernetesApproval;

test("ネイティブ承認に接続先と対象、ログの種類を示し、取り消しを既定にする", async () => {
  dialog.showMessageBox.mockReset().mockResolvedValue({ response: 1 });
  const win = { isDestroyed: () => false } as BrowserWindow;
  const signal = new AbortController().signal;
  await expect(
    approveKubernetesRead(
      win,
      text,
      {
        ...approval,
        log: { uid: "fixture-pod-id", container: "api", kind: "previous" },
      },
      signal,
    ),
  ).resolves.toBe(true);
  const [, options] = dialog.showMessageBox.mock.calls[0] ?? [];
  expect(options).toMatchObject({
    title: "Kubernetes Pod",
    message: "Read logs from this container?",
    buttons: ["Cancel", "Allow read"],
    defaultId: 0,
    cancelId: 0,
    signal,
  });
  expect(options.detail).toEqual(
    [
      "Session  orders�Pod  other",
      "Worktree  /tmp/session-orders",
      "API server  https://kubernetes.invalid/team",
      "Namespace  payments",
      "Pod  receipts-7",
      "Pod UID  fixture-pod-id",
      "Container  api",
      "Previous terminated container",
      "Send the bearer token to this server.",
      "Use the CA certificate you entered.",
    ].join("\n"),
  );
});

test("閉じたウィンドウや失効した要求では承認を出さず、取消後に返った許可も無効にする", async () => {
  dialog.showMessageBox.mockReset();
  const win = { isDestroyed: () => false } as BrowserWindow;
  const closed = { isDestroyed: () => true } as BrowserWindow;
  await expect(
    approveKubernetesRead(closed, text, approval, new AbortController().signal),
  ).resolves.toBe(false);
  const canceled = new AbortController();
  canceled.abort();
  await expect(
    approveKubernetesRead(win, text, approval, canceled.signal),
  ).resolves.toBe(false);
  expect(dialog.showMessageBox).not.toHaveBeenCalled();

  const controller = new AbortController();
  dialog.showMessageBox
    .mockImplementationOnce(async () => {
      controller.abort();
      return { response: 1 };
    })
    .mockResolvedValueOnce({ response: 0 });
  await expect(
    approveKubernetesRead(
      win,
      text,
      { ...approval, auth: "anonymous", trust: "default" },
      controller.signal,
    ),
  ).resolves.toBe(false);
  expect(dialog.showMessageBox.mock.calls[0]?.[1]).toMatchObject({
    message: "Read the status of this Pod?",
    detail: expect.stringContaining(
      "Connect without sending credentials.\nUse the default CA certificates.",
    ),
  });
  await expect(
    approveKubernetesRead(win, text, approval, new AbortController().signal),
  ).resolves.toBe(false);
});

test("既定のログでは Kubernetes が直前の終了ログを返し得ることを確認画面に示す", async () => {
  dialog.showMessageBox.mockReset().mockResolvedValue({ response: 0 });
  const win = { isDestroyed: () => false } as BrowserWindow;
  const log = {
    uid: "fixture-pod-id",
    container: "api",
    kind: "default",
  } as const;
  await approveKubernetesRead(
    win,
    nativeDialogText("ja"),
    { ...approval, log },
    new AbortController().signal,
  );
  await approveKubernetesRead(
    win,
    text,
    { ...approval, log },
    new AbortController().signal,
  );
  expect(dialog.showMessageBox.mock.calls[0]?.[1]).toMatchObject({
    detail: expect.stringContaining(
      "既定のログ（直前の終了ログが返る場合があります）",
    ),
  });
  expect(dialog.showMessageBox.mock.calls[1]?.[1]).toMatchObject({
    detail: expect.stringContaining(
      "Default logs (may return logs from the previous terminated container)",
    ),
  });
});
