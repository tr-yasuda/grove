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

function bridge(search: (...args: unknown[]) => unknown) {
  const cancel = vi.fn();
  vi.stubGlobal("grove", {
    invoke: async (operation: string, ...args: unknown[]) => {
      if (operation === "javaHierarchy") return search(...args);
      if (operation === "cancelJavaHierarchy") return cancel(...args);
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
