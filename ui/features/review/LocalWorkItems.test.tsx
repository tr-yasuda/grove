// @vitest-environment jsdom
import { createHash, webcrypto } from "node:crypto";
import { act, cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import type {
  LocalWorkItem,
  LocalWorkItemOperation,
} from "../../../src/modules/localWorkItems/contracts.ts";
import { LocalWorkItems } from "./LocalWorkItems.tsx";
import type { DisplayedWorkItemDiff } from "./localWorkItemAction.ts";

vi.mock("./ReadOnlyReviewDiff.tsx", () => ({
  ReadOnlyReviewDiff: ({
    before,
    after,
  }: {
    before: string;
    after: string;
  }) => (
    <output>
      {before} → {after}
    </output>
  ),
}));

beforeEach(() => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.open = true;
    },
    close(this: HTMLDialogElement) {
      this.open = false;
    },
  });
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  vi.unstubAllGlobals();
});

it("保存の応答が失われても題名を保持し、同じ要求を再試行する", async () => {
  const requests: LocalWorkItemOperation[] = [];
  const items: LocalWorkItem[] = [];
  const invoke = vi.fn(
    async (
      method: string,
      session: string,
      request?: LocalWorkItemOperation,
    ) => {
      expect(session).toBe("first");
      if (method === "localWorkItems") return [...items];
      expect(method).toBe("saveLocalWorkItem");
      if (request?.kind !== "create") throw Error("作成操作を期待");
      requests.push(request);
      const item = {
        id: request.itemId,
        title: request.title,
        done: false,
        statusVersion: 0,
        links: [],
      };
      if (requests.length === 1) {
        items.push(item);
        throw Error("応答を消失");
      }
      return { kind: "saved", item };
    },
  );
  vi.stubGlobal("grove", { invoke });
  render(<LocalWorkItems session="first" />);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "作業項目" }));
  const title = screen.getByRole<HTMLInputElement>("textbox", { name: "題名" });
  await user.type(title, "改名前の呼び出しを確認");
  await user.click(screen.getByRole("button", { name: "作業項目を作成" }));
  await screen.findByRole("alert");
  expect(title.value).toBe("改名前の呼び出しを確認");
  await user.click(screen.getByRole("button", { name: "保存を再試行" }));
  await screen.findByRole("heading", { name: "改名前の呼び出しを確認" });
  expect(requests).toHaveLength(2);
  expect(requests[0]).toEqual(requests[1]);
  expect(title.value).toBe("");
});

it("別のセッションへ移動すると、前のセッションで遅れて読めた一覧を表示しない", async () => {
  const first = deferred<LocalWorkItem[]>();
  const second = [
    {
      id: "second-item",
      title: "移動先の作業",
      done: false,
      statusVersion: 0,
      links: [],
    },
  ];
  vi.stubGlobal("grove", {
    invoke: vi.fn(async (_method: string, session: string) =>
      session === "first" ? first.promise : second,
    ),
  });
  const view = render(<LocalWorkItems session="first" />);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "作業項目" }));
  view.rerender(<LocalWorkItems session="second" />);
  await user.click(screen.getByRole("button", { name: "作業項目" }));
  await screen.findByRole("button", { name: /移動先の作業/ });
  await act(async () =>
    first.resolve([{ ...second[0], title: "移動元の作業" }]),
  );
  expect(screen.queryByRole("button", { name: /移動元の作業/ })).toBeNull();
});

it("保存されなかった操作を照会して、再送せず残した題名を編集できる", async () => {
  const invoke = vi.fn(async (method: string) => {
    if (method === "localWorkItems") return [];
    if (method === "localWorkItemSaveResult") return undefined;
    throw Error("保存されない");
  });
  vi.stubGlobal("grove", { invoke });
  const view = render(<LocalWorkItems session="first" />);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "作業項目" }));
  let title = screen.getByRole<HTMLInputElement>("textbox", { name: "題名" });
  await user.type(title, "元の題名");
  await user.click(screen.getByRole("button", { name: "作業項目を作成" }));
  await screen.findByRole("button", { name: "保存を再試行" });
  await user.click(screen.getByRole("button", { name: "保存状況を確認" }));
  await screen.findByText(/この操作は保存されていません/);
  expect(title.value).toBe("元の題名");
  expect(title.readOnly).toBe(false);
  view.unmount();
  const reopened = render(<LocalWorkItems session="first" />);
  await user.click(screen.getByRole("button", { name: "作業項目" }));
  title = screen.getByRole<HTMLInputElement>("textbox", { name: "題名" });
  expect(title.value).toBe("元の題名");
  expect(title.readOnly).toBe(false);
  await user.type(title, "を変更");
  expect(title.value).toBe("元の題名を変更");
  await user.clear(title);
  reopened.unmount();
  render(<LocalWorkItems session="first" />);
  await user.click(screen.getByRole("button", { name: "作業項目" }));
  expect(
    screen.getByRole<HTMLInputElement>("textbox", { name: "題名" }).value,
  ).toBe("");
  expect(
    invoke.mock.calls.filter(([method]) => method === "saveLocalWorkItem"),
  ).toHaveLength(1);
});

it("保存直後に古い一覧のボタンを操作できず、新しい状態で操作を再開できる", async () => {
  const item = {
    id: "item",
    title: "料金の修正",
    done: false,
    statusVersion: 0,
    links: [],
  };
  const fresh = deferred<LocalWorkItem[]>();
  let reads = 0;
  const invoke = vi.fn(async (method: string) => {
    if (method === "localWorkItems")
      return ++reads === 1 ? [item] : fresh.promise;
    return { kind: "saved", item: { ...item, done: true, statusVersion: 1 } };
  });
  vi.stubGlobal("grove", { invoke });
  render(<LocalWorkItems session="first" />);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "作業項目" }));
  await user.click(await screen.findByRole("button", { name: /料金の修正/ }));
  await user.click(screen.getByRole("button", { name: "完了にする" }));
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "完了にする" })
      .disabled,
  ).toBe(true);
  await act(async () =>
    fresh.resolve([{ ...item, done: true, statusVersion: 1 }]),
  );
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "再開する" })
      .disabled,
  ).toBe(false);
});

it("記録した差分を読めなかった後で同じ項目と参照を再試行する", async () => {
  let reads = 0;
  const revision = "a".repeat(40);
  const invoke = vi.fn(async (method: string) => {
    if (method === "localWorkItems")
      return [
        {
          id: "item",
          title: "差分を見直す",
          done: false,
          statusVersion: 0,
          links: [
            {
              id: "link",
              base: revision,
              sourceBase: revision,
              target: revision,
              path: "sample.txt",
              oldPath: "sample.txt",
              status: "M",
            },
          ],
        },
      ];
    return ++reads === 1
      ? { kind: "unavailable" }
      : { kind: "diff", before: "元の本文", after: "記録した本文" };
  });
  vi.stubGlobal("grove", { invoke });
  render(<LocalWorkItems session="first" />);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "作業項目" }));
  await user.click(await screen.findByRole("button", { name: /差分を見直す/ }));
  await user.click(screen.getByRole("button", { name: /sample.txt/ }));
  await screen.findByRole("alert");
  await user.click(screen.getByRole("button", { name: "差分を再取得" }));
  await screen.findByText("元の本文 → 記録した本文");
  expect(
    invoke.mock.calls.filter(([method]) => method === "localWorkItemDiff"),
  ).toEqual([
    ["localWorkItemDiff", "first", "item", "link"],
    ["localWorkItemDiff", "first", "item", "link"],
  ]);
});

it("保存中に別の作業項目へ移動しても、遅れた保存応答で選択と差分を戻さない", async () => {
  const first = {
    id: "first-item",
    title: "作業A",
    done: false,
    statusVersion: 0,
    links: [],
  };
  const base = "a".repeat(40);
  const second = {
    id: "second-item",
    title: "作業B",
    done: false,
    statusVersion: 0,
    links: [
      {
        id: "link",
        base,
        sourceBase: base,
        target: base,
        path: "second.txt",
        oldPath: "second.txt",
        status: "M",
      },
    ],
  };
  const response = deferred<void>();
  const updated = { ...first, done: true, statusVersion: 1 };
  let saves = false;
  vi.stubGlobal("grove", {
    invoke: vi.fn(async (method: string) => {
      if (method === "localWorkItems") return [saves ? updated : first, second];
      if (method === "localWorkItemDiff")
        return { kind: "diff", before: "元の内容", after: "作業Bの差分" };
      await response.promise;
      saves = true;
      return { kind: "saved", item: updated };
    }),
  });
  render(<LocalWorkItems session="first" />);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "作業項目" }));
  await user.click(await screen.findByRole("button", { name: /作業A/ }));
  await user.click(screen.getByRole("button", { name: "完了にする" }));
  await user.click(screen.getByRole("button", { name: /作業B/ }));
  await user.click(screen.getByRole("button", { name: /second.txt/ }));
  await screen.findByText("元の内容 → 作業Bの差分");
  await act(async () => response.resolve());
  await screen.findByRole("button", { name: /^作業A\s*完了$/ });
  expect(screen.getByRole("heading", { name: /^作業B$/ })).toBeTruthy();
  expect(screen.getByText("元の内容 → 作業Bの差分")).toBeTruthy();
});

const displayedRename: DisplayedWorkItemDiff = {
  base: "a".repeat(40),
  target: "b".repeat(40),
  path: "rates-new.txt",
  oldPath: "rates-old.txt",
  status: "R",
  version: "改名の版",
  before: "以前の料金\r\n",
  after: "表示中の料金\n",
};
const displayedDeletion: DisplayedWorkItemDiff = {
  ...displayedRename,
  target: "d".repeat(40),
  path: "unused.txt",
  oldPath: "unused.txt",
  status: "D",
  version: "削除の版",
  before: "削除前の料金\n",
  after: "",
};
const saveHash = (text: string) =>
  createHash("sha256").update(text).digest("hex");

it("表示した改名を作業項目に記録し、完了した項目を再開して別の版の削除を追加できる", async () => {
  vi.stubGlobal("crypto", webcrypto);
  const requests: LocalWorkItemOperation[] = [];
  let item: LocalWorkItem | undefined;
  const invoke = vi.fn(
    async (
      method: string,
      session: string,
      operation?: LocalWorkItemOperation,
    ) => {
      expect(session).toBe("first");
      if (method === "localWorkItems") return item ? [item] : [];
      if (method !== "saveLocalWorkItem" || !operation)
        throw Error("予期しない要求");
      requests.push(operation);
      if (operation.kind === "create") {
        const { link } = operation;
        if (!link) throw Error("改名の参照がありません");
        item = {
          id: operation.itemId,
          title: operation.title,
          done: false,
          statusVersion: 0,
          links: [
            {
              ...displayedRename,
              id: link.id,
              sourceBase: displayedRename.base,
            },
          ],
        };
      } else if (item && operation.kind === "status") {
        item = {
          ...item,
          done: operation.done,
          statusVersion: item.statusVersion + 1,
        };
      } else if (item && operation.kind === "link") {
        item = {
          ...item,
          links: [
            ...item.links,
            {
              ...displayedDeletion,
              id: operation.link.id,
              sourceBase: displayedDeletion.base,
            },
          ],
        };
      } else throw Error("作業項目がありません");
      return { kind: "saved", item };
    },
  );
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  const view = render(
    <LocalWorkItems session="first" source={{ selection: displayedRename }} />,
  );
  const open = screen.getByRole("button", { name: /^作業項目$/ });
  await user.click(open);
  expect(
    screen.getByRole<HTMLInputElement>("checkbox", {
      name: /表示中の差分を記録.*rates-old.txt.*rates-new.txt/,
    }).checked,
  ).toBe(true);
  await user.type(
    screen.getByRole("textbox", { name: "題名" }),
    "料金表の更新",
  );
  await user.click(screen.getByRole("button", { name: "作業項目を作成" }));
  await screen.findByRole("button", {
    name: /改名.*rates-old.txt.*rates-new.txt/,
  });
  expect(
    screen.getByRole<HTMLButtonElement>("button", {
      name: "表示中の差分を記録済み",
    }).disabled,
  ).toBe(true);
  await user.click(screen.getByRole("button", { name: "完了にする" }));
  await screen.findByRole("button", { name: "再開する" });
  await user.click(screen.getByRole("button", { name: "作業項目を閉じる" }));
  view.rerender(
    <LocalWorkItems
      session="first"
      source={{ selection: displayedDeletion }}
    />,
  );
  await user.click(open);
  await screen.findByRole("button", { name: "再開する" });
  expect(
    screen.queryByRole("button", { name: "表示中の差分を追加" }),
  ).toBeNull();
  await user.click(screen.getByRole("button", { name: "再開する" }));
  await user.click(
    await screen.findByRole("button", { name: "表示中の差分を追加" }),
  );
  await screen.findByRole("button", { name: /削除.*unused.txt/ });
  expect(
    screen.getByRole("button", { name: /改名.*rates-old.txt.*rates-new.txt/ }),
  ).toBeTruthy();
  const [created, completed, reopened, added] = requests;
  expect(requests).toHaveLength(4);
  expect(completed).toMatchObject({
    kind: "status",
    itemId: created.itemId,
    done: true,
    statusVersion: 0,
  });
  expect(reopened).toMatchObject({
    kind: "status",
    itemId: created.itemId,
    done: false,
    statusVersion: 1,
  });
  expect(added).toMatchObject({ kind: "link", itemId: created.itemId });
  for (const [operation, displayed] of [
    [created, displayedRename],
    [added, displayedDeletion],
  ] as const) {
    if (operation.kind === "status") throw Error("参照を保存する操作を期待");
    const { before, after, ...identity } = displayed;
    expect(operation.link?.selection).toEqual({
      ...identity,
      beforeVersion: saveHash(before),
      afterVersion: saveHash(after),
    });
  }
});

it("差分の記録に失敗したら、表示中の差分を外して同じ題名を保存できる", async () => {
  vi.stubGlobal("crypto", webcrypto);
  const requests: LocalWorkItemOperation[] = [];
  let saved: LocalWorkItem | undefined;
  vi.stubGlobal("grove", {
    invoke: vi.fn(
      async (
        method: string,
        _session: string,
        request?: LocalWorkItemOperation,
      ) => {
        if (method === "localWorkItems") return saved ? [saved] : [];
        if (request?.kind !== "create") throw Error("作成を期待");
        requests.push(request);
        if (request.link) return { kind: "selection-unavailable" };
        saved = {
          id: request.itemId,
          title: request.title,
          done: false,
          statusVersion: 0,
          links: [],
        };
        return { kind: "saved", item: saved };
      },
    ),
  });
  render(
    <LocalWorkItems session="first" source={{ selection: displayedRename }} />,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "作業項目" }));
  const title = screen.getByRole<HTMLInputElement>("textbox", { name: "題名" });
  await user.type(title, "別途見直す");
  const create = screen.getByRole("button", { name: "作業項目を作成" });
  await user.click(create);
  await screen.findByText(/表示していた差分を確認できませんでした/);
  expect(title.value).toBe("別途見直す");
  await user.click(
    screen.getByRole("checkbox", { name: /表示中の差分を記録/ }),
  );
  await user.click(create);
  await screen.findByRole("heading", { name: "別途見直す" });
  expect(requests[0]).toMatchObject({
    title: "別途見直す",
    link: { selection: { path: displayedRename.path } },
  });
  expect(requests[1]).toMatchObject({ title: "別途見直す", link: undefined });
  expect(requests[0].operationId).not.toBe(requests[1].operationId);
});

it("保存後に応答が失われて画面を開き直すと、題名を復元し受付だけを照会する", async () => {
  let saved: LocalWorkItem | undefined;
  let receipt: string | undefined;
  const invoke = vi.fn(
    async (
      method: string,
      session: string,
      request?: LocalWorkItemOperation | string,
    ) => {
      expect(session).toBe("first");
      if (method === "localWorkItems") return saved ? [saved] : [];
      if (method === "localWorkItemSaveResult") return saved;
      if (typeof request !== "object" || request.kind !== "create")
        throw Error("作成を期待");
      receipt = request.operationId;
      saved = {
        id: request.itemId,
        title: request.title,
        done: false,
        statusVersion: 0,
        links: [],
      };
      throw Error("保存後に応答を消失");
    },
  );
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  const view = render(<LocalWorkItems session="first" />);
  await user.click(screen.getByRole("button", { name: "作業項目" }));
  await user.type(screen.getByRole("textbox", { name: "題名" }), "通知を確認");
  await user.click(screen.getByRole("button", { name: "作業項目を作成" }));
  await screen.findByRole("alert");
  view.unmount();
  render(<LocalWorkItems session="first" />);
  await user.click(screen.getByRole("button", { name: "作業項目" }));
  const title = screen.getByRole<HTMLInputElement>("textbox", { name: "題名" });
  expect(title.value).toBe("通知を確認");
  expect(title.readOnly).toBe(true);
  expect(screen.queryByRole("button", { name: "保存を再試行" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "保存状況を確認" }));
  await screen.findByRole("heading", { name: "通知を確認" });
  expect(title.value).toBe("");
  expect(
    invoke.mock.calls
      .filter(
        ([method]) =>
          method === "saveLocalWorkItem" ||
          method === "localWorkItemSaveResult",
      )
      .map(([method]) => method),
  ).toEqual(["saveLocalWorkItem", "localWorkItemSaveResult"]);
  expect(
    invoke.mock.calls.find(([method]) => method === "localWorkItemSaveResult"),
  ).toEqual(["localWorkItemSaveResult", "first", receipt]);
});

it("復旧用の題名を保存できない間は送信せず、保存先の復旧後に同じ題名を作成できる", async () => {
  const flushDraftStorage = vi
    .fn()
    .mockRejectedValueOnce(Error("書き込めない"))
    .mockResolvedValue(undefined);
  let saved: LocalWorkItem | undefined;
  const invoke = vi.fn(
    async (
      method: string,
      _session: string,
      request?: LocalWorkItemOperation,
    ) => {
      if (method === "localWorkItems") return saved ? [saved] : [];
      if (request?.kind !== "create") throw Error("作成を期待");
      saved = {
        id: request.itemId,
        title: request.title,
        done: false,
        statusVersion: 0,
        links: [],
      };
      return { kind: "saved", item: saved };
    },
  );
  vi.stubGlobal("grove", { invoke, flushDraftStorage });
  const user = userEvent.setup();
  render(<LocalWorkItems session="first" />);
  await user.click(screen.getByRole("button", { name: "作業項目" }));
  const title = screen.getByRole<HTMLInputElement>("textbox", { name: "題名" });
  await user.type(title, "入力を保つ");
  const create = screen.getByRole("button", { name: "作業項目を作成" });
  await user.click(create);
  await screen.findByText(/復旧用の入力を保存できませんでした/);
  expect(title.value).toBe("入力を保つ");
  expect(title.readOnly).toBe(false);
  expect(
    invoke.mock.calls.some(([method]) => method === "saveLocalWorkItem"),
  ).toBe(false);
  await user.click(create);
  await screen.findByRole("heading", { name: "入力を保つ" });
  expect(
    invoke.mock.calls.filter(([method]) => method === "saveLocalWorkItem"),
  ).toHaveLength(1);
});

it("一覧の取得に失敗しても再取得でき、古い完了操作を拒否されたら新しい状態を表示する", async () => {
  let firstRead = true;
  let item: LocalWorkItem = {
    id: "item",
    title: "作業状態を確認",
    done: false,
    statusVersion: 0,
    links: [],
  };
  const requests: LocalWorkItemOperation[] = [];
  vi.stubGlobal("grove", {
    invoke: vi.fn(
      async (
        method: string,
        _session: string,
        operation?: LocalWorkItemOperation,
      ) => {
        if (method === "localWorkItems") {
          if (firstRead) {
            firstRead = false;
            throw Error("一覧を読めない");
          }
          return [item];
        }
        if (operation?.kind !== "status") throw Error("状態変更を期待");
        requests.push(operation);
        if (requests.length === 1) {
          item = { ...item, done: true, statusVersion: 1 };
          return { kind: "stale-state" };
        }
        item = { ...item, done: false, statusVersion: 2 };
        return { kind: "saved", item };
      },
    ),
  });
  const user = userEvent.setup();
  render(
    <LocalWorkItems session="first" source={{ comparisonUnsupported: true }} />,
  );
  await user.click(screen.getByRole("button", { name: "作業項目" }));
  expect(
    screen.getByText(
      /比較元にセッションの基準かチェックポイントを選んでください/,
    ),
  ).toBeTruthy();
  expect(screen.queryByRole("checkbox", { name: /表示中の差分/ })).toBeNull();
  await screen.findByText("作業項目を読み込めませんでした。");
  await user.click(screen.getByRole("button", { name: "一覧を再取得" }));
  await user.click(
    await screen.findByRole("button", { name: /作業状態を確認/ }),
  );
  await user.click(screen.getByRole("button", { name: "完了にする" }));
  await screen.findByText(/作業項目の状態が変わりました/);
  await user.click(await screen.findByRole("button", { name: "再開する" }));
  await screen.findByRole("button", { name: "完了にする" });
  expect(requests).toMatchObject([
    { kind: "status", itemId: "item", statusVersion: 0, done: true },
    { kind: "status", itemId: "item", statusVersion: 1, done: false },
  ]);
});
