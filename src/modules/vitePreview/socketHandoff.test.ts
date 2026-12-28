import { ChildProcess } from "node:child_process";
import { Socket } from "node:net";
import { expect, it, vi } from "vitest";
import { previewSocketHandoff } from "./socketHandoff.ts";

it("worker が受領するまで後続のソケットを待たせる", () => {
  const send = vi.fn<
    (
      _message: string,
      _socket: Socket,
      _options: object,
      callback: (error?: Error | null) => void,
    ) => boolean
  >(() => true);
  const receiver = Object.assign(new ChildProcess(), { connected: true, send });
  const handoff = previewSocketHandoff(receiver);
  const first = new Socket();
  const second = new Socket();
  const third = new Socket();
  try {
    handoff.send(first);
    handoff.send(second);
    handoff.send(third);
    expect(send).toHaveBeenCalledOnce();
    send.mock.calls[0][3](null);
    expect(first.destroyed).toBe(true);
    expect(second.destroyed).toBe(false);
    receiver.emit("message", { kind: "ready" });
    expect(send).toHaveBeenCalledOnce();

    receiver.emit("message", { kind: "preview-connection-received" });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.lastCall?.[1]).toBe(second);
    expect(third.destroyed).toBe(false);
  } finally {
    handoff.close();
  }
  expect(second.destroyed).toBe(true);
  expect(third.destroyed).toBe(true);
  expect(send).toHaveBeenCalledTimes(2);
});

it("引き渡す前に子が切断した場合、受付済みと後続のソケットを閉じる", () => {
  const receiver = Object.assign(new ChildProcess(), {
    connected: true,
    send: vi.fn(() => true),
  });
  const handoff = previewSocketHandoff(receiver);
  const waiting = new Socket();
  handoff.send(waiting);
  expect(waiting.destroyed).toBe(false);

  Object.assign(receiver, { connected: false });
  const afterDisconnect = new Socket();
  handoff.send(afterDisconnect);
  expect(afterDisconnect.destroyed).toBe(true);
  expect(receiver.send).toHaveBeenCalledOnce();
  handoff.close();
  expect(waiting.destroyed).toBe(true);

  const afterClose = new Socket();
  handoff.send(afterClose);
  expect(afterClose.destroyed).toBe(true);
  expect(receiver.send).toHaveBeenCalledOnce();
});

it("IPC の送信成功後も受領期限を越えたら接続を閉じ、遅い通知で後続に進まない", () => {
  vi.useFakeTimers();
  const send = vi.fn<
    (
      _message: string,
      _socket: Socket,
      _options: object,
      callback: (error?: Error | null) => void,
    ) => boolean
  >(() => true);
  const receiver = Object.assign(new ChildProcess(), { connected: true, send });
  const timedOut = vi.fn();
  const handoff = previewSocketHandoff(receiver, timedOut);
  const first = new Socket();
  const next = new Socket();
  try {
    handoff.send(first);
    send.mock.calls[0][3](null);
    handoff.send(next);
    vi.advanceTimersByTime(9_999);
    expect(timedOut).not.toHaveBeenCalled();
    expect(next.destroyed).toBe(false);
    vi.advanceTimersByTime(1);
    expect(timedOut).toHaveBeenCalledOnce();
    expect(first.destroyed).toBe(true);
    expect(next.destroyed).toBe(true);
    receiver.emit("message", { kind: "preview-connection-received" });
    expect(send).toHaveBeenCalledOnce();
  } finally {
    handoff.close();
    vi.useRealTimers();
  }
});

it("IPC の引き渡しが例外で失敗しても受付側にソケットを残さない", () => {
  const receiver = Object.assign(new ChildProcess(), {
    connected: true,
    send: vi.fn(() => {
      throw Error("fixture disconnected during send");
    }),
  });
  const socket = new Socket();
  previewSocketHandoff(receiver).send(socket);
  expect(socket.destroyed).toBe(true);
});

it.each(["受領", "停止"])(
  "%s 後に古い期限でタイムアウトしない",
  (completedBy) => {
    vi.useFakeTimers();
    const receiver = Object.assign(new ChildProcess(), {
      connected: true,
      send: vi.fn(() => true),
    });
    const timedOut = vi.fn();
    const handoff = previewSocketHandoff(receiver, timedOut);
    try {
      handoff.send(new Socket());
      if (completedBy === "受領")
        receiver.emit("message", { kind: "preview-connection-received" });
      else handoff.close();
      vi.advanceTimersByTime(10_000);
      expect(timedOut).not.toHaveBeenCalled();
    } finally {
      handoff.close();
      vi.useRealTimers();
    }
  },
);
