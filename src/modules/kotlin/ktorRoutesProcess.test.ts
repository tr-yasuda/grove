import { beforeEach, expect, test, vi } from "vitest";
import { inspectKtorRoutes } from "./ktorRoutesProcess.ts";
import { runKotlinPsi } from "./psiProcess.ts";

vi.mock("./psiProcess.ts", () => ({ runKotlinPsi: vi.fn() }));

beforeEach(() => {
  vi.mocked(runKotlinPsi).mockReset();
});

test("Ktor に UTF-8 のバイト数と本文を渡し、返った位置はエディターの文字位置で検査する", async () => {
  const text = " ".repeat(256) + '/*🌱*/ get("/茶") {}';
  const signal = new AbortController().signal;
  const offset = text.indexOf("get");
  vi.mocked(runKotlinPsi).mockResolvedValueOnce({
    kind: "exited",
    code: 0,
    output: `routes\n${offset}\tGET\t/茶\n`,
  });
  expect(await inspectKtorRoutes(text, signal, "/tmp/work")).toEqual({
    kind: "routes",
    routes: [{ method: "GET", path: "/茶", offset }],
  });
  const body = Buffer.from(text);
  expect(runKotlinPsi).toHaveBeenCalledWith(
    expect.objectContaining({ className: "GroveKtorRoutes" }),
    Buffer.concat([Buffer.from([0, 0, 1, body.length - 256]), body]),
    signal,
    "/tmp/work",
  );
  vi.mocked(runKotlinPsi).mockResolvedValueOnce({
    kind: "exited",
    code: 0,
    output: `routes\n${text.length}\tGET\t/茶\n`,
  });
  expect(await inspectKtorRoutes(text, signal)).toEqual({
    kind: "invalidOutput",
  });
});

test("Ktor の解析は 1 MiB ちょうどなら起動し、1 バイト超過なら起動しない", async () => {
  const text = "あ" + " ".repeat(1024 * 1024 - 3);
  const signal = new AbortController().signal;
  vi.mocked(runKotlinPsi).mockResolvedValue({ kind: "cancelled" });
  expect(await inspectKtorRoutes(text, signal)).toEqual({ kind: "cancelled" });
  expect(vi.mocked(runKotlinPsi).mock.calls[0]?.[1].subarray(0, 4)).toEqual(
    Buffer.from([0, 16, 0, 0]),
  );
  expect(await inspectKtorRoutes(text + " ", signal)).toEqual({
    kind: "inputLimit",
  });
  expect(runKotlinPsi).toHaveBeenCalledTimes(1);
});

test("解析プロセスの異常終了時には出力済みの経路を返さない", async () => {
  vi.mocked(runKotlinPsi).mockResolvedValueOnce({
    kind: "exited",
    code: 1,
    output: "routes\n0\tGET\t/\n",
  });
  expect(
    await inspectKtorRoutes("get {}", new AbortController().signal),
  ).toEqual({ kind: "failed" });
});
