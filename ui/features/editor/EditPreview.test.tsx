// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { editor } from "monaco-editor/editor/editor.api.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { EditPreview } from "./EditPreview.tsx";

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
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function renderPreview(
  before: string,
  after: string,
  plannedEdits?: editor.IIdentifiedSingleEditOperation[],
) {
  const apply =
    vi.fn<(edits: editor.IIdentifiedSingleEditOperation[]) => void>();
  const close = vi.fn();
  const view = render(
    <EditPreview
      title="整形の差分"
      beforeLabel="整形前"
      afterLabel="整形後"
      plannedEdits={plannedEdits}
      editableSource={before}
      editableReplacement={after}
      language="plaintext"
      path="invoice.txt"
      apply={apply}
      close={close}
    />,
  );
  return {
    ...view,
    apply,
    close,
    confirm: screen.getByRole<HTMLButtonElement>("button", { name: "適用" }),
  };
}

it("差分を計算中は適用できず、確認できた本文全体の変更だけを渡す", async () => {
  const { apply, confirm } = renderPreview("total=2\n", "total = 2\n");
  expect(confirm.disabled).toBe(true);
  expect(screen.getByText("差分を計算中…")).toBeDefined();
  fireEvent.click(confirm);
  expect(apply).not.toHaveBeenCalled();

  await waitFor(() => expect(confirm.disabled).toBe(false));
  fireEvent.click(confirm);
  const current = editor.createModel("total=2\n");
  try {
    expect(apply).toHaveBeenCalledOnce();
    current.applyEdits(apply.mock.lastCall?.[0] ?? []);
    expect(current.getValue()).toBe("total = 2\n");
  } finally {
    current.dispose();
  }
});

it.each(["時間切れの差分", "全体を表さない差分", "計算結果を取得できない差分"])(
  "%s で表示できた一部の変更だけを適用することはできない",
  async (failure) => {
    const createDiffEditor = editor.createDiffEditor;
    vi.spyOn(editor, "createDiffEditor").mockImplementation((...args) => {
      const diff = createDiffEditor(...args);
      if (failure === "時間切れの差分") {
        const monacoDiff = diff as typeof diff & {
          getDiffComputationResult(): unknown;
        };
        vi.spyOn(monacoDiff, "getDiffComputationResult").mockReturnValue({
          changes: [],
          moves: [],
          identical: false,
          quitEarly: true,
        });
      } else if (failure === "計算結果を取得できない差分") {
        Object.defineProperty(diff, "getDiffComputationResult", {
          value: undefined,
        });
      } else {
        const changes = diff.getLineChanges.bind(diff);
        vi.spyOn(diff, "getLineChanges").mockImplementation(
          () => changes() && [],
        );
      }
      return diff;
    });
    const { confirm, apply, close } = renderPreview("total=2\n", "total = 2\n");
    expect(
      await screen.findByText("差分全体を表示できませんでした。"),
    ).toBeDefined();
    expect(confirm.disabled).toBe(true);
    fireEvent.click(confirm);
    expect(apply).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "キャンセル" }));
    expect(close).toHaveBeenCalledOnce();
  },
);

function invoice(count: number, separator: string) {
  return Array.from(
    { length: count },
    (_, index) =>
      `variable${index}${separator}${index}\n// unchanged line ${index}\n`,
  ).join("");
}

it("999 件の独立した変更は、確かめた差分を保持して適用できる", async () => {
  const before = invoice(999, "=");
  const after = invoice(999, " = ");
  const { confirm, apply } = renderPreview(before, after);
  await waitFor(() => expect(confirm.disabled).toBe(false));
  fireEvent.click(confirm);
  const current = editor.createModel(before);
  try {
    expect(apply).toHaveBeenCalledOnce();
    current.applyEdits(apply.mock.lastCall?.[0] ?? []);
    expect(current.getValue()).toBe(after);
  } finally {
    current.dispose();
  }
});

it("ブックマークを維持できない数の整形では適用を止める", async () => {
  const { confirm, apply } = renderPreview(
    invoice(1_000, "="),
    invoice(1_000, " = "),
  );
  expect(
    await screen.findByText(
      "変更箇所が多く、行ブックマークを保ったまま適用できません。",
    ),
  ).toBeDefined();
  expect(confirm.disabled).toBe(true);
  fireEvent.click(confirm);
  expect(apply).not.toHaveBeenCalled();
});
it("指定した編集が表示後の本文を再現しなければ適用できない", async () => {
  const { confirm, apply } = renderPreview("value: old", "value: new", [
    {
      range: {
        startLineNumber: 1,
        endLineNumber: 1,
        startColumn: 8,
        endColumn: 11,
      },
      text: "other",
    },
  ]);
  expect(
    await screen.findByText("差分全体を表示できませんでした。"),
  ).toBeDefined();
  expect(confirm.disabled).toBe(true);
  fireEvent.click(confirm);
  expect(apply).not.toHaveBeenCalled();
});
