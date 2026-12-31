import { afterAll, beforeAll, expect, test, vi } from "vitest";
import type { SnippetReply, SnippetRequest } from "./markdownSnippet.worker.ts";

const scope = {
  onmessage: undefined as
    | ((event: MessageEvent<SnippetRequest>) => Promise<void>)
    | undefined,
  postMessage: vi.fn<(reply: SnippetReply) => void>(),
};

beforeAll(async () => {
  vi.stubGlobal("self", scope);
  await import("./markdownSnippet.worker.ts");
});

afterAll(() => {
  vi.unstubAllGlobals();
});

async function receive(data: SnippetRequest) {
  scope.postMessage.mockClear();
  await scope.onmessage?.(new MessageEvent("message", { data }));
  expect(scope.postMessage).toHaveBeenCalledOnce();
  return scope.postMessage.mock.calls[0]?.[0];
}

test("選んだコードブロックの原稿上の範囲と、ブロック内の補完・診断の位置を返す", async () => {
  const source =
    "\uFEFF# 🌱\r\n\r\n```js\r\nconst sampleOther = 1;\r\nconst = ;\r\n```\r\n\r\n" +
    '~~~javascript example\r\nconst sampleValue = "🌿";\r\nconst broken = ;\r\nsamWrong\r\n~~~\r\n後';

  expect(await receive({ source, offset: 129 })).toEqual({
    language: "js",
    start: 81,
    end: 134,
    suggestions: [
      { label: "sampleValue", from: 45, to: 53, text: "sampleValue" },
    ],
    diagnostics: [{ message: "Expression expected.", from: 42, to: 43 }],
  });
});

test("フェンスの字下げを除いたコードの先頭にある shebang は構文エラーにしない", async () => {
  const source = "  ~~~js\n  #!/usr/bin/env node\n  const value = 1;\n  ~~~";

  expect(
    await receive({ source, offset: source.indexOf("value") }),
  ).toMatchObject({
    language: "js",
    start: 8,
    end: 48,
    diagnostics: [],
  });
});

test("字下げ、混在する改行、BOM、絵文字のある原稿で診断と補完範囲を原稿の位置に戻す", async () => {
  const opening = "\uFEFF# 🌱\r\n\r\n  ~~~js\r\n";
  const body = '  const sampleValue = "🌿";\r\tconst broken = ;\r\n  samWrong';
  const source = opening + body + "\r\n  ~~~";
  const invalid = body.indexOf(";", body.indexOf("broken"));
  const word = body.indexOf("samWrong");

  expect(
    await receive({ source, offset: opening.length + word + 3 }),
  ).toMatchObject({
    language: "js",
    start: opening.length,
    end: opening.length + body.length,
    suggestions: [
      {
        label: "sampleValue",
        from: word,
        to: body.length,
        text: "sampleValue",
      },
    ],
    diagnostics: [
      { message: "Expression expected.", from: invalid, to: invalid + 1 },
    ],
  });

  expect(
    await receive({ source, offset: opening.length + word - 1 }),
  ).toMatchObject({
    suggestions: [],
    diagnostics: [
      { message: "Expression expected.", from: invalid, to: invalid + 1 },
    ],
  });
});

test("先頭の水平線の次にコード例がある場合は後続の水平線までを設定データとみなさない", async () => {
  const source = "---\n\n~~~ts\nconst value = 1;\n~~~\n\n---\n";

  expect(
    await receive({ source, offset: source.indexOf("value") }),
  ).toMatchObject({
    language: "ts",
    start: 11,
    end: 27,
    diagnostics: [],
  });
});

test.each([
  ["本文前の文章", 0],
  ["開きフェンスの言語名", 4],
  ["閉じフェンス", 16],
  ["本文後の文章", 20],
  ["原稿の範囲外", 30],
] as const)("%s の位置には対象外を返す", async (_location, offset) => {
  const source = "前\n```ts\nconst x\n```\n後";

  expect(await receive({ source, offset })).toEqual({ issue: "outside" });
});

test("大きすぎる表の解析に失敗しても、次に受け取ったコード例の診断を返す", async () => {
  const table = [
    "a|".repeat(101),
    "-|".repeat(101),
    ...Array<string>(100).fill("b|"),
  ].join("\n");
  const example = "```ts\nconst x = ;\n```";
  const source = `${table}\n\n${example}`;

  expect(await receive({ source, offset: source.indexOf("const") })).toEqual({
    issue: "failed",
  });
  expect(await receive({ source: example, offset: 17 })).toMatchObject({
    language: "ts",
    start: 6,
    end: 17,
    diagnostics: [{ message: "Expression expected.", from: 10, to: 11 }],
  });
});
