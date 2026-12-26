// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Plan } from "./Plan.tsx";

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

it("依存管理の下書きを即時保存し、同じセッションで再表示する", async () => {
  const flushDraftStorage = vi.fn(async () => {});
  const session = {
    id: "api",
    name: "API",
    repo: "/repo",
    cwd: "/api",
    state: "ready" as const,
    base: "abc",
    archived: 0,
  };
  const data = {
    active: 0,
    rows: [
      {
        id: "api",
        direct: [],
        waiting: [],
        outdated: [],
        revision: "v",
        busy: false,
      },
    ],
  };
  vi.stubGlobal("grove", {
    flushDraftStorage,
    invoke: vi.fn(async () => data),
  });
  const open = () =>
    render(<Plan sessions={[session]} id="api" navigate={vi.fn()} />);
  const view = open();
  const field = await screen.findByRole("textbox", { name: "依頼内容" });
  fireEvent.change(field, { target: { value: "  code" } });
  expect(flushDraftStorage).toHaveBeenCalledTimes(1);
  view.unmount();
  open();
  const restored = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "依頼内容",
  });
  expect(restored.value).toBe("  code");
});
