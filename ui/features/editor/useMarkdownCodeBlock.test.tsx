// @vitest-environment jsdom
import { planMarkdownCodeBlock } from "./markdownCodeBlock.ts";
import { trackLineBookmarks } from "./lineBookmarkTracker.ts";
import { useRef } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { editor, Selection } from "monaco-editor/editor/editor.api.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { useMarkdownCodeBlock } from "./useMarkdownCodeBlock.tsx";
import type { CodeBlockResult } from "./markdownCodeBlockRequest.ts";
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
  receive: undefined as
    | ((event: { data: CodeBlockResult }) => void)
    | undefined,
}));
vi.mock("./markdownCodeBlock.worker.ts?worker", () => ({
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
}: {
  pane: editor.IStandaloneCodeEditor;
  path: string;
}) {
  const editing = useRef(pane);
  const { action, panel } = useMarkdownCodeBlock(
    "session",
    path,
    true,
    editing,
  );
  return (
    <>
      {action}
      {panel}
    </>
  );
}
function open(selection = new Selection(3, 2, 4, 1), text = source) {
  const model = editor.createModel(text, "markdown");
  const host = document.createElement("div");
  document.body.append(host);
  const pane = editor.create(host, { model, minimap: { enabled: false } });
  pane.setSelection(selection);
  const view = render(<Controls pane={pane} path="draft.md" />);
  fireEvent.click(screen.getByRole("button", { name: "コードブロックを作成" }));
  return { model, pane, view };
}
const source = "# 準備\r\n\r\nalpha bravo charlie\r\n\r\n最後";
function preview() {
  const data = planMarkdownCodeBlock(port.send.mock.lastCall![0]);
  act(() => port.receive?.({ data }));
}
function create() {
  fireEvent.click(screen.getByRole("button", { name: "作成" }));
}
it("選択行を囲んで本文に戻り、一度で元に戻す", async () => {
  const { model, pane } = open();
  preview();
  fireEvent.change(screen.getByRole("textbox", { name: "言語（任意）" }), {
    target: { value: "ts" },
  });
  expect(screen.getByRole("button", { name: "作成" })).toHaveProperty(
    "disabled",
    true,
  );
  preview();
  create();
  expect(model.getValue()).toBe(
    "# 準備\r\n\r\n```ts\r\nalpha bravo charlie\r\n```\r\n\r\n最後",
  );
  expect(pane.getPosition()).toMatchObject({ lineNumber: 4, column: 1 });
  await model.undo();
  expect(model.getValue()).toBe(source);
});
it.each(["選択", "版", "IME", "読み取り専用", "複数選択"])(
  "%sが変わったら作成しない",
  (kind) => {
    const { pane, model } = open();
    preview();
    if (kind === "選択") pane.setPosition({ lineNumber: 1, column: 1 });
    if (kind === "版") {
      model.setValue(source);
      pane.setSelection(new Selection(3, 2, 4, 1));
    }
    if (kind === "IME")
      Object.defineProperty(pane, "inComposition", {
        value: true,
        configurable: true,
      });
    if (kind === "読み取り専用") pane.updateOptions({ readOnly: true });
    if (kind === "複数選択")
      pane.setSelections([
        new Selection(3, 2, 4, 1),
        new Selection(5, 1, 5, 1),
      ]);
    create();
    expect(model.getValue()).toBe(source);
    expect(screen.getByRole("alert").textContent).toContain("開き直");
  },
);
it("空白行だけを置き換える", () => {
  const { model } = open(new Selection(2, 2, 2, 2), "# 本文\n  \n");
  preview();
  create();
  expect(model.getValue()).toBe("# 本文\n```\n\n```\n");
});
it("行を囲んでも本文のブックマークを保持する", async () => {
  const { model } = open(new Selection(1, 1, 2, 6), "alpha\nbravo");
  const marks = trackLineBookmarks(model);
  try {
    marks.attach("a", 1);
    marks.attach("b", 2);
    preview();
    create();
    expect(await marks.snapshotForSave()).toEqual(
      new Map([
        ["a", 2],
        ["b", 3],
      ]),
    );
    await model.undo();
    expect(await marks.snapshotForSave()).toEqual(
      new Map([
        ["a", 1],
        ["b", 2],
      ]),
    );
  } finally {
    marks.dispose();
  }
});
it.each([
  ["\n文字", "", "文書直下"],
  ["\n", "<", "半角英数字"],
])("対象外と不正な言語を説明する %s", (text, language, why) => {
  open(new Selection(2, 1, 2, 1), text);
  if (language)
    fireEvent.change(screen.getByRole("textbox", { name: "言語（任意）" }), {
      target: { value: language },
    });
  preview();
  expect(screen.getByRole("alert").textContent).toContain(why);
  expect(screen.getByRole("button", { name: "作成" })).toHaveProperty(
    "disabled",
    true,
  );
});
it.each([
  ["最後の空行", "alpha\n", new Selection(2, 1, 2, 1)],
  ["空行の挿入", "alpha\n\n\n# 後続", new Selection(2, 1, 2, 1)],
  ["空行まで選択", "alpha\n\n\n# 後続", new Selection(1, 1, 3, 1)],
  ["空白だけの行", "alpha\n  \n\n# 後続", new Selection(2, 1, 2, 1)],
] as const)(
  "%sでもブックマークを本文に保持し、取り消しとやり直しで追跡する",
  async (_, text, selection) => {
    const { model } = open(selection, text);
    const marks = trackLineBookmarks(model);
    try {
      marks.attach("a", 2);
      preview();
      create();
      const positions = [marks.line("a")];
      await model.undo();
      positions.push(marks.line("a"));
      await model.redo();
      positions.push(marks.line("a"));
      expect(positions).toEqual([3, 2, 3]);
    } finally {
      marks.dispose();
    }
  },
);
it("作成を取り消して通常の改行に切り替えると、印は本文を追う", async () => {
  const { model, pane } = open(new Selection(3, 2, 4, 1));
  const marks = trackLineBookmarks(model);
  try {
    marks.attach("code", 3);
    preview();
    create();
    await model.undo();
    pane.setPosition({ lineNumber: 1, column: 1 });
    pane.trigger("keyboard", "type", { text: "\n" });
    expect(marks.line("code")).toBe(4);
    await model.undo();
    expect(model.getValue()).toBe(source);
    expect(marks.line("code")).toBe(3);
  } finally {
    marks.dispose();
  }
});
it("作成に失敗したら原稿を保ち、ダイアログに失敗を表示する", () => {
  const { model, pane } = open();
  preview();
  vi.spyOn(pane, "executeEdits").mockReturnValue(false);
  create();
  expect(screen.getByRole("alert").textContent).toContain(
    "作成できませんでした",
  );
  expect(model.getValue()).toBe(source);
});
