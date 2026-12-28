// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { Plan } from "./Plan.tsx";

const session = {
  id: "api",
  name: "API",
  repo: "/repo",
  cwd: "/api",
  state: "ready" as const,
  base: "abc",
  archived: 0,
};
const ready = {
  id: "api",
  direct: [],
  waiting: [],
  outdated: [],
  revision: "v",
  busy: false,
};

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

it("依存管理の下書きを即時保存し、同じセッションで再表示する", async () => {
  const flushDraftStorage = vi.fn(async () => {});
  vi.stubGlobal("grove", {
    flushDraftStorage,
    invoke: vi.fn(async () => ({ active: 0, rows: [ready] })),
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

it("依存先の状態と変更を表示し、読み込みに失敗したら依存関係を取り直せる", async () => {
  const archive = { ...session, id: "old", name: "旧API", archived: 1 };
  const worker = { ...session, id: "worker", name: "Worker", cwd: "/worker" };
  const obsolete = { ...archive, id: "unused", name: "未使用" };
  const blocked = {
    ...ready,
    direct: ["old"],
    waiting: ["old"],
    outdated: ["worker", "missing"],
  };
  const invoke = vi
    .fn<Window["grove"]["invoke"]>()
    .mockRejectedValueOnce(Error("一覧を取得できませんでした"))
    .mockResolvedValueOnce({ active: 1, rows: [blocked] })
    .mockResolvedValueOnce({ active: 1, rows: [ready] })
    .mockResolvedValueOnce({
      active: 1,
      rows: [{ ...ready, busy: true, direct: ["worker"] }],
    });
  const navigate = vi.fn();
  vi.stubGlobal("grove", { invoke });
  render(
    <Plan
      sessions={[session, archive, worker, obsolete]}
      id="api"
      navigate={navigate}
    />,
  );
  const user = userEvent.setup();
  expect(await screen.findByText(/一覧を取得できませんでした/)).toBeDefined();
  await user.click(screen.getByRole("button", { name: "状態を更新" }));
  expect(screen.getByText(/依存待ち.*旧API/)).toBeDefined();
  expect(
    screen.getByText(/後から更新された依存先.*Worker.*missing/),
  ).toBeDefined();
  expect(screen.queryByRole("checkbox", { name: /未使用/ })).toBeNull();
  await user.click(screen.getAllByRole("button", { name: "開く" })[1]);
  expect(navigate).toHaveBeenCalledExactlyOnceWith("worker");
  const old = screen.getByRole<HTMLInputElement>("checkbox", {
    name: /旧API.*アーカイブ/,
  });
  expect(old.checked).toBe(true);
  const field = screen.getByRole("textbox", { name: "依頼内容" });
  const start = screen.getByRole<HTMLButtonElement>("button", {
    name: "依存先を再確認して開始",
  });
  await user.type(field, "API の型を直す");
  expect(start.disabled).toBe(true);
  expect(
    screen
      .getAllByRole<HTMLButtonElement>("button", { name: "開く" })
      .every((button) => button.disabled),
  ).toBe(true);
  await user.click(old);
  expect(invoke).toHaveBeenLastCalledWith("plan", {
    kind: "unlink",
    task: "api",
    prerequisite: "old",
  });
  expect(start.disabled).toBe(false);
  const available = screen.getByRole<HTMLInputElement>("checkbox", {
    name: /Worker/,
  });
  await user.click(available);
  expect(invoke).toHaveBeenLastCalledWith("plan", {
    kind: "link",
    task: "api",
    prerequisite: "worker",
  });
  expect(available.checked).toBe(true);
  expect(available.disabled).toBe(true);
  expect(start.disabled).toBe(true);
});

it("有効な並列数と確認時の版で開始し、開始の失敗では下書きを残す", async () => {
  const savedDraft = "grove.plan.draft.api";
  const prompt = "  API の型を直す";
  localStorage.setItem(savedDraft, JSON.stringify(prompt));
  localStorage.setItem("grove.plan.limit", "1");
  const done = deferred<unknown>();
  const invoke = vi
    .fn<Window["grove"]["invoke"]>()
    .mockResolvedValueOnce({ active: 1, rows: [ready] })
    .mockRejectedValueOnce(Error("確認した後に依存先が変わりました"))
    .mockReturnValueOnce(done.promise);
  vi.stubGlobal("grove", { invoke });
  render(<Plan sessions={[session]} id="api" navigate={vi.fn()} />);
  const user = userEvent.setup();
  const field = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "依頼内容",
  });
  const limit = screen.getByRole<HTMLInputElement>("spinbutton", {
    name: /並列数上限/,
  });
  const start = screen.getByRole<HTMLButtonElement>("button", {
    name: "依存先を再確認して開始",
  });
  expect(limit.value).toBe("1");
  expect(start.disabled).toBe(true);
  for (const invalid of ["0", "1.5", "257"]) {
    fireEvent.change(limit, { target: { value: invalid } });
    expect(start.disabled).toBe(true);
    expect(localStorage.getItem("grove.plan.limit")).toBe("1");
  }
  fireEvent.change(limit, { target: { value: "2" } });
  expect(localStorage.getItem("grove.plan.limit")).toBe("2");
  await user.click(start);
  expect(invoke).toHaveBeenLastCalledWith("plan", {
    kind: "start",
    task: "api",
    revision: "v",
    limit: 2,
    prompt,
  });
  expect(
    await screen.findByText(/確認した後に依存先が変わりました/),
  ).toBeDefined();
  expect(field.value).toBe(prompt);
  expect(localStorage.getItem(savedDraft)).toBe(JSON.stringify(prompt));
  await user.click(start);
  expect(field.disabled).toBe(true);
  expect(start.disabled).toBe(true);
  await act(() => done.resolve({ active: 2, rows: [ready] }));
  expect(field.value).toBe("");
  expect(localStorage.getItem(savedDraft)).toBe(JSON.stringify(""));
  expect(screen.queryByText(/確認した後に依存先が変わりました/)).toBeNull();
});

it("開始待ちに別の画面で保存した下書きを、開始成功で消さない", async () => {
  const savedDraft = "grove.plan.draft.api";
  const done = deferred<unknown>();
  const invoke = vi
    .fn<Window["grove"]["invoke"]>()
    .mockResolvedValueOnce({ active: 0, rows: [ready] })
    .mockReturnValueOnce(done.promise)
    .mockResolvedValueOnce({ active: 0, rows: [ready] });
  vi.stubGlobal("grove", { invoke });
  const plan = <Plan sessions={[session]} id="api" navigate={vi.fn()} />;
  const view = render(plan);
  fireEvent.change(await screen.findByRole("textbox", { name: "依頼内容" }), {
    target: { value: "先に開始する依頼" },
  });
  await userEvent
    .setup()
    .click(screen.getByRole("button", { name: "依存先を再確認して開始" }));
  localStorage.setItem(savedDraft, JSON.stringify("別の画面で保存した下書き"));
  await act(() => done.resolve({ active: 1, rows: [ready] }));
  view.unmount();
  render(plan);
  expect(
    (
      await screen.findByRole<HTMLTextAreaElement>("textbox", {
        name: "依頼内容",
      })
    ).value,
  ).toBe("別の画面で保存した下書き");
});
