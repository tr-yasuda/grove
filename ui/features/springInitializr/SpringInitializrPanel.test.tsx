// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { SpringInitializrPanel } from "./SpringInitializrPanel.tsx";

const projectKinds = {
  bootVersion: {
    default: "4.2.1",
    values: [
      { id: "4.2.1", name: "4.2.1" },
      { id: "4.1.4", name: "4.1.4" },
    ],
  },
  javaVersion: {
    default: "21",
    values: [
      { id: "21", name: "21" },
      { id: "17", name: "17" },
    ],
  },
  artifactId: "demo",
  groupId: "com.example",
  dependencies: [
    {
      name: "Web",
      values: [
        {
          id: "web",
          name: "Spring Web",
          description: "Build web applications.",
        },
        { id: "webflux", name: "Reactive Web" },
      ],
    },
  ],
  dependencyLimit: 1,
};

afterEach(cleanup);

function renderPanel(
  invoke: Window["grove"]["invoke"],
  status = async (): Promise<unknown> => ({
    supported: true,
    engineAvailable: true,
  }),
) {
  const close = vi.fn();
  const onCreating = vi.fn();
  const selectRepository = vi.fn();
  window.grove = {
    invoke: (method, ...args) =>
      method === "springProjectStatus" ? status() : invoke(method, ...args),
    on: () => () => {},
  };
  const panel = render(
    <SpringInitializrPanel
      close={close}
      onCreating={onCreating}
      selectRepository={selectRepository}
    />,
  );
  return {
    ...panel,
    close,
    onCreating,
    selectRepository,
    user: userEvent.setup(),
  };
}

const load = () =>
  screen.findByRole("button", { name: "作成オプションを読み込む" });
const choose = () => screen.getByRole("button", { name: "親フォルダーを選択" });
const create = () =>
  screen.getByRole("button", { name: "作成して初期コミット" });

it("オプション取得に失敗したら再試行でき、閉じてから届く結果を表示しない", async () => {
  const delayed = deferred<unknown>();
  const invoke = vi
    .fn<Window["grove"]["invoke"]>()
    .mockRejectedValueOnce(Error("offline"))
    .mockReturnValueOnce(delayed.promise);
  const { user, unmount, close } = renderPanel(invoke);
  await user.click(await load());
  expect(screen.getByRole("alert").textContent).toContain(
    "接続を確認して再試行してください",
  );
  await user.click(await load());
  expect(screen.getByRole("button", { name: "読み込み中…" })).toHaveProperty(
    "disabled",
    true,
  );
  await user.click(screen.getByRole("button", { name: "閉じる" }));
  expect(close).toHaveBeenCalledOnce();
  unmount();
  await act(async () => delayed.resolve(projectKinds));
  expect(screen.queryByRole("combobox", { name: "Spring Boot" })).toBeNull();
});

it("版・ID・依存関係を確認して生成し、完了した保存先だけを次の操作に渡す", async () => {
  const delayed = deferred<unknown>();
  const invoke = vi
    .fn<Window["grove"]["invoke"]>()
    .mockResolvedValueOnce(projectKinds)
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce({ id: "selected-parent", path: "/local/projects" })
    .mockReturnValueOnce(delayed.promise);
  const { user, onCreating, selectRepository } = renderPanel(invoke);
  await user.click(await load());
  expect(document.activeElement).toBe(
    screen.getByRole("textbox", { name: "Group ID" }),
  );
  expect(create()).toHaveProperty("disabled", true);
  await user.click(choose());
  expect(create()).toHaveProperty("disabled", true);
  await user.click(choose());
  expect(create()).toHaveProperty("disabled", false);
  await user.selectOptions(
    screen.getByRole("combobox", { name: "Spring Boot" }),
    "4.1.4",
  );
  await user.selectOptions(
    screen.getByRole("combobox", { name: /^Java$/ }),
    "17",
  );
  const group = screen.getByRole("textbox", { name: "Group ID" });
  const artifact = screen.getByRole("textbox", { name: "Artifact ID" });
  await user.clear(group);
  await user.type(group, "org.example");
  await user.clear(artifact);
  await user.type(artifact, "orders");
  await user.click(screen.getByText("依存関係 (0)", { exact: true }));
  const query = screen.getByRole("searchbox", { name: "依存関係を検索" });
  await user.type(query, "not present");
  expect(screen.getByText("一致する依存関係がありません。")).toBeTruthy();
  await user.clear(query);
  await user.click(screen.getByRole("checkbox", { name: /Spring Web/ }));
  expect(screen.getByRole("checkbox", { name: "Reactive Web" })).toHaveProperty(
    "disabled",
    true,
  );
  expect(screen.getByText("依存関係の選択数が上限に達しました。")).toBeTruthy();
  await user.click(screen.getByRole("checkbox", { name: /Spring Web/ }));
  expect(screen.getByRole("checkbox", { name: "Reactive Web" })).toHaveProperty(
    "disabled",
    false,
  );
  await user.click(screen.getByRole("checkbox", { name: "Reactive Web" }));
  await user.click(create());
  expect(onCreating).toHaveBeenCalledExactlyOnceWith(true);
  expect(screen.getByRole("button", { name: "閉じる" })).toHaveProperty(
    "disabled",
    true,
  );
  expect(invoke).toHaveBeenLastCalledWith("createSpringProject", {
    parentId: "selected-parent",
    groupId: "org.example",
    artifactId: "orders",
    bootVersion: "4.1.4",
    javaVersion: "17",
    dependencies: ["webflux"],
  });
  await act(async () =>
    delayed.resolve({ kind: "created", path: "/local/projects/orders" }),
  );
  expect(onCreating.mock.calls).toEqual([[true], [false]]);
  const useInSession = screen.getByRole("button", {
    name: "新規セッションに使う",
  });
  expect(document.activeElement).toBe(useInSession);
  await user.click(useInSession);
  expect(selectRepository).toHaveBeenCalledExactlyOnceWith(
    "/local/projects/orders",
  );
});

it("親フォルダー選択の失敗後に作成を始めず、やり直し後の入力エラーを表示する", async () => {
  const invoke = vi
    .fn<Window["grove"]["invoke"]>()
    .mockResolvedValueOnce(projectKinds)
    .mockRejectedValueOnce(Error("picker unavailable"))
    .mockResolvedValueOnce({ id: "selected-parent", path: "/local/projects" })
    .mockRejectedValueOnce(Error("invalid request"));
  const { user } = renderPanel(invoke);
  await user.click(await load());
  await user.click(choose());
  expect(screen.getByRole("alert").textContent).toContain(
    "親フォルダーを選択できませんでした",
  );
  expect(create()).toHaveProperty("disabled", true);
  await user.click(choose());
  await user.click(create());
  expect(screen.getByRole("alert").textContent).toContain(
    "Group ID と Artifact ID",
  );
});

it.each([
  [{ kind: "publication-unavailable" }, "ファイルシステムの対応"],
  [
    { kind: "publish-conflict", path: "/local/projects/demo" },
    "別のフォルダーが作成されました",
  ],
  [
    { kind: "publish-failed", path: "/local/projects/demo" },
    "移動できませんでした",
  ],
  [
    { kind: "publish-uncertain", path: "/local/projects/demo" },
    "作成結果を確定できませんでした",
  ],
  [{ kind: "selection-expired" }, "作成先の選択をやり直してください"],
  [{ kind: "busy" }, "別の Spring プロジェクトを作成中です"],
  [{ kind: "destination-unavailable" }, "未使用の名前"],
  [{ kind: "download-failed" }, "版・依存関係の組み合わせ"],
  [{ kind: "archive-invalid" }, "Maven プロジェクトとして読み込めませんでした"],
  [
    { kind: "destination-changed", path: "/local/projects/demo" },
    "移動または置き換えられました",
  ],
  [
    { kind: "write-failed", path: "/local/projects/demo" },
    "書き込みが途中で止まりました",
  ],
  [
    { kind: "git-failed", path: "/local/projects/demo" },
    "初期コミットを作れなかった",
  ],
])(
  "失敗した段階を表示し、フォームの入力を保持する（$kind）",
  async (result, message) => {
    const invoke = vi
      .fn<Window["grove"]["invoke"]>()
      .mockResolvedValueOnce(projectKinds)
      .mockResolvedValueOnce({ id: "selected-parent", path: "/local/projects" })
      .mockResolvedValueOnce(result);
    const { user } = renderPanel(invoke);
    await user.click(await load());
    await user.click(choose());
    await user.click(create());
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain(message);
    expect(
      within(alert).queryByText("/local/projects/demo", { exact: true })
        ?.textContent,
    ).toBe("path" in result ? result.path : undefined);
    expect(screen.getByRole("textbox", { name: "Artifact ID" })).toHaveProperty(
      "value",
      "demo",
    );
    expect(
      screen.queryByRole("button", { name: "新規セッションに使う" }),
    ).toBeNull();
  },
);

it("Spring Initializr を開き直して処理中だった生成結果を確認できる", async () => {
  const invoke = vi.fn<Window["grove"]["invoke"]>();
  const status = vi
    .fn()
    .mockResolvedValueOnce({
      supported: true,
      engineAvailable: true,
      status: { kind: "running" },
    })
    .mockResolvedValueOnce({
      supported: true,
      engineAvailable: true,
      status: { kind: "created", path: "/local/projects/demo" },
    });
  const { user, selectRepository } = renderPanel(invoke, status);
  expect(await screen.findByText("Spring プロジェクトを作成中…")).toBeTruthy();
  await user.click(
    await screen.findByRole("button", { name: "新規セッションに使う" }),
  );
  expect(selectRepository).toHaveBeenCalledExactlyOnceWith(
    "/local/projects/demo",
  );
  expect(invoke).not.toHaveBeenCalled();
});

it.each([
  [{ supported: false, engineAvailable: false }, "Linux で使えます"],
  [{ supported: true, engineAvailable: false }, "Python 3 と renameat2"],
])(
  "ローカル公開方式が使えない場合はメタデータ取得の前に案内する",
  async (state, message) => {
    const invoke = vi.fn<Window["grove"]["invoke"]>();
    renderPanel(invoke, async () => state);
    expect(await screen.findByText(new RegExp(message))).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "作成オプションを読み込む" }),
    ).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  },
);

it("再表示した作成結果を閉じて別のプロジェクトを作成できる", async () => {
  const invoke = vi.fn<Window["grove"]["invoke"]>();
  const { user } = renderPanel(invoke, async () => ({
    supported: true,
    engineAvailable: true,
    status: { kind: "created", path: "/local/projects/demo" },
  }));
  await user.click(
    await screen.findByRole("button", { name: "別のプロジェクトを作成" }),
  );
  expect(invoke).toHaveBeenCalledExactlyOnceWith("dismissSpringProjectResult");
  expect(await load()).toHaveProperty("disabled", false);
  expect(
    screen.queryByRole("button", { name: "新規セッションに使う" }),
  ).toBeNull();
});

it("作成結果の読み込みに失敗した場合は外部取得を始めない", async () => {
  const invoke = vi.fn<Window["grove"]["invoke"]>();
  renderPanel(invoke, async () => {
    throw Error("renderer disconnected");
  });
  expect((await screen.findByRole("alert")).textContent).toContain(
    "作成状態を確認できませんでした",
  );
  expect(invoke).not.toHaveBeenCalled();
});
