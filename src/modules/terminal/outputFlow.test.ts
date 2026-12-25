import { expect, it, vi } from "vitest";
import { OutputFlow } from "./outputFlow.ts";
const burst = "x".repeat(128 * 1024);

it("端末の未処理出力が上限に達すると一時停止し、古い受領確認や重複した受領確認を拒否する", () => {
  const source = { pause: vi.fn(), resume: vi.fn() };
  const flow = new OutputFlow(source, "first");
  expect(flow.receive(burst.slice(1))).toBeUndefined();
  const token = flow.receive("x");
  if (!token) throw Error("Expected parser acknowledgement token");
  expect(source.pause).toHaveBeenCalledOnce();
  flow.acknowledge("foreign");
  flow.reconnect("first");
  expect(source.resume).not.toHaveBeenCalled();
  flow.acknowledge(token);
  flow.acknowledge(token);
  expect(source.resume).toHaveBeenCalledOnce();
  const next = flow.receive(burst);
  expect(next).not.toEqual(token);
  flow.acknowledge(token);
  expect(source.resume).toHaveBeenCalledOnce();
  flow.reconnect("reloaded");
  expect(source.resume).toHaveBeenCalledTimes(2);
});
