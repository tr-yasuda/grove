// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { editor, Selection } from "monaco-editor/editor/editor.api.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { XmlRefactoring } from "./XmlRefactoring.tsx";
import type { XmlEditRequest, XmlEditResult } from "./xmlEditRequest.ts";
import { analyzeXmlEdit } from "./xmlEditPlan.ts";

const workers: MockWorker[] = [];

class MockWorker {
  onmessage?: (event: MessageEvent<XmlEditResult>) => void;
  onerror?: () => void;
  onmessageerror?: () => void;
  postMessage = vi.fn<(request: XmlEditRequest) => void>();
  terminate = vi.fn();

  constructor() {
    workers.push(this);
  }

  respond() {
    const request = this.postMessage.mock.lastCall?.[0];
    if (!request) throw Error("XML の解析要求がありません。");
    act(() =>
      this.onmessage?.(
        new MessageEvent("message", { data: analyzeXmlEdit(request) }),
      ),
    );
  }
}

vi.mock("./xmlEdit.worker.ts?worker", () => ({
  default: class {
    constructor() {
      return new MockWorker();
    }
  },
}));

const source =
  '<root>\n  <item state=\'open\' mode="a"/>\n  <item state="open"/>\n</root>';
const title = "XML 属性を編集";
const preview = "XML 属性の変更を確認";
const action = () => screen.getByRole("button", { name: title });
const dialog = () => within(screen.getByRole("dialog", { name: title }));
const value = () => dialog().getByRole("textbox", { name: "新しい値" });
const review = () => dialog().getByRole("button", { name: "プレビュー" });

beforeEach(() => {
  stubMonacoEnvironment();
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});

afterEach(() => {
  cleanup();
  for (const pane of editor.getEditors()) pane.dispose();
  for (const model of editor.getModels()) model.dispose();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  document.body.replaceChildren();
  workers.length = 0;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function open(
  sourceText = source,
  mode: "attributes" | "child" | "wrap" | "unwrap" = "attributes",
) {
  const model = editor.createModel(sourceText, "xml");
  const host = document.createElement("div");
  document.body.append(host);
  const pane = editor.create(host, { model, minimap: { enabled: false } });
  const editorRef = { current: pane };
  pane.setSelection(new Selection(2, 4, 2, 4));
  const renderView = (diskText = sourceText, available = true) => (
    <XmlRefactoring
      mode={mode}
      path="catalog.xml"
      available={available}
      diskText={diskText}
      editorRef={editorRef}
    />
  );
  const view = render(renderView());
  return { ...view, host, model, pane, renderView };
}

function worker() {
  const current = workers.at(-1);
  if (!current) throw Error("XML の解析 Worker がありません。");
  return current;
}

async function previewEdits() {
  fireEvent.click(review());
  worker().respond();
  const dialog = await screen.findByRole("dialog", { name: preview });
  const apply = within(dialog).getByRole<HTMLButtonElement>("button", {
    name: "適用",
  });
  await waitFor(() => expect(apply.disabled).toBe(false));
  return apply;
}

it("選んだ属性名の値だけを差分で確認して適用する", async () => {
  const { model } = open();
  fireEvent.click(action());
  worker().respond();
  fireEvent.change(dialog().getByRole("combobox", { name: "属性名" }), {
    target: { value: "mode" },
  });
  expect(value()).toHaveProperty("value", "a");
  fireEvent.change(value(), { target: { value: '"<&' } });
  expect(model.getValue()).toBe(source);
  fireEvent.click(await previewEdits());
  expect(model.getValue()).toBe(
    '<root>\n  <item state=\'open\' mode="&quot;&lt;&amp;"/>\n  <item state="open"/>\n</root>',
  );
});

it("既存の属性がある兄弟を飛ばし、欠けている属性だけ追加する", async () => {
  const { model } = open();
  fireEvent.click(action());
  worker().respond();
  fireEvent.change(dialog().getByRole("combobox", { name: "操作" }), {
    target: { value: "add" },
  });
  const attribute = dialog().getByRole("textbox", { name: "属性名" });
  fireEvent.change(attribute, { target: { value: "bad:name" } });
  fireEvent.click(review());
  worker().respond();
  expect(dialog().getByRole("alert").textContent).toContain("接頭辞");
  fireEvent.change(attribute, { target: { value: "mode" } });
  fireEvent.change(value(), { target: { value: "b" } });
  fireEvent.click(
    dialog().getByRole("checkbox", { name: "同じ親の同名要素にも適用" }),
  );
  fireEvent.click(await previewEdits());
  expect(model.getValue()).toBe(
    '<root>\n  <item state=\'open\' mode="a"/>\n  <item state="open" mode="b"/>\n</root>',
  );
});

it("削除で同じ属性値を持つ兄弟だけを選び、キャンセルすると本文を保つ", async () => {
  const { model } = open();
  fireEvent.click(action());
  worker().respond();
  fireEvent.change(dialog().getByRole("combobox", { name: "操作" }), {
    target: { value: "remove" },
  });
  fireEvent.click(
    dialog().getByRole("checkbox", { name: "同じ親の同名要素にも適用" }),
  );
  expect(dialog().queryByRole("textbox", { name: "新しい値" })).toBeNull();
  await previewEdits();
  const difference = within(screen.getByRole("dialog", { name: preview }));
  expect(difference.getByText("変更する要素 2 件")).toBeDefined();
  fireEvent.click(difference.getByRole("button", { name: "キャンセル" }));
  expect(model.getValue()).toBe(source);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it.each([
  "本文",
  "カーソル",
  "IME",
  "読み取り専用",
  "保存済み本文",
  "作業先",
  "利用状態",
])("プレビュー後に %s が変わると適用を拒否する", async (condition) => {
  const { host, model, pane, rerender, renderView } = open();
  fireEvent.click(action());
  worker().respond();
  fireEvent.change(value(), { target: { value: "ready" } });
  const apply = await previewEdits();
  if (condition === "本文") model.setValue(source + "\n");
  if (condition === "カーソル") pane.setSelection(new Selection(3, 4, 3, 4));
  if (condition === "IME") host.setAttribute("data-editor-composing", "");
  if (condition === "読み取り専用") pane.updateOptions({ readOnly: true });
  if (condition === "保存済み本文") rerender(renderView(source + "\n"));
  if (condition === "作業先") pane.setModel(editor.createModel(source, "xml"));
  if (condition === "利用状態") rerender(renderView(source, false));
  fireEvent.click(apply);
  expect(dialog().getByRole("alert").textContent).toContain("閉じてからやり直");
  expect(model.getValue()).toBe(condition === "本文" ? source + "\n" : source);
  expect(pane.getModel()?.getValue()).toBe(model.getValue());
  host.remove();
});

it("入力の IME 変換中にフォームを送っても差分を計算しない", () => {
  open();
  fireEvent.click(action());
  worker().respond();
  const field = value();
  const form = field.closest("form");
  if (!form) throw Error("属性を編集するフォームがありません。");
  fireEvent.compositionStart(field);
  expect(fireEvent.keyDown(field, { key: "Enter", keyCode: 229 })).toBe(false);
  fireEvent.change(field, { target: { value: "処理中" } });
  fireEvent.submit(form);
  expect(workers).toHaveLength(1);
  fireEvent.compositionEnd(field);
  fireEvent.submit(form);
  expect(workers).toHaveLength(2);
  expect(worker().postMessage).toHaveBeenCalledWith(
    expect.objectContaining({
      edit: expect.objectContaining({ value: "処理中" }),
    }),
  );
});

it("カーソルが移った後に解析結果が返っても、古い要素は編集できない", () => {
  const { pane } = open();
  fireEvent.click(action());
  pane.setSelection(new Selection(3, 4, 3, 4));
  worker().respond();
  expect(dialog().getByRole("alert").textContent).toContain(
    "カーソルが変わりました",
  );
  expect(dialog().queryByRole("button", { name: "プレビュー" })).toBeNull();
});

it("利用できる時間を越えた解析を終了し、古い結果を表示しない", () => {
  open();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  fireEvent.click(action());
  const pending = worker();
  act(() => vi.advanceTimersByTime(2_000));
  expect(pending.terminate).toHaveBeenCalledOnce();
  expect(dialog().getByRole("alert").textContent).toContain(
    "時間内に完了しません",
  );
  pending.respond();
  expect(dialog().queryByRole("button", { name: "プレビュー" })).toBeNull();
});

it("エディターを閉じると進行中の Worker を終了する", () => {
  const { unmount } = open();
  fireEvent.click(action());
  const pending = worker();
  unmount();
  expect(pending.terminate).toHaveBeenCalledOnce();
  pending.respond();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("実体参照で指定された CR を含む属性値を編集しても、CR を保つ", async () => {
  const { model } = open('<root>\n  <item text="path\\to&#13;two"/>\n</root>');
  fireEvent.click(action());
  worker().respond();
  const field = value() as HTMLTextAreaElement;
  fireEvent.change(field, { target: { value: field.value + "!" } });
  fireEvent.click(await previewEdits());
  expect(model.getValue()).toBe(
    '<root>\n  <item text="path\\to&#13;two!"/>\n</root>',
  );
});

it("複数カーソルでは解析を開始せず、単一カーソルに戻すと操作を開ける", () => {
  const { pane } = open();
  pane.setSelections([new Selection(2, 4, 2, 4), new Selection(3, 4, 3, 4)]);
  fireEvent.click(action());
  expect(dialog().getByRole("alert").textContent).toContain("単一のカーソル");
  expect(workers).toHaveLength(0);
  fireEvent.click(dialog().getByRole("button", { name: "エディターに戻る" }));
  pane.setSelection(new Selection(2, 4, 2, 4));
  fireEvent.click(action());
  worker().respond();
  expect(dialog().getByRole("combobox", { name: "属性名" })).toBeDefined();
});

it("属性がない要素では追加を開き、名前を入力するまでプレビューできない", async () => {
  const { model } = open("<root>\n  <item/>\n</root>");
  fireEvent.click(action());
  worker().respond();
  expect(dialog().getByRole("combobox", { name: "操作" })).toHaveProperty(
    "value",
    "add",
  );
  expect(review()).toHaveProperty("disabled", true);
  fireEvent.change(dialog().getByRole("textbox", { name: "属性名" }), {
    target: { value: "empty" },
  });
  fireEvent.click(await previewEdits());
  expect(model.getValue()).toBe('<root>\n  <item empty=""/>\n</root>');
});

it("解析 Worker が失敗したら終了し、同じ下書きからやり直せる", () => {
  open();
  fireEvent.click(action());
  const pending = worker();
  act(() => pending.onerror?.());
  expect(pending.terminate).toHaveBeenCalledOnce();
  expect(dialog().getByRole("alert").textContent).toContain("もう一度試");
  fireEvent.click(dialog().getByRole("button", { name: "エディターに戻る" }));
  fireEvent.click(action());
  worker().respond();
  expect(dialog().getByRole("combobox", { name: "属性名" })).toBeDefined();
});

it("カーソルのある下書きが大きすぎる場合は Worker を立ち上げない", () => {
  open("<root>\n  " + "a".repeat(262_144) + "\n</root>");
  fireEvent.click(action());
  expect(dialog().getByRole("alert").textContent).toContain("262,144");
  expect(workers).toHaveLength(0);
});

it("ファイルを開いた時点で BOM が2個あると、本文の解析を始めない", () => {
  const { model } = open("\uFEFF\uFEFF" + source);
  expect(model.getValue()).toBe("\uFEFF" + source);
  expect(model.getValue(undefined, true)).toBe("\uFEFF\uFEFF" + source);
  fireEvent.click(action());
  expect(dialog().getByRole("alert").textContent).toContain(
    "XML として解析できません",
  );
  expect(workers).toHaveLength(0);
});

it("子要素を追加する前に対象を確認し、適用するまで本文を変えない", async () => {
  const { model } = open(source, "child");
  const title = "XML の子要素を追加";
  fireEvent.click(screen.getByRole("button", { name: title }));
  worker().respond();
  const form = within(screen.getByRole("dialog", { name: title }));
  fireEvent.change(form.getByRole("textbox", { name: "子要素名" }), {
    target: { value: "price" },
  });
  fireEvent.click(form.getByRole("button", { name: "プレビュー" }));
  worker().respond();
  const changes = await screen.findByRole("dialog", {
    name: "子要素の追加を確認",
  });
  expect(model.getValue()).toBe(source);
  const apply = within(changes).getByRole<HTMLButtonElement>("button", {
    name: "適用",
  });
  await waitFor(() => expect(apply.disabled).toBe(false));
  fireEvent.click(apply);
  expect(model.getValue()).toBe(source.replace("/>", "><price/></item>"));
});

it("同名の子を除外した数を示し、プレビュー後に本文が変わると追加しない", async () => {
  const draft = "<root>\n  <item><price/></item>\n  <item/>\n</root>";
  const { model } = open(draft, "child");
  const title = "XML の子要素を追加";
  fireEvent.click(screen.getByRole("button", { name: title }));
  worker().respond();
  const form = within(screen.getByRole("dialog", { name: title }));
  const name = form.getByRole("textbox", { name: "子要素名" });
  const submit = form.getByRole("button", { name: "プレビュー" });
  fireEvent.change(name, { target: { value: "unbound:price" } });
  fireEvent.click(submit);
  worker().respond();
  expect(form.getByRole("alert").textContent).toContain("接頭辞");
  fireEvent.change(name, { target: { value: "price" } });
  fireEvent.click(submit);
  worker().respond();
  expect(form.getByRole("alert").textContent).toContain("同名の子要素");
  fireEvent.click(
    form.getByRole("checkbox", { name: "同じ親の同名要素にも適用" }),
  );
  fireEvent.click(submit);
  worker().respond();
  const preview = within(
    await screen.findByRole("dialog", { name: "子要素の追加を確認" }),
  );
  expect(
    preview.getByText("同名の子要素があるため除外した要素 1 件"),
  ).toBeTruthy();
  const apply = preview.getByRole<HTMLButtonElement>("button", {
    name: "適用",
  });
  await waitFor(() => expect(apply.disabled).toBe(false));
  model.setValue(draft + "\n");
  fireEvent.click(apply);
  expect(screen.getByRole("dialog", { name: title }).textContent).toContain(
    "閉じてからやり直",
  );
  expect(model.getValue()).toBe(draft + "\n");
});
it("隣接する同名要素を個別に囲むときは挿入箇所ではなく要素数を示す", async () => {
  const text = "<root>\n  <item/><item/>\n</root>";
  const { model } = open(text, "wrap");
  fireEvent.click(screen.getByRole("button", { name: "XML 要素を囲む" }));
  worker().respond();
  const form = within(screen.getByRole("dialog", { name: "XML 要素を囲む" }));
  fireEvent.change(form.getByRole("textbox", { name: "囲む要素名" }), {
    target: { value: "group" },
  });
  fireEvent.click(
    form.getByRole("checkbox", { name: "同名の兄弟もそれぞれ囲む" }),
  );
  fireEvent.click(form.getByRole("button", { name: "プレビュー" }));
  worker().respond();
  const changes = within(
    await screen.findByRole("dialog", { name: "XML の囲みを確認" }),
  );
  expect(changes.getByText("変更する要素 2 件")).toBeDefined();
  const apply = changes.getByRole<HTMLButtonElement>("button", {
    name: "適用",
  });
  await waitFor(() => expect(apply.disabled).toBe(false));
  fireEvent.click(apply);
  expect(model.getValue()).toBe(
    "<root>\n  <group><item/></group><group><item/></group>\n</root>",
  );
  await model.undo();
  expect(model.getValue()).toBe(text);
});

it("タグを外す範囲を初期の1件からファイル全体に広げ、消える属性と空要素を適用前に確認できる", async () => {
  const original = "<i>\n  <i id='a'>x<i/></i><i>y</i></i>";
  const { model } = open(original, "unwrap");
  fireEvent.click(screen.getByRole("button", { name: "XML タグを外す" }));
  worker().respond();
  expect(
    screen.getByRole<HTMLInputElement>("radio", { name: /この要素/ }).checked,
  ).toBe(true);
  expect(screen.getByRole("radio", { name: /同名の兄弟.*2/ })).toBeTruthy();
  fireEvent.click(
    screen.getByRole("radio", { name: /ファイル内の同名要素.*3/ }),
  );
  fireEvent.click(screen.getByRole("button", { name: "プレビュー" }));
  worker().respond();
  const apply = await screen.findByRole<HTMLButtonElement>("button", {
    name: "適用",
  });
  await waitFor(() => expect(apply.disabled).toBe(false));
  expect(screen.getByText(/変更する要素 3 件/)).toBeTruthy();
  expect(screen.getByText(/削除する属性・名前空間宣言 1 件/)).toBeTruthy();
  expect(screen.getByText(/空の要素 1 件/)).toBeTruthy();
  expect(screen.getByText(/ルート要素は残します/)).toBeTruthy();
  expect(model.getValue()).toBe(original);
  fireEvent.click(apply);
  expect(model.getValue()).toBe("<i>\n  xy</i>");
  await model.undo();
  expect(model.getValue()).toBe(original);
});

it("継承される設定が消える行を示し、範囲を狭めると安全なタグだけを外せる", async () => {
  const source = "<r>\n  <i>a</i>\n  <i xml:lang='ja'>b</i>\n</r>";
  const { model } = open(source, "unwrap");
  fireEvent.click(screen.getByRole("button", { name: "XML タグを外す" }));
  worker().respond();
  expect(screen.queryByRole("radio", { name: /ファイル内/ })).toBeNull();
  fireEvent.click(screen.getByRole("radio", { name: /同名の兄弟/ }));
  const submit = screen.getByRole("button", { name: "プレビュー" });
  fireEvent.click(submit);
  worker().respond();
  expect(
    within(screen.getByRole("dialog")).getByRole("alert").textContent,
  ).toContain("3 行目");
  expect(model.getValue()).toBe(source);
  fireEvent.click(screen.getByRole("radio", { name: /この要素/ }));
  expect(within(screen.getByRole("dialog")).queryByRole("alert")).toBeNull();
  fireEvent.click(submit);
  worker().respond();
  const apply = await screen.findByRole<HTMLButtonElement>("button", {
    name: "適用",
  });
  await waitFor(() => expect(apply.disabled).toBe(false));
  expect(screen.queryByText(/削除する属性/)).toBeNull();
  fireEvent.click(apply);
  expect(model.getValue()).toBe("<r>\n  a\n  <i xml:lang='ja'>b</i>\n</r>");
});

it("タグをまとめて外すと禁則文字列になる場合は、変更せず範囲を狭めるよう案内する", () => {
  const before = "<r>\n  ]<w/>]<w/>></r>";
  const { model } = open(before, "unwrap");
  fireEvent.click(screen.getByRole("button", { name: "XML タグを外す" }));
  worker().respond();
  fireEvent.click(screen.getByRole("radio", { name: /同名の兄弟/ }));
  fireEvent.click(screen.getByRole("button", { name: "プレビュー" }));
  worker().respond();
  expect(
    within(screen.getByRole("dialog")).getByRole("alert").textContent,
  ).toContain("対象を絞る");
  expect(model.getValue()).toBe(before);
});
