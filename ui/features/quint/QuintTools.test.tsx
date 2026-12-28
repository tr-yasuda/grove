// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { it, expect, afterEach, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { QuintTools } from "./QuintTools.tsx";
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});
function expand() {
  fireEvent.click(screen.getByRole("button", { name: /Quint の仕様と実装/ }));
}
it("仕様の対応先を同じリポジトリで共有し、存在しないファイルは開かない", () => {
  const open = vi.fn();
  const props = {
    open,
    id: "1",
    repo: "repo",
    files: ["spec.qnt", "main.ts"],
    busy: false,
    done: vi.fn(),
    events: [],
    observed: "",
  };
  const view = render(<QuintTools {...props} />);
  expand();
  fireEvent.change(screen.getByLabelText("対応先のパスを検索"), {
    target: { value: "main" },
  });
  fireEvent.click(screen.getByText("紐付ける main.ts"));
  fireEvent.click(screen.getByText("main.ts"));
  expect(open).toHaveBeenCalledWith("main.ts");
  view.rerender(<QuintTools {...props} id="2" files={["spec.qnt"]} />);
  expect(screen.getByText("main.ts").hasAttribute("disabled")).toBe(true);
  view.rerender(<QuintTools {...props} id="3" repo="other" />);
  expect(screen.queryByText("main.ts")).toBeNull();
});
it("反例を表示し確認前には実行しない", async () => {
  const invoke = vi
    .fn()
    .mockResolvedValueOnce([
      { mode: "run", key: "k", command: "quint run spec.qnt" },
    ]);
  vi.stubGlobal("grove", { invoke });
  const rev = "a".repeat(40);
  const done = vi.fn();
  render(
    <QuintTools
      id="1"
      repo="repo"
      open={vi.fn()}
      busy={false}
      files={["spec.qnt"]}
      done={done}
      observed={rev}
      events={[
        {
          seq: 1,
          sid: "1",
          time: 1,
          text: "",
          kind: "jobResult",
          jobResult: {
            state: "failed",
            command: "quint run spec.qnt",
            revision: rev,
            locations: [],
            quint: { mode: "run", path: "spec.qnt", output: "[State 2]" },
          },
        },
      ]}
    />,
  );
  expand();
  expect(screen.getByText("[State 2]")).toBeTruthy();
  fireEvent.click(screen.getByText("quint run"));
  const confirm = await screen.findByText("Quint を実行");
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenCalledWith("quintChecks", "1", "spec.qnt", "safe");
  fireEvent.click(confirm);
  await waitFor(() => expect(done).toHaveBeenCalledOnce());
  expect(invoke).toHaveBeenCalledWith("run", "1", "", [], "k");
});

it("定義を選び直すと別の仕様の検査を開始せず、新しい定義で表示したコマンドだけを確認できる", async () => {
  const typecheck = deferred<unknown>();
  const invoke = vi
    .fn<Window["grove"]["invoke"]>()
    .mockReturnValueOnce(typecheck.promise)
    .mockRejectedValueOnce(Error("Quint が見つかりません"))
    .mockResolvedValueOnce([
      { mode: "test", key: "new-spec", command: "quint test model.qnt" },
    ])
    .mockRejectedValueOnce(Error("保存内容が変わりました"));
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  const open = vi.fn();
  const done = vi.fn();
  const props = {
    id: "review",
    repo: "orders",
    files: ["checks.qnt", "model.qnt", "main.ts"],
    current: "checks.qnt",
    busy: false,
    open,
    done,
    observed: "",
    events: [],
  };
  const view = render(<QuintTools {...props} />);
  expand();
  await user.click(screen.getByRole("button", { name: "型検査" }));
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    "quintChecks",
    "review",
    "checks.qnt",
    "safe",
  );
  await user.selectOptions(
    screen.getByRole("combobox", { name: "Quint 定義" }),
    "model.qnt",
  );
  await act(() =>
    typecheck.resolve([
      {
        mode: "typecheck",
        key: "old-spec",
        command: "quint typecheck checks.qnt",
      },
    ]),
  );
  expect(screen.queryByRole("button", { name: "Quint を実行" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "定義を開く" }));
  expect(open).toHaveBeenCalledExactlyOnceWith("model.qnt");
  const test = screen.getByRole("button", { name: "quint test" });
  await user.click(test);
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Quint が見つかりません",
  );
  await user.click(test);
  expect(screen.getByText("quint test model.qnt")).toBeDefined();
  expect(screen.queryByRole("alert")).toBeNull();
  const run = screen.getByRole<HTMLButtonElement>("button", {
    name: "Quint を実行",
  });
  view.rerender(<QuintTools {...props} busy />);
  expect(run.disabled).toBe(true);
  await user.click(run);
  expect(invoke).toHaveBeenCalledTimes(3);
  view.rerender(<QuintTools {...props} />);
  await user.click(run);
  expect(invoke).toHaveBeenLastCalledWith("run", "review", "", [], "new-spec");
  expect((await screen.findByRole("alert")).textContent).toContain(
    "保存内容が変わりました",
  );
  expect(screen.queryByRole("button", { name: "Quint を実行" })).toBeNull();
  expect(done).not.toHaveBeenCalled();
});

it("壊れたリンクだけを省き、同じパスの実装とテストを個別に解除できる", async () => {
  localStorage.setItem(
    'grove.quint.["orders","checks.qnt"]',
    JSON.stringify([
      null,
      "checks.ts",
      { path: "" },
      { role: "test", path: 2 },
      { role: "implementation", path: "checks.ts" },
      { role: "wrong", path: "other.ts" },
    ]),
  );
  const user = userEvent.setup();
  const open = vi.fn();
  const props = {
    id: "review",
    repo: "orders",
    busy: false,
    open,
    done: vi.fn(),
    observed: "",
    events: [],
  };
  const view = render(<QuintTools {...props} files={["checks.ts"]} />);
  expect(
    screen.queryByRole("button", { name: /Quint の仕様と実装/ }),
  ).toBeNull();
  view.rerender(<QuintTools {...props} files={["checks.qnt", "checks.ts"]} />);
  expand();
  expect(
    screen
      .getAllByRole("button", { name: /^対応を解除/ })
      .map((entry) => entry.getAttribute("aria-label")),
  ).toEqual(["対応を解除 実装 checks.ts"]);
  await user.selectOptions(
    screen.getByRole("combobox", { name: "対応先の種類" }),
    "test",
  );
  const search = screen.getByRole("textbox", { name: "対応先のパスを検索" });
  await user.type(search, "checks.qnt");
  expect(screen.getByText("該当するファイルはありません。")).toBeDefined();
  await user.clear(search);
  await user.type(search, "checks");
  await user.click(screen.getByRole("button", { name: "紐付ける checks.ts" }));
  await user.click(
    screen.getByRole("button", { name: "対応を解除 実装 checks.ts" }),
  );
  await user.click(screen.getByRole("button", { name: "checks.ts" }));
  expect(open).toHaveBeenCalledExactlyOnceWith("checks.ts");
  expect(
    screen
      .getAllByRole("button", { name: /^対応を解除/ })
      .map((entry) => entry.getAttribute("aria-label")),
  ).toEqual(["対応を解除 テスト checks.ts"]);
});
