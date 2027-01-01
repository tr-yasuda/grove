// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { JsonSchemaPicker } from "./JsonSchemaPicker.tsx";
import type { SearchRequest } from "../search/searchIndex.ts";

vi.mock("../search/search.worker.ts?worker", async () => {
  const { createSearchIndex } = await import("../search/searchIndex.ts");
  return {
    default: class SearchPeer {
      private readonly search = createSearchIndex();
      private onmessage?: (event: {
        data: ReturnType<ReturnType<typeof createSearchIndex>>;
      }) => void;

      postMessage(request: SearchRequest) {
        const data = this.search(request);
        queueMicrotask(() => this.onmessage?.({ data }));
      }
    },
  };
});

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  vi.unstubAllGlobals();
});

test("現在の作業ツリーにあるスキーマの保存済み本文を適用して閉じる", async () => {
  const schema = '{ "type": "object" }';
  const invoke = vi.fn().mockResolvedValue(schema);
  vi.stubGlobal("grove", { invoke });
  const choose = vi.fn();
  const close = vi.fn();
  render(
    <JsonSchemaPicker
      session="session-a"
      path="config.json"
      choose={choose}
      close={close}
    />,
  );
  const dialog = within(screen.getByRole("dialog", { name: "JSON スキーマ" }));
  expect(
    dialog.getByText(
      "保存済みのスキーマを読み込みます。参照はスキーマ内に限ります。",
    ),
  ).toBeDefined();
  const input = dialog.getByRole("textbox", {
    name: "スキーマファイルの相対パス",
  });
  expect(document.activeElement).toBe(input);
  await userEvent.type(input, "schemas/config.schema.json");
  await userEvent.click(dialog.getByRole("button", { name: "適用" }));
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    "read",
    "session-a",
    "schemas/config.schema.json",
    524288,
  );
  expect(choose).toHaveBeenCalledExactlyOnceWith({
    path: "schemas/config.schema.json",
    text: schema,
  });
  expect(close).toHaveBeenCalledTimes(1);
});

test("リンクなどを読み込めない場合は選択を保ち別のファイルを適用できる", async () => {
  const invoke = vi
    .fn()
    .mockRejectedValueOnce(new Error("リンクは編集できません。"))
    .mockResolvedValueOnce("true");
  vi.stubGlobal("grove", { invoke });
  const choose = vi.fn();
  const close = vi.fn();
  render(
    <JsonSchemaPicker
      session="session-a"
      path="config.json"
      current="original.json"
      choose={choose}
      close={close}
    />,
  );
  const dialog = within(screen.getByRole("dialog"));
  const input = dialog.getByRole("textbox", {
    name: "スキーマファイルの相対パス",
  });
  await userEvent.type(input, "link.json");
  await userEvent.click(dialog.getByRole("button", { name: "適用" }));
  expect((await dialog.findByRole("alert")).textContent).toContain(
    "512 KiB 以下",
  );
  expect(choose).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  await userEvent.clear(input);
  await userEvent.type(input, "replacement.json");
  await userEvent.click(dialog.getByRole("button", { name: "適用" }));
  expect(choose).toHaveBeenCalledExactlyOnceWith({
    path: "replacement.json",
    text: "true",
  });
});

test("読み込みを重複させず別セッションへ移ったあとの古い結果を捨てる", async () => {
  const reading = deferred<string>();
  const invoke = vi.fn().mockReturnValueOnce(reading.promise);
  vi.stubGlobal("grove", { invoke });
  const choose = vi.fn();
  const close = vi.fn();
  const { rerender } = render(
    <JsonSchemaPicker
      session="session-a"
      path="config.json"
      choose={choose}
      close={close}
    />,
  );
  const dialog = within(screen.getByRole("dialog"));
  await userEvent.type(
    dialog.getByRole("textbox", { name: "スキーマファイルの相対パス" }),
    "first.json",
  );
  await userEvent.dblClick(dialog.getByRole("button", { name: "適用" }));
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(dialog.getByRole("status").textContent).toContain("first.json");
  rerender(
    <JsonSchemaPicker
      session="session-b"
      path="config.json"
      choose={choose}
      close={close}
    />,
  );
  await act(async () => reading.resolve("true"));
  expect(choose).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  expect(screen.queryByRole("status")).toBeNull();
});

test.each([
  "config.json",
  "schema.yaml",
  "../schema.json",
  "https://example.invalid/schema.json",
])("同じファイルまたは対象外のパス %s では読み込まない", async (candidate) => {
  const invoke = vi.fn();
  vi.stubGlobal("grove", { invoke });
  render(
    <JsonSchemaPicker
      session="session-a"
      path="config.json"
      choose={vi.fn()}
      close={vi.fn()}
    />,
  );
  const dialog = within(screen.getByRole("dialog"));
  await userEvent.type(
    dialog.getByRole("textbox", { name: "スキーマファイルの相対パス" }),
    candidate,
  );
  const apply = dialog.getByRole<HTMLButtonElement>("button", { name: "適用" });
  expect(apply.disabled).toBe(true);
  await userEvent.click(apply);
  expect(invoke).not.toHaveBeenCalled();
});

test("現在のスキーマを再読み込みすると同じパスの現在の保存済み本文を適用する", async () => {
  const invoke = vi.fn().mockResolvedValue('{"type":"number"}');
  vi.stubGlobal("grove", { invoke });
  const choose = vi.fn();
  const close = vi.fn();
  render(
    <JsonSchemaPicker
      session="session-a"
      path="config.json"
      current="original.json"
      choose={choose}
      close={close}
    />,
  );
  expect(invoke).not.toHaveBeenCalled();
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByText("original.json")).toBeDefined();
  await userEvent.click(dialog.getByRole("button", { name: "再読み込み" }));
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    "read",
    "session-a",
    "original.json",
    524288,
  );
  expect(choose).toHaveBeenCalledExactlyOnceWith({
    path: "original.json",
    text: '{"type":"number"}',
  });
  expect(close).toHaveBeenCalledTimes(1);
});

test("解除はファイルを読み書きせず現在の関連付けを外す", async () => {
  const invoke = vi.fn();
  vi.stubGlobal("grove", { invoke });
  const choose = vi.fn();
  const close = vi.fn();
  render(
    <JsonSchemaPicker
      session="session-a"
      path="config.json"
      current="original.json"
      choose={choose}
      close={close}
    />,
  );
  const dialog = within(screen.getByRole("dialog"));
  await userEvent.click(dialog.getByRole("button", { name: "解除" }));
  expect(invoke).not.toHaveBeenCalled();
  expect(choose).toHaveBeenCalledExactlyOnceWith(undefined);
  expect(close).toHaveBeenCalledTimes(1);
});

test("ファイル検索から編集中のファイルを除いた JSON の候補を選べる", async () => {
  const invoke = vi.fn().mockResolvedValue("false");
  vi.stubGlobal("grove", { invoke });
  const choose = vi.fn();
  const close = vi.fn();
  render(
    <JsonSchemaPicker
      session="session-a"
      path="config.json"
      files={["config.json", "schema.yaml", "schemas/schema.json"]}
      choose={choose}
      close={close}
    />,
  );
  const dialog = within(screen.getByRole("dialog"));
  const search = dialog.getByRole("combobox", {
    name: "スキーマファイルを選ぶ",
  });
  expect(document.activeElement).toBe(search);
  expect(
    (await dialog.findAllByRole("option")).map((option) => option.textContent),
  ).toEqual(["schemas/schema.json"]);
  await userEvent.click(
    dialog.getByRole("option", { name: "schemas/schema.json" }),
  );
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    "read",
    "session-a",
    "schemas/schema.json",
    524288,
  );
  expect(choose).toHaveBeenCalledExactlyOnceWith({
    path: "schemas/schema.json",
    text: "false",
  });
  expect(close).toHaveBeenCalledTimes(1);
});

test("パス入力の IME 変換中は適用も閉じる操作も発生しない", async () => {
  const invoke = vi.fn().mockResolvedValue("true");
  vi.stubGlobal("grove", { invoke });
  const choose = vi.fn();
  const close = vi.fn();
  render(
    <JsonSchemaPicker
      session="session-a"
      path="config.json"
      choose={choose}
      close={close}
    />,
  );
  const dialog = within(screen.getByRole("dialog"));
  const input = dialog.getByRole("textbox", {
    name: "スキーマファイルの相対パス",
  });
  await userEvent.type(input, "日本語.json");
  fireEvent.keyDown(input, { key: "Enter", isComposing: true });
  expect(fireEvent.keyDown(input, { key: "Escape", isComposing: true })).toBe(
    false,
  );
  expect(invoke).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  await userEvent.keyboard("{Enter}");
  expect(choose).toHaveBeenCalledExactlyOnceWith({
    path: "日本語.json",
    text: "true",
  });
});
test("候補を連打しても読込中の選択は切り替えない", async () => {
  const reading = deferred<string>();
  const invoke = vi.fn().mockReturnValue(reading.promise);
  vi.stubGlobal("grove", { invoke });
  const choose = vi.fn();
  render(
    <JsonSchemaPicker
      session="a"
      path="config.json"
      files={["first.json", "second.json"]}
      choose={choose}
      close={vi.fn()}
    />,
  );
  await userEvent.click(
    await screen.findByRole("option", { name: "first.json" }),
  );
  await userEvent.click(screen.getByRole("option", { name: "second.json" }));
  expect(invoke).toHaveBeenCalledTimes(1);
  await act(async () => reading.resolve("{}"));
  expect(choose).toHaveBeenCalledExactlyOnceWith({
    path: "first.json",
    text: "{}",
  });
});
test("検索に出ない作業ツリー内のファイルを直接指定し、候補に戻れる", async () => {
  const invoke = vi.fn().mockResolvedValue("{}");
  vi.stubGlobal("grove", { invoke });
  const choose = vi.fn();
  render(
    <JsonSchemaPicker
      session="a"
      path="config.json"
      files={["known.json"]}
      choose={choose}
      close={vi.fn()}
    />,
  );
  const typePath = () =>
    userEvent.click(screen.getByRole("button", { name: "パスを入力" }));
  await typePath();
  const field = screen.getByRole("textbox", {
    name: "スキーマファイルの相対パス",
  });
  expect(document.activeElement).toBe(field);
  await userEvent.type(field, "generated/rules.json");
  await userEvent.click(screen.getByRole("button", { name: "候補を検索" }));
  expect(
    await screen.findByRole("option", { name: "known.json" }),
  ).toBeTruthy();
  await typePath();
  await userEvent.keyboard("{Enter}");
  expect(choose).toHaveBeenCalledExactlyOnceWith({
    path: "generated/rules.json",
    text: "{}",
  });
});
