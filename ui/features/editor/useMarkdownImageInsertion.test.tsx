// @vitest-environment jsdom
import { deferred } from "../../../test/deferred.ts";
import { useRef } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { editor, Selection } from "monaco-editor/editor/editor.api.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { useMarkdownImageInsertion } from "./useMarkdownImageInsertion.tsx";
import type { ImageReply } from "./markdownInsertImage.worker.ts";

const dialogName = "Markdown 画像を挿入";
const dialog = () =>
  screen.getByRole<HTMLDialogElement>("dialog", { name: dialogName });
const alert = () => within(dialog()).getByRole("alert");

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
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const port = vi.hoisted(() => ({
  terminate: vi.fn(),
  send: vi.fn(),
  start: vi.fn(),
  receive: undefined as ((event: { data: unknown }) => void) | undefined,
}));
vi.mock("./markdownInsertImage.worker.ts?worker", () => ({
  default: class {
    constructor() {
      port.start();
    }
    terminate = port.terminate;
    postMessage = port.send;
    set onmessage(handler: typeof port.receive) {
      port.receive = handler;
    }
  },
}));
afterEach(() => {
  vi.clearAllMocks();
});
function Controls({
  pane,
  path,
  session = "session",
  files = ["img.png"],
}: {
  pane: editor.IStandaloneCodeEditor;
  path: string;
  session?: string;
  files?: string[];
}) {
  const editing = useRef(pane);
  const { action, panel } = useMarkdownImageInsertion(
    session,
    path,
    true,
    editing,
    files,
  );
  return (
    <>
      {action}
      {panel}
    </>
  );
}
function open(selection = new Selection(2, 3, 2, 1)) {
  const model = editor.createModel("A\r\n本文", "markdown");
  const host = document.createElement("div");
  document.body.append(host);
  const pane = editor.create(host, { model, minimap: { enabled: false } });
  pane.setSelection(selection);
  const view = render(<Controls pane={pane} path="draft.md" />);
  fireEvent.click(screen.getByRole("button", { name: dialogName }));
  return { model, pane, view };
}
const invoke = vi.fn();
const decode = vi.fn();
beforeEach(() => {
  invoke.mockResolvedValue("data:image/png;base64,AAAA");
  decode.mockResolvedValue(undefined);
  vi.stubGlobal("grove", { invoke });
  vi.stubGlobal(
    "Image",
    class {
      decode = decode;
    },
  );
});
function submit() {
  fireEvent.click(screen.getByRole("radio", { name: "img.png" }));
  fireEvent.click(screen.getByRole("button", { name: "挿入" }));
}
async function reply(
  data: ImageReply = { edit: { from: 3, to: 5, text: "![本文](img.png)" } },
) {
  await act(async () => {
    port.receive?.({ data });
  });
}
it("選択した文字を代替テキストに使い、実画像を確認してから一度の Undo で戻せる", async () => {
  const { model, pane } = open();
  submit();
  expect(port.send).toHaveBeenCalledExactlyOnceWith({
    documentPath: "draft.md",
    source: "A\r\n本文",
    start: 3,
    end: 5,
    imagePath: "img.png",
    alt: "本文",
    title: "",
  });
  expect(invoke).not.toHaveBeenCalled();
  await reply();
  expect(invoke).toHaveBeenCalledExactlyOnceWith("image", "session", "img.png");
  expect(decode).toHaveBeenCalledOnce();
  expect(model.getValue()).toBe("A\r\n![本文](img.png)");
  expect(pane.getPosition()).toMatchObject({ lineNumber: 2, column: 15 });
  await model.undo();
  expect(model.getValue()).toBe("A\r\n本文");
});
it.each(["構文", "消失", "外部", "別範囲", "改行"])(
  "%s の失敗では入力と原稿を保つ",
  async (change) => {
    const { model } = open();
    if (change === "消失") invoke.mockRejectedValueOnce(Error("missing"));
    if (change === "外部")
      invoke.mockResolvedValueOnce("https://example.invalid/x.png");
    submit();
    if (change === "構文") await reply({ issue: "structure" });
    else if (change === "別範囲")
      await reply({ edit: { from: 0, to: 5, text: "!" } });
    else if (change === "改行")
      await reply({ edit: { from: 3, to: 5, text: "!\n" } });
    else await reply();
    expect(alert().textContent).toBeTruthy();
    expect(screen.getByDisplayValue("本文")).toBeTruthy();
    expect(model.getValue()).toBe("A\r\n本文");
  },
);
it.each(["取消", "位置", "原稿", "ファイル", "作業先", "読取専用"])(
  "画像の取得中の%sで古い候補を反映しない",
  async (change) => {
    const { model, pane, view } = open();
    const pending = deferred<string>();
    invoke.mockReturnValueOnce(pending.promise);
    submit();
    await reply();
    if (change === "取消")
      fireEvent.click(screen.getByRole("button", { name: "キャンセル" }));
    if (change === "位置") pane.setPosition({ lineNumber: 1, column: 1 });
    if (change === "原稿") model.setValue("別の原稿");
    if (change === "ファイル")
      view.rerender(<Controls pane={pane} path="new.md" />);
    if (change === "作業先")
      view.rerender(<Controls pane={pane} path="draft.md" session="other" />);
    if (change === "読取専用") pane.updateOptions({ readOnly: true });
    await act(async () => {
      pending.resolve("data:image/png;base64,AAAA");
      await pending.promise;
    });
    expect(model.getValue()).toBe(change === "原稿" ? "別の原稿" : "A\r\n本文");
    const closed =
      change === "取消" || change === "ファイル" || change === "作業先";
    const notice = screen.queryByText(
      "原稿か選択範囲が変わりました。開き直してください。",
    );
    expect(Boolean(screen.queryByRole("dialog", { name: dialogName }))).toBe(
      !closed,
    );
    expect(notice?.getAttribute("role")).toBe(closed ? undefined : "alert");
  },
);
it("複数行選択は原稿を変更しない", () => {
  open(new Selection(1, 1, 2, 2));
  expect(alert().textContent).toContain("1行の文字を選択してください");
  expect(port.start).not.toHaveBeenCalled();
});
it("応答がないときは解析を中断し再試行できる", async () => {
  vi.useFakeTimers();
  const { model } = open();
  submit();
  act(() => vi.advanceTimersByTime(10000));
  expect(port.terminate).toHaveBeenCalledOnce();
  expect(alert().textContent).toContain("タイムアウト");
  expect(model.getValue()).toBe("A\r\n本文");

  fireEvent.click(within(dialog()).getByRole("button", { name: "挿入" }));
  await reply();
  expect(model.getValue()).toBe("A\r\n![本文](img.png)");
});
it.each([
  { condition: "応答なし", data: null },
  {
    condition: "終了位置の不一致",
    data: { edit: { from: 3, to: 4, text: "!" } },
  },
  { condition: "編集情報なし", data: {} },
  {
    condition: "挿入文字列の型違い",
    data: { edit: { from: 3, to: 5, text: 42 } },
  },
])(
  "不正な解析結果（$condition）を受け取ったら直ちに再試行できる",
  async ({ data }) => {
    const { model } = open();
    submit();
    await act(async () => {
      port.receive?.({ data });
    });
    expect(alert().textContent).toContain("位置を確認できませんでした");
    expect(model.getValue()).toBe("A\r\n本文");
    expect(invoke).not.toHaveBeenCalled();

    fireEvent.click(within(dialog()).getByRole("button", { name: "挿入" }));
    await reply();
    expect(model.getValue()).toBe("A\r\n![本文](img.png)");
  },
);
it("解析を開始できないときに原稿を保ち、再試行できる", async () => {
  const { model } = open();
  port.start.mockImplementationOnce(() => {
    throw Error("Worker unavailable");
  });
  submit();
  expect(alert().textContent).toContain("位置を確認できませんでした");
  expect(model.getValue()).toBe("A\r\n本文");
  expect(invoke).not.toHaveBeenCalled();

  fireEvent.click(within(dialog()).getByRole("button", { name: "挿入" }));
  await reply();
  expect(model.getValue()).toBe("A\r\n![本文](img.png)");
});
it("画像の読み込みに失敗しても編集した代替テキストとタイトルのまま再試行できる", async () => {
  const { model } = open();
  const form = within(dialog());
  const alt = form.getByRole<HTMLInputElement>("textbox", {
    name: "代替テキスト",
  });
  const title = form.getByRole<HTMLInputElement>("textbox", {
    name: "タイトル（任意）",
  });
  fireEvent.change(alt, { target: { value: "構成図" } });
  fireEvent.change(title, { target: { value: "参考" } });
  decode.mockRejectedValueOnce(Error("decode"));
  submit();
  const edit = { from: 3, to: 5, text: '![構成図](img.png "参考")' };
  await reply({ edit });
  expect(alert().textContent).toContain("画像を読み込めませんでした");
  expect(document.activeElement).toBe(alert());
  expect(model.getValue()).toBe("A\r\n本文");
  expect(alt.value).toBe("構成図");
  expect(title.value).toBe("参考");

  fireEvent.click(form.getByRole("button", { name: "挿入" }));
  expect(port.send).toHaveBeenNthCalledWith(2, {
    documentPath: "draft.md",
    source: "A\r\n本文",
    start: 3,
    end: 5,
    imagePath: "img.png",
    alt: "構成図",
    title: "参考",
  });
  await reply({ edit });
  expect(model.getValue()).toBe('A\r\n![構成図](img.png "参考")');
  expect(screen.queryByRole("dialog", { name: dialogName })).toBeNull();
});
it("画像の読み込み中に Escape で閉じて開き直すと、新しい挿入だけが反映される", async () => {
  const { model, pane } = open();
  const firstDecode = deferred<void>();
  decode.mockReturnValueOnce(firstDecode.promise);
  submit();
  await reply();
  expect(decode).toHaveBeenCalledOnce();

  fireEvent(dialog(), new Event("cancel", { cancelable: true }));
  expect(screen.queryByRole("dialog", { name: dialogName })).toBeNull();
  expect(pane.hasTextFocus()).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: dialogName }));
  fireEvent.change(
    within(dialog()).getByRole("textbox", { name: "代替テキスト" }),
    { target: { value: "別の説明" } },
  );
  submit();

  await act(async () => {
    firstDecode.resolve();
    await firstDecode.promise;
  });
  expect(model.getValue()).toBe("A\r\n本文");
  expect(dialog().open).toBe(true);
  await reply({ edit: { from: 3, to: 5, text: "![別の説明](img.png)" } });
  expect(model.getValue()).toBe("A\r\n![別の説明](img.png)");
});
it("デコード中に同じ本文の別モデルへ切り替えてもどちらの原稿も変更しない", async () => {
  const { model, pane } = open();
  const pending = deferred<void>();
  decode.mockReturnValueOnce(pending.promise);
  submit();
  await reply();
  expect(decode).toHaveBeenCalledOnce();

  const replacement = editor.createModel("A\r\n本文", "markdown");
  pane.setModel(replacement);
  pane.setSelection(new Selection(2, 3, 2, 1));
  await act(async () => {
    pending.resolve();
    await pending.promise;
  });
  expect(alert().textContent).toContain("開き直してください");
  expect(model.getValue()).toBe("A\r\n本文");
  expect(replacement.getValue()).toBe("A\r\n本文");
});
it("エディターの IME 変換中はダイアログを開かず、挿入処理の完了時も原稿を保つ", async () => {
  const { model, pane } = open();
  fireEvent.click(within(dialog()).getByRole("button", { name: "キャンセル" }));
  const editorInput = screen.getByRole("textbox", { name: "Editor content" });
  fireEvent.compositionStart(editorInput);
  expect(pane.inComposition).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: dialogName }));
  expect(screen.queryByRole("dialog", { name: dialogName })).toBeNull();
  expect(port.start).not.toHaveBeenCalled();
  fireEvent.compositionEnd(editorInput);

  fireEvent.click(screen.getByRole("button", { name: dialogName }));
  const pending = deferred<void>();
  decode.mockReturnValueOnce(pending.promise);
  submit();
  await reply();
  expect(decode).toHaveBeenCalledOnce();
  pane.getDomNode()?.setAttribute("data-editor-composing", "");
  await act(async () => {
    pending.resolve();
    await pending.promise;
  });
  expect(alert().textContent).toContain("開き直してください");
  expect(model.getValue()).toBe("A\r\n本文");
});

it.each([
  ["limit", "文書または表"],
  ["alt", "代替テキスト"],
  ["title", "タイトル"],
  ["path", "ほかの画像"],
])("挿入できない原因 %s に応じて修正箇所を示す", async (issue, advice) => {
  const { model } = open();
  submit();
  await reply({ issue });
  expect(alert().textContent).toContain(advice);
  expect(invoke).not.toHaveBeenCalled();
  expect(model.getValue()).toBe("A\r\n本文");
});
it("解析中に位置が変わったら画像を読み込む前に中断する", async () => {
  const { pane, model } = open();
  submit();
  pane.setPosition({ lineNumber: 1, column: 1 });
  await reply();
  expect(alert().textContent).toContain("開き直してください");
  expect(invoke).not.toHaveBeenCalled();
  expect(model.getValue()).toBe("A\r\n本文");
});
it("選び直した位置に開いたままのダイアログから挿入できない", () => {
  const { pane, model } = open();
  pane.setPosition({ lineNumber: 1, column: 1 });
  submit();
  expect(alert().textContent).toContain("開き直してください");
  expect(port.send).not.toHaveBeenCalled();
  expect(model.getValue()).toBe("A\r\n本文");
});

it("同じ位置に選択を戻しても下書きの版が異なれば古い編集を重ねない", async () => {
  const { model, pane } = open();
  submit();
  model.setValue("B\r\n原稿");
  pane.setSelection(new Selection(2, 3, 2, 1));
  await reply();
  expect(model.getValue()).toBe("B\r\n原稿");
  expect(alert().textContent).toContain("開き直してください");
  expect(invoke).not.toHaveBeenCalled();
});

it("読み込み中に候補の画像が作業ツリーから消えたら古い結果を破棄する", async () => {
  const { model, pane, view } = open();
  const pending = deferred<void>();
  decode.mockReturnValueOnce(pending.promise);
  submit();
  await reply();
  expect(decode).toHaveBeenCalledOnce();
  view.rerender(<Controls pane={pane} path="draft.md" files={["new.png"]} />);
  await act(async () => {
    pending.resolve();
    await pending.promise;
  });
  expect(model.getValue()).toBe("A\r\n本文");
  expect(alert().textContent).toContain("画像");
  expect(screen.getByDisplayValue("本文")).toBeTruthy();
  expect(screen.getByRole("radio", { name: "new.png" })).toBeTruthy();
});
