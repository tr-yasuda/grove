// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { it, expect, afterEach, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { EditorCanvas } from "./EditorCanvas.tsx";
import { useWorkspace } from "./useWorkspace.ts";

vi.mock("./Code.tsx", () => ({
  Code: () => <output>比較エディターを準備中</output>,
}));

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

function Harness() {
  const { canvas, openView } = useWorkspace();
  return (
    <>
      <button type="button" onClick={() => openView(true, "icon.png")}>
        Open image
      </button>
      <button type="button" onClick={() => openView(true, "first.jfr")}>
        Open first JFR
      </button>
      <button type="button" onClick={() => openView(true, "second.jfr")}>
        Open second JFR
      </button>
      <EditorCanvas canvas={canvas} split />
    </>
  );
}

const checkout = { rev: "tip", files: ["icon.png"], branches: [], trees: [] };

function renderWorkspace(
  inspection: Promise<typeof checkout> | typeof checkout,
  readImage?: () => Promise<string>,
  extension?: Window["grove"]["invoke"],
) {
  localStorage.setItem("current", JSON.stringify("alpha"));
  window.grove = {
    on: () => () => {},
    invoke: async (method, ...args) => {
      switch (method) {
        case "list":
          return [{ id: "alpha", base: "head", state: "completed" }];
        case "detail":
          return { events: [], asks: [], notes: [], points: [] };
        case "inspect":
          return inspection;
        case "changes":
          return [];
        case "javaRunState":
        case "nodeRunState":
          return undefined;
        case "image":
          if (!readImage) throw new Error(method);
          return readImage();
        default:
          if (extension) return extension(method, ...args);
          throw new Error(method);
      }
    },
  };
  render(<Harness />);
}

it("画像のデコードを再試行するたびに読み直し、読み込み中は古い画像を表示しない", async () => {
  const nextImage = deferred<string>();
  const readImage = vi
    .fn(() => nextImage.promise)
    .mockResolvedValueOnce("data:image/png;base64,broken");
  renderWorkspace(checkout, readImage);
  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toContain(
      "選択した2つの版に差分はありません",
    ),
  );
  fireEvent.click(screen.getByText("Open image"));
  const first = await screen.findByRole("img");
  fireEvent.error(first);
  expect(screen.getByRole("alert").textContent).toContain("読み込めません");
  fireEvent.click(screen.getByRole("button", { name: "再試行" }));
  expect(screen.queryByRole("img")).toBeNull();
  expect(screen.getByRole("status").textContent).toContain("読み込み中");
  await act(async () => nextImage.resolve("data:image/png;base64,fresh"));
  expect(screen.getByRole("img").getAttribute("src")).toBe(
    "data:image/png;base64,fresh",
  );
  expect(readImage).toHaveBeenCalledTimes(2);
});

it("起動時に作業ツリーの検査が終わる前から比較エディターを準備する", async () => {
  const inspection = deferred<typeof checkout>();
  renderWorkspace(inspection.promise);
  await screen.findByText("比較エディターを準備中");
  await act(async () => inspection.resolve(checkout));
  expect(screen.getByText("選択した2つの版に差分はありません")).toBeTruthy();
});

it("JFR の分析は明示操作で始まり、別の記録を開くと古い要求を中断する", async () => {
  const pending = deferred<{ kind: "invalid" }>();
  const invoke = vi.fn<Window["grove"]["invoke"]>((method) => {
    if (method === "analyzeJfr") return pending.promise;
    return Promise.resolve(undefined);
  });
  renderWorkspace(checkout, undefined, invoke);
  await screen.findByText("選択した2つの版に差分はありません");
  fireEvent.click(screen.getByRole("button", { name: "Open first JFR" }));
  const analyze = await screen.findByRole("button", { name: "分析する" });
  expect(invoke).not.toHaveBeenCalled();
  fireEvent.click(analyze);
  const [request] = invoke.mock.calls;
  expect(request).toEqual([
    "analyzeJfr",
    "alpha",
    "first.jfr",
    expect.any(String),
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Open second JFR" }));
  expect(invoke).toHaveBeenCalledWith("cancelJfrAnalysis", "alpha", request[3]);
  await act(async () => pending.resolve({ kind: "invalid" }));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("button", { name: "分析する" })).toBeTruthy();
});

it("ファイルを開いているセッションから翻訳差分を読み込む", async () => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.open = true;
    },
    close(this: HTMLDialogElement) {
      this.open = false;
    },
  });
  localStorage.setItem("current", JSON.stringify("alpha"));
  localStorage.setItem("selected", JSON.stringify("messages.properties"));
  localStorage.setItem("editing", "true");
  const compare = vi.fn(() => ({
    root: "messages.properties",
    roots: ["messages.properties"],
    locales: [],
    rootPresent: true,
    localePresent: false,
    rows: [],
  }));
  window.grove = {
    on: () => () => {},
    invoke: async (method, ...args) => {
      switch (method) {
        case "list":
          return [{ id: "alpha", base: "head", state: "completed" }];
        case "detail":
          return { events: [], asks: [], notes: [], points: [] };
        case "inspect":
          return { ...checkout, files: ["messages.properties"] };
        case "changes":
          return [];
        case "read":
          return "hello=Hello\n";
        case "resourceBundle":
          return Reflect.apply(compare, undefined, args);
        default:
          throw new Error(method);
      }
    },
  };
  render(<Harness />);
  fireEvent.click(await screen.findByRole("button", { name: "翻訳差分" }));
  await screen.findByRole("dialog", { name: "翻訳差分" });
  expect(compare).toHaveBeenCalledExactlyOnceWith("alpha", {
    path: "messages.properties",
  });
});
