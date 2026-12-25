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
      <EditorCanvas canvas={canvas} split />
    </>
  );
}

it("画像のデコードを再試行するたびに読み直し、読み込み中は古い画像を表示しない", async () => {
  const nextImage = deferred<string>();
  let reads = 0;
  localStorage.setItem("current", JSON.stringify("alpha"));
  window.grove = {
    on: () => () => {},
    invoke: async (method) => {
      switch (method) {
        case "list":
          return [{ id: "alpha", base: "head", state: "completed" }];
        case "detail":
          return { events: [], asks: [], notes: [], points: [] };
        case "inspect":
          return { rev: "tip", files: ["icon.png"], branches: [], trees: [] };
        case "changes":
          return [];
        case "image":
          return ++reads === 1
            ? "data:image/png;base64,broken"
            : nextImage.promise;
        default:
          throw new Error(method);
      }
    },
  };
  render(<Harness />);
  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toContain(
      "変更はありません",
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
  expect(reads).toBe(2);
});
