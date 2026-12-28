import { ChildProcess } from "node:child_process";
import { Socket } from "node:net";
import { expect, it, vi } from "vitest";
import { previewSocketHandoff } from "./socketHandoff.ts";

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
