import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { ImageInsertion } from "./markdownInsertImage.ts";
import type { ImageReply } from "./markdownInsertImage.worker.ts";

const scope = {
  onmessage: undefined as
    | ((event: MessageEvent<ImageInsertion>) => void)
    | undefined,
  postMessage: vi.fn<(reply: ImageReply) => void>(),
};
beforeAll(async () => {
  vi.stubGlobal("self", scope);
  await import("./markdownInsertImage.worker.ts");
});
afterAll(() => vi.unstubAllGlobals());
const input = {
  documentPath: "docs/manual.md",
  imagePath: "img/photo #1.png",
  source: "🎛️\r\n\r\n配置",
  start: 7,
  end: 9,
  alt: "図",
  title: "1",
};
function send(change: Partial<ImageInsertion>) {
  scope.postMessage.mockClear();
  scope.onmessage?.(
    new MessageEvent("message", { data: { ...input, ...change } }),
  );
  expect(scope.postMessage).toHaveBeenCalledOnce();
  return scope.postMessage.mock.calls[0][0];
}
it("改行と絵文字を含む原稿上の選択位置だけを返す", () => {
  expect(send({})).toEqual({
    edit: { from: 7, to: 9, text: '![図](../img/photo%20%231.png "1")' },
  });
});
it.each([
  [{ start: -1 }, "selection"],
  [{ title: "\n" }, "title"],
  [{ alt: "\t" }, "alt"],
  [{ imagePath: "../a.png" }, "path"],
  [{ source: "\n".repeat(524289), start: 0, end: 0 }, "limit"],
  [{ source: "~~~\n例\n~~~", start: 4, end: 5 }, "structure"],
] as const)(
  "入力を反映できないときは原因を呼び出し元に返す [%#]",
  (change, issue) => {
    expect(send(change)).toEqual({ issue });
  },
);
