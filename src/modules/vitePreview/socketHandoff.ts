import type { ChildProcess } from "node:child_process";
import type { Socket } from "node:net";

// IPC は前のソケットの受領通知が来るまで、後続の引き渡しをキューに置く。
const MAX_PENDING_PREVIEW_SOCKETS = 64;

export function previewSocketHandoff(receiver: ChildProcess) {
  const pending = new Set<Socket>();
  let closed = false;
  return {
    send(socket: Socket) {
      socket.once("error", () => socket.destroy());
      if (
        closed ||
        !receiver.connected ||
        pending.size >= MAX_PENDING_PREVIEW_SOCKETS
      ) {
        socket.destroy();
        return;
      }
      pending.add(socket);
      const release = () => {
        pending.delete(socket);
        socket.destroy();
      };
      try {
        // 受信側が消えた場合にも、親のソケットを自分で閉じられるようにする。
        receiver.send(
          "preview-connection",
          socket,
          { keepOpen: true },
          release,
        );
      } catch {
        release();
      }
    },
    close() {
      closed = true;
      for (const socket of pending) socket.destroy();
      pending.clear();
    },
  };
}
