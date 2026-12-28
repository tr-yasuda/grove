import type { ChildProcess } from "node:child_process";
import type { Socket } from "node:net";

const MAX_PENDING_PREVIEW_SOCKETS = 64;
const PREVIEW_SOCKET_RECEIPT_TIMEOUT_MS = 10_000;
export const previewConnectionReceived = "preview-connection-received";

export function previewSocketHandoff(
  receiver: ChildProcess,
  onReceiptTimeout?: () => void,
) {
  const waiting: Socket[] = [];
  let inFlight: Socket | undefined;
  let receiptDeadline: ReturnType<typeof setTimeout> | undefined;
  let closed = false;

  function releaseInFlight() {
    clearTimeout(receiptDeadline);
    receiptDeadline = undefined;
    inFlight?.destroy();
    inFlight = undefined;
  }

  function sendNext() {
    if (closed || inFlight || waiting.length === 0) return;
    if (!receiver.connected) {
      close();
      return;
    }
    let socket = waiting.shift();
    while (socket?.destroyed) socket = waiting.shift();
    if (!socket) return;
    const sent = socket;
    inFlight = sent;
    if (onReceiptTimeout)
      receiptDeadline = setTimeout(() => {
        close();
        onReceiptTimeout();
      }, PREVIEW_SOCKET_RECEIPT_TIMEOUT_MS).unref();
    function release(failed: boolean) {
      if (failed && inFlight === sent) {
        releaseInFlight();
        sendNext();
      } else sent.destroy();
    }
    try {
      // 受信側が消えた場合にも、親のソケットを自分で閉じられるようにする。
      receiver.send("preview-connection", sent, { keepOpen: true }, (error) =>
        release(Boolean(error)),
      );
    } catch {
      release(true);
    }
  }

  function received(message: unknown) {
    if (
      !inFlight ||
      !message ||
      typeof message !== "object" ||
      !("kind" in message) ||
      message.kind !== previewConnectionReceived
    )
      return;
    releaseInFlight();
    sendNext();
  }

  function close() {
    closed = true;
    receiver.off("message", received);
    releaseInFlight();
    for (const socket of waiting) socket.destroy();
    waiting.length = 0;
  }

  receiver.on("message", received);
  return {
    send(socket: Socket) {
      socket.once("error", () => socket.destroy());
      if (
        closed ||
        !receiver.connected ||
        waiting.length + Number(!!inFlight) >= MAX_PENDING_PREVIEW_SOCKETS
      ) {
        socket.destroy();
        return;
      }
      // guard が次のソケットを IPC 内で待たせると、worker に渡す前に HTTP の先頭を読み取る。
      // worker が受け取るまで、後続は最初の pauseOnConnect のまま保持する。
      waiting.push(socket);
      sendNext();
    },
    close,
  };
}
