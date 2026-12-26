// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SessionList } from "../sessions/SessionList.tsx";
import { shortcuts } from "../settings/keyboard.ts";
import { useWorkspace } from "./useWorkspace.ts";
import { useWorkspaceKeys } from "./useWorkspaceKeys.ts";

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});
function Sidebar() {
  const workspace = useWorkspace();
  useWorkspaceKeys({
    modal: workspace.modal,
    cycleSession: workspace.cycleSession,
    bindings: shortcuts,
    action: vi.fn(),
    dismiss: vi.fn(),
  });
  return (
    <>
      <SessionList {...workspace} create={vi.fn()} rename={vi.fn()} />
      <button onClick={() => workspace.navigate("running", 42)}>
        検索結果を開く
      </button>
    </>
  );
}

async function openInbox() {
  const sessions = ["failed", "running", "archived", "waiting"].map((id) => ({
    id,
    name: id,
    repo: "repo",
    cwd: "repo/" + id,
    base: "base",
    state: id === "archived" ? "failed" : id,
    archived: Number(id === "archived"),
  }));
  localStorage.setItem("current", JSON.stringify("failed"));
  vi.stubGlobal("grove", {
    on: () => () => {},
    invoke: async (method: string) => {
      switch (method) {
        case "list":
          return sessions;
        case "detail":
          return { events: [], points: [], notes: [], asks: [] };
        case "inspect":
          return { rev: "rev", files: [], branches: [], trees: [] };
        case "changes":
          return [];
        default:
          throw Error(method);
      }
    },
  });
  render(<Sidebar />);
  const toggle = await screen.findByRole("button", { name: "要対応 2" });
  fireEvent.click(toggle);
  return toggle;
}
function cycle(shiftKey = false) {
  fireEvent.keyDown(window, { key: "Tab", ctrlKey: true, shiftKey });
}
function current() {
  return screen.getByRole("button", { current: true });
}
it("Ctrl+Tab と逆方向の切り替えは要対応の表示行だけを循環する", async () => {
  const toggle = await openInbox();
  cycle();
  expect(current().textContent).toContain("waiting");
  cycle();
  expect(current().textContent).toContain("failed");
  cycle(true);
  expect(current().textContent).toContain("waiting");
  expect(toggle.getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole("button", { name: "名前を変更" })).toBeTruthy();
});
it("検索で要対応の一覧外へ移動したら絞り込みを解除して管理操作を表示する", async () => {
  const toggle = await openInbox();
  fireEvent.click(screen.getByRole("button", { name: "検索結果を開く" }));
  expect(toggle.getAttribute("aria-pressed")).toBe("false");
  expect(current().textContent).toContain("running");
  expect(screen.getByRole("button", { name: "名前を変更" })).toBeTruthy();
  fireEvent.click(toggle);
  cycle(true);
  expect(current().textContent).toContain("waiting");
});
