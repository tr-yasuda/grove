import { afterEach, expect, it, vi } from "vitest";
import mammoth from "mammoth";
import { HiddenTextError } from "./wordArchive.ts";
const archive = vi.hoisted(() => vi.fn());
vi.mock("./wordArchive.ts", () => ({
  wordArchive: archive,
  HiddenTextError: class extends Error {},
}));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
});
async function convert() {
  const scope: {
    onmessage?: (event: MessageEvent<File>) => Promise<void>;
    postMessage: ReturnType<typeof vi.fn>;
  } = { postMessage: vi.fn() };
  vi.stubGlobal("self", scope);
  await import("./wordImport.worker.ts");
  const file = new File(["data"], "メモ.docx");
  await scope.onmessage?.(new MessageEvent("message", { data: file }));
  return scope.postMessage;
}
it("正規化した本文だけを外部ファイルと埋め込み設定なしで変換する", async () => {
  const arrayBuffer = new ArrayBuffer(10);
  archive.mockResolvedValue(arrayBuffer);
  const read = vi.spyOn(mammoth, "convertToHtml").mockResolvedValue({
    value: "<p>共有</p>",
    messages: [{ type: "warning", message: "書式" }],
  });
  const post = await convert();
  expect(read).toHaveBeenCalledWith(
    { arrayBuffer },
    expect.objectContaining({
      includeEmbeddedStyleMap: false,
      externalFileAccess: false,
    }),
  );
  expect(post).toHaveBeenCalledExactlyOnceWith({
    markdown: "共有\n",
    warnings: true,
  });
});
it.each([
  ["<p></p>", "empty"],
  ["<p>不完全</p>", "invalid"],
])("空や処理に失敗した文書を配布しない (%s)", async (value, code) => {
  archive.mockResolvedValue(new ArrayBuffer(0));
  vi.spyOn(mammoth, "convertToHtml").mockResolvedValue({
    value,
    messages:
      code === "empty"
        ? []
        : [{ type: "error", message: "本文", error: Error() }],
  });
  expect(await convert()).toHaveBeenCalledExactlyOnceWith({ code });
});
it("展開できない大きさを本文を含めずに伝える", async () => {
  archive.mockRejectedValue(new RangeError("本文"));
  expect(await convert()).toHaveBeenCalledExactlyOnceWith({ code: "complex" });
});
it("隠し文字がある文書は本文を返さず設定の確認を求める", async () => {
  archive.mockRejectedValue(new HiddenTextError());
  expect(await convert()).toHaveBeenCalledExactlyOnceWith({ code: "hidden" });
});
