// @vitest-environment jsdom
import { MarkdownPreview } from "./MarkdownPreview.tsx";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import Preview from "./Preview.tsx";

const workers = vi.hoisted(() => {
  const instances: MermaidWorker[] = [];
  const send = vi.fn<(source: string) => void>();
  class MermaidWorker {
    onmessage?: (event: { data: unknown }) => void;
    onerror?: () => void;
    onmessageerror?: () => void;
    postMessage = vi.fn((source: string) => send(source));
    terminate = vi.fn();
    constructor() {
      instances.push(this);
    }
  }
  return { instances, MermaidWorker, send };
});
vi.mock("./mermaid.worker.ts?worker", () => ({
  default: workers.MermaidWorker,
}));

afterEach(() => {
  cleanup();
  workers.instances.length = 0;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const fence = (source: string) => `\`\`\`mermaid\n${source}\n\`\`\``;
const show = () => screen.getByRole("button", { name: "Mermaid の図を表示" });

it("描画に失敗してもソースを選択でき、同じ図をもう一度描画できる", () => {
  const source = "flowchart LR\n  A --> [";
  const view = render(<Preview sql={false} text={fence(source)} />);
  fireEvent.click(show());
  const [first] = workers.instances;
  act(() => first.onmessage?.({ data: { kind: "failed" } }));
  expect(screen.getByRole("status").textContent).toContain(
    "描画できませんでした",
  );
  expect(view.container.querySelector("details")?.open).toBe(true);
  expect(view.container.querySelector("pre code")?.textContent).toBe(source);
  fireEvent.click(screen.getByRole("button", { name: "Mermaid の図を再試行" }));
  expect(screen.getByRole("status").textContent).toBe("図を描画中…");
  expect(workers.instances[1].postMessage).toHaveBeenCalledExactlyOnceWith(
    source,
  );
});

it("応答しない描画を5秒で止め、遅れた図が表示されない", () => {
  vi.useFakeTimers();
  const createImage = vi
    .spyOn(URL, "createObjectURL")
    .mockReturnValue("blob:stale");
  render(<Preview sql={false} text={fence("graph LR\n  A --> B")} />);
  fireEvent.click(show());
  const [worker] = workers.instances;
  act(() => vi.advanceTimersByTime(4_999));
  expect(worker.terminate).not.toHaveBeenCalled();
  act(() => vi.advanceTimersByTime(1));
  expect(screen.getByRole("status").textContent).toContain("5秒");
  expect(worker.terminate).toHaveBeenCalledOnce();
  act(() =>
    worker.onmessage?.({ data: { kind: "svg", svg: "<svg/>", width: 180 } }),
  );
  act(() => worker.onerror?.());
  expect(screen.getByRole("status").textContent).toContain("5秒");
  expect(createImage).not.toHaveBeenCalled();
  expect(screen.queryByRole("img")).toBeNull();
});

it("別の本文へ切り替えると、描画を終了してもとのソースを表示に戻さない", () => {
  vi.useFakeTimers();
  const createImage = vi
    .spyOn(URL, "createObjectURL")
    .mockReturnValue("blob:stale");
  const view = render(
    <Preview sql={false} text={fence("graph LR\n  Old --> File")} />,
  );
  fireEvent.click(show());
  const [oldWorker] = workers.instances;
  view.rerender(
    <Preview
      sql={false}
      text={fence("sequenceDiagram\n  A->>B: New source")}
    />,
  );
  expect(oldWorker.terminate).toHaveBeenCalledOnce();
  expect(screen.queryByText(/Old --> File/)).toBeNull();
  expect(screen.getByText(/New source/)).toBeTruthy();
  act(() =>
    oldWorker.onmessage?.({ data: { kind: "svg", svg: "<svg/>", width: 180 } }),
  );
  expect(createImage).not.toHaveBeenCalled();
  expect(screen.queryByRole("img")).toBeNull();
});

it.each(["onerror", "onmessageerror"] as const)(
  "ワーカーで %s が起きたら描画を終了して再試行できる",
  (event) => {
    render(<Preview sql={false} text={fence("graph LR\n  A --> B")} />);
    fireEvent.click(show());
    const [worker] = workers.instances;
    act(() => worker[event]?.());
    expect(screen.getByRole("status").textContent).toContain(
      "描画できませんでした",
    );
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(
      screen.getByRole("button", { name: "Mermaid の図を再試行" }),
    ).toBeTruthy();
  },
);

it("画像を開けなかった場合も元のソースを表示し、再試行前に画像を解放する", () => {
  const createImage = vi
    .spyOn(URL, "createObjectURL")
    .mockReturnValue("blob:diagram");
  const revokeImage = vi
    .spyOn(URL, "revokeObjectURL")
    .mockImplementation(() => {});
  const source = "graph LR\n  A --> B";
  const view = render(<Preview sql={false} text={fence(source)} />);
  fireEvent.click(show());
  const [worker] = workers.instances;
  act(() =>
    worker.onmessage?.({ data: { kind: "svg", svg: "<svg/>", width: 180 } }),
  );
  expect(createImage).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ type: "image/svg+xml" }),
  );
  expect(worker.terminate).toHaveBeenCalledOnce();
  fireEvent.error(screen.getByRole("img", { name: "Mermaid の図" }));
  expect(screen.getByRole("status").textContent).toContain(
    "描画できませんでした",
  );
  expect(view.container.querySelector("details")?.open).toBe(true);
  expect(view.container.querySelector("pre code")?.textContent).toBe(source);
  fireEvent.click(screen.getByRole("button", { name: "Mermaid の図を再試行" }));
  expect(revokeImage).toHaveBeenCalledExactlyOnceWith("blob:diagram");
});

it("描画に失敗した図だけを閉じ、本文とソースを表示し続ける", () => {
  const source = "sequenceDiagram\n  Alice->>";
  render(<Preview sql={false} text={`# Preview\n\n${fence(source)}`} />);
  fireEvent.click(show());
  act(() => workers.instances[0].onmessage?.({ data: { kind: "failed" } }));
  fireEvent.click(screen.getByRole("button", { name: "Mermaid の図を閉じる" }));
  expect(show().getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.getByRole("heading", { name: "Preview" })).toBeTruthy();
  expect(screen.getByText("Alice->>", { exact: false })).toBeTruthy();
});

it("追加情報付きの Mermaid コードフェンスだけに描画ボタンを追加する", () => {
  const input = [
    '```MERMAID title="Review flow"',
    "graph LR\n  A --> B",
    "```",
    "",
    "```typescript",
    "const example = 'mermaid';",
    "```",
    "",
    '<div data-mermaid-fence="from-source">HTML</div>',
  ].join("\n");
  const view = render(<Preview sql={false} text={input} />);
  expect(
    screen.getAllByRole("button", { name: "Mermaid の図を表示" }),
  ).toHaveLength(1);
  expect(view.container.querySelector("pre code")?.textContent).toBe(
    "graph LR\n  A --> B",
  );
  expect(screen.getByText("const example = 'mermaid';")).toBeTruthy();
  expect(screen.getByText("HTML")).toBeTruthy();
  expect(workers.instances).toHaveLength(0);
});

it("図の大きさを超えた応答を区別し、ソースを表示する", () => {
  const source = "flowchart TD\n  A --> B";
  const view = render(<Preview sql={false} text={fence(source)} />);
  fireEvent.click(show());
  act(() => workers.instances[0].onmessage?.({ data: { kind: "tooLarge" } }));
  expect(screen.getByRole("status").textContent).toContain("図が大きすぎます");
  expect(view.container.querySelector("details")?.open).toBe(true);
  expect(view.container.querySelector("pre code")?.textContent).toBe(source);
  expect(screen.queryByRole("img")).toBeNull();
});

it.each([
  null,
  { kind: "svg", svg: 4, width: 100 },
  { kind: "svg", svg: "<svg/>" },
])("不完全な描画応答 %j から画像を表示しない", (data) => {
  const createImage = vi.spyOn(URL, "createObjectURL");
  render(<Preview sql={false} text={fence("flowchart TD\n A --> B")} />);
  fireEvent.click(show());
  act(() => workers.instances[0].onmessage?.({ data }));
  expect(screen.getByRole("status").textContent).toContain(
    "描画できませんでした",
  );
  expect(createImage).not.toHaveBeenCalled();
});

it("ワーカーへ渡せないときはワーカーを閉じて再試行を出す", () => {
  workers.send.mockImplementationOnce(() => {
    throw new Error("Worker unavailable");
  });
  render(<Preview sql={false} text={fence("flowchart TD\n A --> B")} />);
  fireEvent.click(show());
  expect(workers.instances[0].terminate).toHaveBeenCalledOnce();
  expect(
    screen.getByRole("button", { name: "Mermaid の図を再試行" }),
  ).toBeTruthy();
  expect(screen.queryByRole("img")).toBeNull();
});

it("画像の URL を作れないときはソースを失わずに再試行できる", () => {
  vi.spyOn(URL, "createObjectURL").mockImplementationOnce(() => {
    throw new Error("URL unavailable");
  });
  render(<Preview sql={false} text={fence("flowchart TD\n A --> B")} />);
  fireEvent.click(show());
  act(() =>
    workers.instances[0].onmessage?.({
      data: { kind: "svg", svg: "<svg/>", width: 100 },
    }),
  );
  expect(screen.getByRole("status").textContent).toContain(
    "描画できませんでした",
  );
  expect(
    screen.getByRole("button", { name: "Mermaid の図を再試行" }),
  ).toBeTruthy();
  expect(screen.getByText("A --> B", { exact: false })).toBeTruthy();
});
it("手動更新を待つ間は古い本文の図を停止し、同じ本文に戻っても自動で描画しない", () => {
  const text = fence("graph LR\n A --> B");
  const view = render(<MarkdownPreview text={text} stale={false} />);
  fireEvent.click(show());
  const [old] = workers.instances;
  view.rerender(<MarkdownPreview text={text} stale />);
  expect(old.terminate).toHaveBeenCalledOnce();
  act(() =>
    old.onmessage?.({ data: { kind: "svg", svg: "<svg/>", width: 180 } }),
  );
  expect(screen.queryByRole("img")).toBeNull();
  view.rerender(<MarkdownPreview text={text} stale={false} />);
  expect(workers.instances).toHaveLength(1);
  expect(show()).toBeTruthy();
});
