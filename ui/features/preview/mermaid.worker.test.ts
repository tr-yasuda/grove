import { afterAll, beforeAll, expect, it, vi } from "vitest";

const renderer = {
  postMessage: vi.fn(),
  onmessage: undefined as
    | ((event: { data: string }) => Promise<void>)
    | undefined,
};

beforeAll(async () => {
  vi.stubGlobal("self", renderer);
  await import("./mermaid.worker.ts");
});

afterAll(() => vi.unstubAllGlobals());

async function render(source: string) {
  renderer.postMessage.mockClear();
  await renderer.onmessage!({ data: source });
  expect(renderer.postMessage).toHaveBeenCalledOnce();
  return renderer.postMessage.mock.calls[0][0];
}

it("フローチャートとシーケンス図を SVG として描画する", async () => {
  const flowchart = await render("graph LR\n  Intake[受付] --> Review[確認]");
  expect(flowchart).toMatchObject({
    kind: "svg",
    svg: expect.stringContaining("受付"),
  });
  const sequence = await render(
    "sequenceDiagram\n  Alice->>Bob: Confirm receipt",
  );
  expect(sequence).toMatchObject({
    kind: "svg",
    svg: expect.stringContaining("Confirm receipt"),
  });
});

it.each([
  ["本文", `flowchart TD\n A --> B\n%% ${"x".repeat(25_000)}`],
  [
    "サブグラフの深さ",
    `flowchart TD\n${Array.from({ length: 17 }, (_, i) => `subgraph step${i}`).join("\n")}\nA-->B\n${"end\n".repeat(17)}`,
  ],
  ["画像の辺", `flowchart LR\n a[${"wide".repeat(900)}]`],
  [
    "画像の面積",
    `flowchart TD\n wide[${"long".repeat(90)}] --> q0\n${Array.from({ length: 20 }, (_, i) => `q${i} --> q${i + 1}`).join("\n")}`,
  ],
])("%s が上限を超えた図を画面へ返さない", async (_label, source) => {
  expect(await render(source)).toEqual({ kind: "tooLarge" });
});

it("構文エラーからは図を返さない", async () => {
  expect(await render("sequenceDiagram\n  Alice->>")).toEqual({
    kind: "failed",
  });
});
