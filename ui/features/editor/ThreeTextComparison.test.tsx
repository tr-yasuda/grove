// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ThreeTextComparison } from "./ThreeTextComparison.tsx";

const workers = vi.hoisted(
  () =>
    [] as {
      terminate: ReturnType<typeof vi.fn>;
      postMessage: ReturnType<typeof vi.fn>;
      onerror?: (event: Event) => void;
      onmessageerror?: () => void;
      onmessage?: (event: { data: unknown }) => void;
    }[],
);
vi.mock("./threeTextDiff.worker.ts?worker", () => ({
  default: class {
    terminate = vi.fn();
    postMessage = vi.fn();
    constructor() {
      workers.push(this);
    }
  },
}));

const props = {
  labels: ["旧版", "候補1", "候補2"],
  texts: ["a", "b", "c"],
} as const;
afterEach(() => {
  cleanup();
  workers.length = 0;
  vi.useRealTimers();
});

it("基準を変えると先の計算を止め、遅い結果で新しい失敗を隠さない", () => {
  render(<ThreeTextComparison {...props} />);
  expect(workers[0].postMessage).toHaveBeenCalledWith(["a", "b", "c"]);
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "2" } });
  expect(workers[0].terminate).toHaveBeenCalledOnce();
  expect(workers[1].postMessage).toHaveBeenCalledWith(["c", "a", "b"]);
  act(() => workers[1].onmessage?.({ data: "limit" }));
  act(() =>
    workers[0].onmessage?.({ data: { changes: [], lines: [[], [], []] } }),
  );
  expect(screen.getByRole("alert").textContent).toContain("行数");
  expect(workers[1].terminate).toHaveBeenCalledOnce();
});
it("無応答の比較を打ち切り、基準を選び直して比較できる", () => {
  vi.useFakeTimers();
  render(<ThreeTextComparison {...props} />);
  act(() => vi.advanceTimersByTime(10_000));
  expect(workers[0].terminate).toHaveBeenCalledOnce();
  expect(screen.getByRole("alert").textContent).toContain("再試行");
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "1" } });
  expect(workers[1].postMessage).toHaveBeenCalledWith(["b", "a", "c"]);
  act(() =>
    workers[1].onmessage?.({ data: { changes: [], lines: [[], [], []] } }),
  );
  expect(screen.getByText("3件の本文は同じです。")).toBeTruthy();
});

it.each(["error", "messageerror"])(
  "Worker の %s で計算を止め、同じ本文を一致扱いしない",
  (kind) => {
    render(<ThreeTextComparison {...props} />);
    act(() => {
      if (kind === "error") workers[0].onerror?.(new Event("error"));
      else workers[0].onmessageerror?.();
    });
    expect(screen.getByRole("alert").textContent).toContain("再試行");
    expect(workers[0].terminate).toHaveBeenCalledOnce();
  },
);
