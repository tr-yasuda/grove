import { expect, test, vi } from "vitest";
import type {
  GeneratedXPathRequest,
  GeneratedXPathResult,
} from "./generatedXPath.ts";
import type { XPathQuery, XPathResult } from "./xpathQuery.ts";

test("生成した式を同じ本文の評価欄で使え、次の原稿へ前の結果を返さない", async () => {
  const worker = {
    onmessage: undefined as
      | ((
          event: MessageEvent<GeneratedXPathRequest | XPathQuery>,
        ) => Promise<void>)
      | undefined,
    postMessage: vi.fn<(value: GeneratedXPathResult | XPathResult) => void>(),
  };
  vi.stubGlobal("self", worker);
  try {
    await import("./xpath.worker.ts");
    const text = '\uFEFF<r><i id="a">青</i><i id="b">赤</i></r>';
    async function request(data: GeneratedXPathRequest | XPathQuery) {
      await worker.onmessage?.(new MessageEvent("message", { data }));
      return worker.postMessage.mock.lastCall?.[0];
    }
    const result = await request({ text, cursor: text.lastIndexOf("</i>") });
    if (!result || !("expression" in result))
      throw Error("終了タグの式が生成されませんでした");
    const evaluated = await request({
      text,
      expression: result.expression,
      namespaces: "",
    });
    expect(evaluated).toMatchObject({
      matches: [{ type: "node", value: "赤" }],
      limited: false,
    });
    expect(await request({ text: "<r>", cursor: 1 })).toEqual({ error: "xml" });
    expect(await request({ text: "<r/>", cursor: 1 })).toHaveProperty(
      "expression",
    );
    expect(worker.postMessage).toHaveBeenCalledTimes(4);
  } finally {
    vi.unstubAllGlobals();
  }
});
