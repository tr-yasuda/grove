// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { markdownWordBody } from "./markdownHtml.ts";
import { prepareWord } from "./prepareWord.ts";
const worker = vi.hoisted(() => ({ post: vi.fn(), stop: vi.fn() }));
vi.mock("./word.worker.ts?worker", () => ({
  default: class {
    terminate = worker.stop;
    postMessage = worker.post;
  },
}));
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});
it("変換が応答しない場合は専用 Worker を終了し、本文を例外に含めない", async () => {
  vi.useFakeTimers();
  const pending = prepareWord("<p>印刷原稿</p>");
  const completion = Promise.race([
    pending,
    new Promise((resolve) => setTimeout(resolve, 30_001)),
  ]);
  await Promise.all([
    expect(completion).rejects.toThrow("Word"),
    vi.advanceTimersByTimeAsync(30_001),
  ]);
  expect(worker.stop).toHaveBeenCalledOnce();
});
it("本文が渡せなかった場合も Worker を残さない", async () => {
  worker.post.mockImplementation(() => {
    throw Error("本文");
  });
  await expect(prepareWord("<p>本文</p>")).rejects.not.toThrow("本文");
  expect(worker.stop).toHaveBeenCalledOnce();
});
it.each([
  ["番号付きリスト", "<ol><li>手順</li></ol>".repeat(513)],
  [
    "表の列",
    "<table><thead><tr>" + "<th>担当</th>".repeat(64) + "</tr></thead></table>",
  ],
  ["表のデータ行", "<table><tr>" + "<td>値</td>".repeat(64) + "</tr></table>"],
  ["多数の段落", "<p>あ</p>".repeat(20001)],
  ["深いリスト", "<ul><li>".repeat(10) + "項目" + "</li></ul>".repeat(10)],
])("%s が変換の上限を超える場合は Word の作成を始めない", async (_, html) => {
  worker.post.mockImplementation(() => {
    throw Error("送信");
  });
  await expect(prepareWord(html)).rejects.toThrow("分割");
  expect(worker.post).not.toHaveBeenCalled();
});
it.each([
  ["番号付きリスト", "<ol><li>手順</li></ol>".repeat(512)],
  [
    "表の列",
    "<table>" +
      ("<tr>" + "<td>値</td>".repeat(63) + "</tr>").repeat(2) +
      "</table>",
  ],
  ["多数の段落", "<p>本文</p>".repeat(20000)],
  [
    "深いリスト",
    ("<ul><li>親".repeat(9) + "値" + "</li></ul>".repeat(9)).repeat(2),
  ],
])("%s が上限ちょうどなら文書を受け取り Worker を終了する", async (_, html) => {
  const file = new Blob(["docx"]);
  worker.post.mockImplementation(function (this: Worker) {
    this.onmessage?.(new MessageEvent("message", { data: file }));
  });
  await expect(prepareWord(html)).resolves.toBe(file);
  expect(worker.post.mock.calls[0][0] === html).toBe(true);
  expect(worker.stop).toHaveBeenCalledOnce();
});
it.each([null, new Blob(), "未変換の本文", { size: 1 }])(
  "変換失敗や空の応答を文書として渡さない (%#)",
  async (data) => {
    worker.post.mockImplementation(function (this: Worker) {
      this.onmessage?.(new MessageEvent("message", { data }));
    });
    await expect(prepareWord("<p>本文</p>")).rejects.toThrow("Word");
    expect(worker.stop).toHaveBeenCalledOnce();
  },
);
it("箇条書きと番号付きリストの合計で番号定義の増加を制限する", async () => {
  worker.post.mockImplementation(() => {
    throw Error("送信");
  });
  await expect(
    prepareWord(
      "<ol><li>手順</li></ol>" + "<ul><li>項目</li></ul>".repeat(512),
    ),
  ).rejects.toThrow("分割");
  expect(worker.post).not.toHaveBeenCalled();
});
it.each([
  "1. ` `\n   - 子\n2. 親2",
  "1. \n   - 子\n2. 親2",
  "1. > - 子\n2. 親2",
  "1. >\n   - 子\n2. 親2",
])(
  "子リストから始まる項目でも親の段落を残し、次の番号をずらさない (%#)",
  async (source) => {
    worker.post.mockImplementation(function (this: Worker) {
      this.onmessage?.(
        new MessageEvent("message", { data: new Blob(["docx"]) }),
      );
    });
    await prepareWord(markdownWordBody(source));
    expect(worker.post.mock.calls[0][0]).toContain("<li><p></p>");
  },
);
