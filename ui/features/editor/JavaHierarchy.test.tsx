// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { editor } from "monaco-editor/editor/editor.api.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { getDraft, putDraft } from "./drafts.ts";
import { FileEditor, type OpenEditorLocation } from "./FileEditor.tsx";
import { SnippetLibrary } from "./SnippetLibrary.tsx";

vi.mock("./drafts.ts", () => ({ getDraft: vi.fn(), putDraft: vi.fn() }));

const session = "hierarchy-session";
const path = "orders/src/main/java/Payment.java";
const target = "orders/src/main/java/Card.java";
const source = "\ufeffpackage example;\r\n\tinterface Payment {}\r\n";
const title = "Java の型階層";
const methodTitle = "Java のメソッド階層";
const version = "a".repeat(64);
const declaration = { path: target, line: 10, column: 5, version };
const javaSnapshot = {
  path,
  directory: "orders/src/main/java",
  purpose: "hierarchy",
  version,
};
const results = {
  kind: "hierarchy",
  center: 0,
  partial: true,
  javaSnapshot,
  declarations: [
    {
      path,
      line: 2,
      column: 2,
      version,
      type: "INTERFACE",
      name: "example.Payment",
    },
    { ...declaration, type: "CLASS", name: "example.Card" },
  ],
  edges: [
    { kind: "link", child: 1, parent: 0, relation: "implements" },
    { kind: "unresolved", child: 1, name: "Outside", relation: "extends" },
  ],
};

const methodSource =
  "\ufeffpackage example;\r\n\tinterface Payment { void pay(); }\r\n";
const selectedMethod = {
  path,
  line: 2,
  column: 27,
  version,
  name: "example.Payment",
  signature: "pay()",
  abstract: true,
};
const cardMethod = {
  ...declaration,
  name: "example.Card",
  signature: "pay()",
  abstract: false,
};
const methods = {
  kind: "methods",
  javaSnapshot,
  partial: false,
  selected: selectedMethod,
  ancestors: [],
  descendants: [
    {
      type: { ...declaration, name: "example.Card", line: 5, column: 1 },
      status: "declared",
      methods: [cardMethod],
    },
  ],
} as const;

function file(
  openLocation: OpenEditorLocation,
  currentSession = session,
  content = source,
) {
  return (
    <SnippetLibrary>
      <FileEditor
        session={currentSession}
        path={path}
        after={content}
        onSave={async () => {}}
        openLocation={openLocation}
        structureTreeOpen={false}
        setStructureTreeOpen={() => {}}
      />
    </SnippetLibrary>
  );
}

function bridge(
  search: (...args: unknown[]) => unknown,
  searchMethods = vi.fn(),
  cancelMethods = vi.fn(),
) {
  const cancel = vi.fn();
  vi.stubGlobal("grove", {
    invoke: async (operation: string, ...args: unknown[]) => {
      if (operation === "javaHierarchy") return search(...args);
      if (operation === "cancelJavaHierarchy") return cancel(...args);
      if (operation === "javaMethodHierarchy") return searchMethods(...args);
      if (operation === "cancelJavaMethodHierarchy")
        return cancelMethods(...args);
    },
    on: () => () => {},
  });
  return cancel;
}

async function inspect() {
  await screen.findByText("保存済み");
  const opener = screen.getByRole("button", { name: title });
  fireEvent.click(opener);
  const panel = screen.getByRole("region", { name: title });
  return { opener, panel, controls: within(panel) };
}

beforeEach(() => {
  vi.mocked(getDraft).mockResolvedValue(undefined);
  vi.mocked(putDraft).mockResolvedValue(false);
  stubMonacoEnvironment();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("カーソルの UTF-16 位置を渡し、型を中心にしてもファイルを開く操作は別に行える", async () => {
  const search = vi.fn().mockResolvedValue(results);
  bridge(search);
  const openLocation = vi.fn<OpenEditorLocation>().mockResolvedValue(true);
  render(file(openLocation));
  await screen.findByText("保存済み");
  act(() => editor.getEditors()[0]?.setPosition({ lineNumber: 2, column: 12 }));
  const { controls, opener, panel } = await inspect();
  const centerCard = await controls.findByRole("button", {
    name: "example.Card を中心に表示",
  });
  expect(search).toHaveBeenCalledWith(
    session,
    path,
    expect.any(String),
    source,
    source.indexOf("Payment"),
  );
  fireEvent.click(centerCard);
  expect(
    controls.getByRole("heading", { name: "class example.Card" }),
  ).toBeTruthy();
  expect(controls.getByText("未解決")).toBeTruthy();
  expect(openLocation).not.toHaveBeenCalled();
  fireEvent.keyDown(panel, { key: "Escape", isComposing: true });
  expect(panel.isConnected).toBe(true);
  fireEvent.keyDown(panel, { key: "Escape" });
  expect(document.activeElement).toBe(opener);

  const reopened = await inspect();
  fireEvent.click(
    await reopened.controls.findByRole("button", {
      name: "example.Card の宣言を開く",
    }),
  );
  expect(openLocation).toHaveBeenCalledWith(
    { session, ...declaration, javaSnapshot },
    undefined,
    expect.any(AbortSignal),
    expect.any(Function),
  );
});

it("編集中の本文を保持し、編集前に要求した解析の応答を表示しない", async () => {
  const response = deferred<typeof results>();
  const search = vi.fn().mockReturnValue(response.promise);
  const cancel = bridge(search);
  const openLocation = vi.fn<OpenEditorLocation>();
  render(file(openLocation));
  const { panel } = await inspect();
  const pane = editor.getEditors()[0];
  const model = pane?.getModel();
  if (!model) throw Error("Java エディターが開きませんでした。");
  act(() => {
    model.setValue(`${model.getValue()}// 作業中\n`);
  });
  expect(panel.isConnected).toBe(false);
  const requestId = search.mock.calls[0][2];
  expect(cancel).toHaveBeenCalledWith(session, requestId);
  await act(async () => response.resolve(results));
  expect(screen.queryByRole("region", { name: title })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: title }));
  const unsaved = screen.getByRole("region", { name: title });
  expect(
    within(unsaved).getByText("ファイルを保存してから型階層を開いてください。"),
  ).toBeTruthy();
  expect(model.getValue()).toContain("// 作業中");
  expect(search).toHaveBeenCalledTimes(1);
  expect(openLocation).not.toHaveBeenCalled();
});

it.each([
  ["sourceChanged", /表示中の本文と保存版が一致しません/u],
  ["no-type", /型宣言にカーソルを置いて/u],
  ["syntax", /Java の構文エラー/u],
  ["unverified", /型の関係を確認できませんでした/u],
  ["projectMissingDirectory", /src\/main\/java を確認できませんでした/u],
  ["outsideRoot", /src\/main\/java を確認できませんでした/u],
  ["incomplete", /Java をすべて読み取れませんでした/u],
  ["tooLarge", /ファイルが 512 KiB を超えています/u],
  ["projectTooLarge", /1,024 ファイルまたは 16 MiB/u],
  ["busy", /完了後に更新してください/u],
  ["cancelled", /解析を取り消しました/u],
  ["jdk", /起動環境に JDK 17 以降/u],
  ["timeout", /時間内に型階層を解析できませんでした/u],
  ["outputLimit", /解析結果が上限を超えた/u],
] as const)(
  "解析結果が %s のときに理由を表示し、宣言への移動を出さない",
  async (kind, message) => {
    bridge(vi.fn().mockResolvedValue({ kind }));
    const openLocation = vi.fn<OpenEditorLocation>();
    render(file(openLocation));
    const { controls } = await inspect();
    await controls.findByText(message);
    expect(controls.queryByRole("button", { name: /宣言を開く/u })).toBeNull();
    expect(openLocation).not.toHaveBeenCalled();
  },
);

it("解析要求を完了できないときは作業ツリーと起動環境の確認を案内する", async () => {
  bridge(vi.fn().mockRejectedValue(new Error("java")));
  render(file(vi.fn<OpenEditorLocation>()));
  const { controls } = await inspect();
  expect(
    await controls.findByText(/作業ツリーと JVM の起動環境を確認/u),
  ).toBeTruthy();
});

it("移動先の版を確認できない場合は更新するまで古い宣言への操作を止める", async () => {
  const search = vi.fn().mockResolvedValue(results);
  bridge(search);
  const openLocation = vi
    .fn<OpenEditorLocation>()
    .mockImplementationOnce(async (_location, _excerpt, _signal, report) => {
      report?.("解析後に Java ファイルが変わりました。");
      return false;
    })
    .mockResolvedValueOnce(true);
  render(file(openLocation));
  const { controls } = await inspect();
  const target = await controls.findByRole("button", {
    name: "example.Card の宣言を開く",
  });
  fireEvent.click(target);
  expect((await controls.findByRole("alert")).textContent).toContain(
    "解析後に Java ファイルが変わりました",
  );
  expect((target as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(target);
  expect(openLocation).toHaveBeenCalledTimes(1);
  fireEvent.click(controls.getByRole("button", { name: "更新" }));
  fireEvent.click(
    await controls.findByRole("button", { name: "example.Card の宣言を開く" }),
  );
  expect(openLocation).toHaveBeenCalledTimes(2);
});

it("JDK の親型を対象範囲外として表示し、宣言を開くボタンを出さない", async () => {
  const external = {
    ...results,
    partial: false,
    edges: [
      {
        kind: "external",
        child: 0,
        relation: "extends",
        name: "java.io.Serializable",
      },
    ],
  };
  bridge(vi.fn().mockResolvedValue(external));
  render(file(vi.fn<OpenEditorLocation>()));
  const { controls } = await inspect();
  await controls.findByText("java.io.Serializable");
  expect(controls.getByText("対象範囲外")).toBeTruthy();
  expect(
    controls.queryByRole("button", { name: /java\.io\.Serializable/u }),
  ).toBeNull();
});

it("直接の型が多い場合もページ送りで全件に到達できる", async () => {
  const names = Array.from(
    { length: 42 },
    (_, index) => `example.Card${index + 1}`,
  );
  const parents = Array.from(
    { length: 21 },
    (_, index) => `example.Port${index + 1}`,
  );
  const many = {
    ...results,
    partial: false,
    declarations: [
      results.declarations[0],
      ...names.map((name) => ({ ...declaration, name, type: "CLASS" })),
      ...parents.map((name) => ({ ...declaration, name, type: "INTERFACE" })),
    ],
    edges: [
      ...names.map((_, index) => ({
        kind: "link",
        child: index + 1,
        parent: 0,
        relation: "implements",
      })),
      ...parents.map((_, index) => ({
        kind: "link",
        child: 0,
        parent: names.length + index + 1,
        relation: "extends",
      })),
    ],
  };
  bridge(vi.fn().mockResolvedValue(many));
  render(file(vi.fn<OpenEditorLocation>()));
  const { controls } = await inspect();
  const list = within(
    await controls.findByRole("list", { name: "直接の子型" }),
  );
  const parentList = within(
    await controls.findByRole("list", { name: "直接の親型" }),
  );
  expect(parentList.getAllByRole("listitem")).toHaveLength(20);
  fireEvent.click(controls.getByRole("button", { name: "次の親型" }));
  expect(parentList.getAllByRole("listitem")).toHaveLength(1);
  expect(
    parentList.getByRole("button", { name: "example.Port21 を中心に表示" }),
  ).toBeTruthy();
  const next = controls.getByRole("button", { name: "次の子型" });
  const previous = controls.getByRole("button", { name: "前の子型" });
  expect(list.getAllByRole("listitem")).toHaveLength(20);
  expect(
    list.getByRole("button", { name: "example.Card1 を中心に表示" }),
  ).toBeTruthy();
  expect((previous as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(next);
  expect(list.getAllByRole("listitem")).toHaveLength(20);
  expect(
    list.getByRole("button", { name: "example.Card21 を中心に表示" }),
  ).toBeTruthy();
  fireEvent.click(next);
  expect(list.getAllByRole("listitem")).toHaveLength(2);
  expect(
    list.getByRole("button", { name: "example.Card42 を中心に表示" }),
  ).toBeTruthy();
  expect((next as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(previous);
  await list.findByRole("button", { name: "example.Card21 を中心に表示" });
  expect(parentList.getAllByRole("listitem")).toHaveLength(1);
  fireEvent.click(controls.getByRole("button", { name: "前の親型" }));
  expect(parentList.getAllByRole("listitem")).toHaveLength(20);
});

it("別ファイルの宣言を開けない場合、図を保って更新の案内を出す", async () => {
  bridge(vi.fn().mockResolvedValue(results));
  const openLocation = vi
    .fn<OpenEditorLocation>()
    .mockRejectedValue(new Error("unreadable"));
  render(file(openLocation));
  const { controls } = await inspect();
  fireEvent.click(
    await controls.findByRole("button", { name: "example.Card の宣言を開く" }),
  );
  expect((await controls.findByRole("alert")).textContent).toContain(
    "宣言を開けませんでした。型階層を更新",
  );
  expect(
    controls.getByRole("heading", { name: "interface example.Payment" }),
  ).toBeTruthy();
});

it("直接の関係がない型では中心と宣言への操作を表示する", async () => {
  bridge(vi.fn().mockResolvedValue({ ...results, partial: false, edges: [] }));
  render(file(vi.fn<OpenEditorLocation>()));
  const { controls } = await inspect();
  expect(
    await controls.findByText("表示できる直接の関係がありません。"),
  ).toBeTruthy();
  expect(
    controls.getByRole("button", { name: "example.Payment の宣言を開く" }),
  ).toBeTruthy();
});

it("宣言を開く応答を待つ間に閉じると移動要求を取り消す", async () => {
  bridge(vi.fn().mockResolvedValue(results));
  const reply = deferred<boolean>();
  const openLocation = vi
    .fn<OpenEditorLocation>()
    .mockReturnValue(reply.promise);
  render(file(openLocation));
  const { controls, opener, panel } = await inspect();
  fireEvent.click(
    await controls.findByRole("button", { name: "example.Card の宣言を開く" }),
  );
  const [, , signal, report] = openLocation.mock.calls[0];
  expect(signal.aborted).toBe(false);
  fireEvent.click(controls.getByRole("button", { name: "閉じる" }));
  expect(signal.aborted).toBe(true);
  await act(async () => {
    report?.("以前の要求で宣言を開けませんでした。");
    reply.resolve(false);
  });
  expect(panel.isConnected).toBe(false);
  expect(document.activeElement).toBe(opener);
});

it("ファイル操作からメソッド階層を開き、実装の宣言行と版を渡す", async () => {
  const searchTypes = vi.fn();
  const searchMethods = vi.fn().mockResolvedValue(methods);
  bridge(searchTypes, searchMethods);
  const openLocation = vi.fn<OpenEditorLocation>().mockResolvedValue(true);
  render(file(openLocation, session, methodSource));
  await screen.findByText("保存済み");
  act(() => editor.getEditors()[0]?.setPosition({ lineNumber: 2, column: 27 }));
  fireEvent.click(screen.getByRole("button", { name: methodTitle }));
  const controls = within(screen.getByRole("region", { name: methodTitle }));
  expect(searchMethods).toHaveBeenCalledWith(
    session,
    path,
    expect.any(String),
    methodSource,
    methodSource.indexOf("pay"),
  );
  expect(searchTypes).not.toHaveBeenCalled();
  fireEvent.click(
    await controls.findByRole("button", {
      name: "example.Card.pay() の宣言を開く",
    }),
  );
  expect(openLocation).toHaveBeenCalledWith(
    { session, ...declaration, javaSnapshot },
    undefined,
    expect.any(AbortSignal),
    expect.any(Function),
  );
});

it("継承する下位型とメソッドを宣言した型を分け、上位の宣言も辿れる", async () => {
  const inheritedType = {
    path: "orders/src/main/java/RewardCard.java",
    line: 3,
    column: 1,
    version,
    name: "example.RewardCard",
  };
  const ancestor = {
    path: "orders/src/main/java/Billable.java",
    line: 4,
    column: 3,
    version,
    name: "example.Billable",
    signature: "pay()",
    abstract: true,
  };
  bridge(
    vi.fn(),
    vi.fn().mockResolvedValue({
      ...methods,
      partial: true,
      ancestors: [ancestor],
      descendants: [
        ...methods.descendants,
        { type: inheritedType, status: "inherited", methods: [cardMethod] },
        {
          type: { ...inheritedType, name: "example.Cash" },
          status: "required",
          methods: [],
        },
        {
          type: { ...inheritedType, name: "example.Record" },
          status: "outsideScope",
          methods: [],
        },
        {
          type: { ...inheritedType, name: "example.Missing" },
          status: "unknown",
          methods: [],
        },
      ],
    }),
  );
  const openLocation = vi.fn<OpenEditorLocation>().mockResolvedValue(false);
  render(file(openLocation, session, methodSource));
  await screen.findByText("保存済み");
  fireEvent.click(screen.getByRole("button", { name: methodTitle }));
  const controls = within(screen.getByRole("region", { name: methodTitle }));
  expect(await controls.findByText(/一部を表示しています/u)).toBeTruthy();
  const ancestors = within(controls.getByRole("list", { name: "上位の宣言" }));
  const descending = within(controls.getByRole("list", { name: "下位型" }));
  const inherited = within(
    descending.getByRole("listitem", { name: "example.RewardCard" }),
  );
  expect(inherited.getByText("メソッドを継承")).toBeTruthy();
  expect(descending.getByText("実装元は検索範囲外です")).toBeTruthy();
  expect(descending.getByText("実装が必要")).toBeTruthy();
  expect(descending.getByText("関係を確認できません")).toBeTruthy();
  const assertLocation = async (button: HTMLElement, location: object) => {
    await act(async () => fireEvent.click(button));
    expect(openLocation).toHaveBeenLastCalledWith(
      { session, ...location, javaSnapshot },
      undefined,
      expect.any(AbortSignal),
      expect.any(Function),
    );
  };
  await assertLocation(
    ancestors.getByRole("button", {
      name: "example.Billable.pay() の宣言を開く",
    }),
    { path: ancestor.path, line: 4, column: 3, version },
  );
  await assertLocation(
    inherited.getByRole("button", {
      name: "example.RewardCard の型宣言を開く",
    }),
    { path: inheritedType.path, line: 3, column: 1, version },
  );
  await assertLocation(
    inherited.getByRole("button", { name: "example.Card.pay() の宣言を開く" }),
    declaration,
  );
});

it("カーソルがメソッド宣言ヘッダーにないときは更新する方法を案内する", async () => {
  const search = vi
    .fn()
    .mockResolvedValueOnce({ kind: "no-method" })
    .mockResolvedValueOnce(methods);
  bridge(vi.fn(), search);
  render(file(vi.fn<OpenEditorLocation>(), session, methodSource));
  await screen.findByText("保存済み");
  fireEvent.click(screen.getByRole("button", { name: methodTitle }));
  const controls = within(screen.getByRole("region", { name: methodTitle }));
  expect(
    await controls.findByText(
      "トップレベル型またはメンバー型にある static・private 以外のインスタンスメソッドの宣言ヘッダーにカーソルを置いて更新してください。",
    ),
  ).toBeTruthy();
  expect(controls.queryByRole("button", { name: /宣言を開く/u })).toBeNull();
  act(() => editor.getEditors()[0]?.setPosition({ lineNumber: 2, column: 27 }));
  fireEvent.click(controls.getByRole("button", { name: "更新" }));
  expect(
    await controls.findByRole("button", {
      name: "example.Payment.pay() の宣言を開く",
    }),
  ).toBeTruthy();
});

it("下位型が多い場合も最後まで辿れ、更新で関係がなくなったときは対象範囲を示す", async () => {
  const descendants = Array.from({ length: 42 }, (_, index) => ({
    type: { ...declaration, name: `example.Card${index + 1}` },
    status: "inherited",
    methods: [cardMethod],
  }));
  bridge(
    vi.fn(),
    vi
      .fn()
      .mockResolvedValueOnce({ ...methods, descendants })
      .mockResolvedValueOnce({ ...methods, descendants: [] }),
  );
  render(file(vi.fn<OpenEditorLocation>(), session, methodSource));
  await screen.findByText("保存済み");
  fireEvent.click(screen.getByRole("button", { name: methodTitle }));
  const controls = within(screen.getByRole("region", { name: methodTitle }));
  const list = within(await controls.findByRole("list", { name: "下位型" }));
  const first = "example.Card1";
  const last = "example.Card42";
  expect(list.getByRole("listitem", { name: first })).toBeTruthy();
  expect(list.queryByRole("listitem", { name: last })).toBeNull();
  const next = controls.getByRole("button", { name: "下位型の次のページ" });
  const previous = controls.getByRole("button", { name: "下位型の前のページ" });
  expect((previous as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(next);
  fireEvent.click(next);
  expect(list.getByRole("listitem", { name: last })).toBeTruthy();
  expect((next as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(previous);
  fireEvent.click(previous);
  expect(list.getByRole("listitem", { name: first })).toBeTruthy();

  fireEvent.click(controls.getByRole("button", { name: "更新" }));
  expect(
    await controls.findByText(
      "この調査範囲では、上位の宣言や下位型は見つかりませんでした。",
    ),
  ).toBeTruthy();
  expect(controls.queryByRole("list", { name: "下位型" })).toBeNull();
});

it("幅の狭いエディターでは階層をダイアログで開き、取消後に操作へ戻れる", async () => {
  const response = deferred<typeof methods>();
  const search = vi.fn().mockReturnValue(response.promise);
  const cancel = vi.fn();
  bridge(vi.fn(), search, cancel);
  const { container } = render(
    file(vi.fn<OpenEditorLocation>(), session, methodSource),
  );
  await screen.findByText("保存済み");
  const host = container.querySelector(".gc-host");
  if (!host) throw Error("Java エディターが開きませんでした。");
  Object.defineProperty(host, "clientWidth", { value: 140 });
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
  };

  const trigger = screen.getByRole("button", { name: methodTitle });
  trigger.focus();
  fireEvent.click(trigger);
  const dialog = screen.getByRole("dialog", { name: methodTitle });
  const panel = within(dialog).getByRole("region", { name: methodTitle });
  expect(document.activeElement).toBe(panel);
  fireEvent.keyDown(panel, { key: "Escape", isComposing: true });
  expect(dialog.isConnected).toBe(true);
  fireEvent.keyDown(panel, { key: "Escape" });
  await act(async () => response.resolve(methods));
  expect(cancel).toHaveBeenCalledWith(session, search.mock.calls[0][2]);
  expect(dialog.isConnected).toBe(false);
  expect(document.activeElement).toBe(trigger);
  expect(screen.queryByRole("region", { name: methodTitle })).toBeNull();

  search.mockResolvedValueOnce({ kind: "no-method" });
  fireEvent.click(trigger);
  const reopened = screen.getByRole("dialog", { name: methodTitle });
  expect(
    await within(reopened).findByText(
      "閉じてから、トップレベル型またはメンバー型にある static・private 以外のインスタンスメソッドの宣言ヘッダーにカーソルを置き、もう一度開いてください。",
    ),
  ).toBeTruthy();
  for (const [kind, hint] of [
    ["syntax", "閉じてから修正"],
    ["sourceChanged", "閉じてから変更を再読み込み"],
    ["unverified", "メソッドの関係を確認できませんでした"],
  ] as const) {
    search.mockResolvedValueOnce({ kind });
    fireEvent.click(within(reopened).getByRole("button", { name: "更新" }));
    expect(await within(reopened).findByText(new RegExp(hint))).toBeTruthy();
  }
  fireEvent(reopened, new Event("cancel", { cancelable: true }));
  await act(async () => {});
  expect(document.activeElement).toBe(trigger);
});

it("メソッド解析を取り消してから型階層へ切り替え、新しい結果とフォーカスを守る", async () => {
  const response = deferred<typeof methods>();
  const searchMethods = vi.fn().mockReturnValue(response.promise);
  const cancelMethods = vi.fn();
  const searchTypes = vi.fn().mockResolvedValue(results);
  const cancelTypes = bridge(searchTypes, searchMethods, cancelMethods);
  render(file(vi.fn<OpenEditorLocation>(), session, methodSource));
  await screen.findByText("保存済み");

  fireEvent.click(screen.getByRole("button", { name: methodTitle }));
  const typeOpener = screen.getByRole("button", { name: title });
  fireEvent.click(typeOpener);
  const typePanel = screen.getByRole("region", { name: title });
  expect(cancelMethods).toHaveBeenCalledWith(
    session,
    searchMethods.mock.calls[0][2],
  );
  expect(cancelTypes).not.toHaveBeenCalled();
  expect(searchTypes).not.toHaveBeenCalled();
  await act(async () => response.resolve(methods));
  await within(typePanel).findByRole("heading", {
    name: "interface example.Payment",
  });
  expect(screen.queryByRole("region", { name: methodTitle })).toBeNull();
  fireEvent.keyDown(typePanel, { key: "Escape" });
  expect(document.activeElement).toBe(typeOpener);
});

it("切替先の解析が待っている間に閉じると、先の要求が終了しても解析を始めない", async () => {
  const response = deferred<typeof results>();
  const searchTypes = vi.fn().mockReturnValue(response.promise);
  const searchMethods = vi.fn();
  bridge(searchTypes, searchMethods);
  render(file(vi.fn<OpenEditorLocation>(), session, methodSource));
  await inspect();

  fireEvent.click(screen.getByRole("button", { name: methodTitle }));
  const controls = within(screen.getByRole("region", { name: methodTitle }));
  fireEvent.click(controls.getByRole("button", { name: "閉じる" }));
  await act(async () => response.resolve(results));
  expect(searchMethods).not.toHaveBeenCalled();
  expect(screen.queryByRole("region", { name: methodTitle })).toBeNull();
});

it("解析の上限を超えた本文は送信せず、再度の操作で結果を閉じる", async () => {
  const search = vi.fn();
  bridge(vi.fn(), search);
  render(
    file(
      vi.fn<OpenEditorLocation>(),
      session,
      methodSource + " ".repeat(512 * 1024),
    ),
  );
  await screen.findByText("保存済み");
  const trigger = screen.getByRole("button", { name: methodTitle });
  fireEvent.click(trigger);
  expect(
    screen.getByRole("region", { name: methodTitle }).textContent,
  ).toContain("512");
  expect(search).not.toHaveBeenCalled();
  fireEvent.click(trigger);
  expect(screen.queryByRole("region", { name: methodTitle })).toBeNull();
});

it("メソッド解析と取消の両方が失敗しても切り替えた型階層を表示する", async () => {
  const pending = deferred<void>();
  const searchTypes = vi.fn().mockResolvedValue(results);
  const cancel = vi.fn().mockRejectedValue(Error("先に解析が終了しました"));
  bridge(
    searchTypes,
    vi.fn(async () => {
      await pending.promise;
      throw Error("解析を中止しました");
    }),
    cancel,
  );
  render(file(vi.fn<OpenEditorLocation>(), session, methodSource));
  await screen.findByText("保存済み");
  fireEvent.click(screen.getByRole("button", { name: methodTitle }));
  const { controls } = await inspect();
  expect(cancel).toHaveBeenCalledOnce();
  expect(searchTypes).not.toHaveBeenCalled();
  await act(async () => pending.resolve());
  expect(
    await controls.findByRole("heading", { name: "interface example.Payment" }),
  ).toBeTruthy();
  expect(searchTypes).toHaveBeenCalledOnce();
});
