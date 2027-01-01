// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { deferred } from "../../../test/deferred.ts";
import { TextComparison } from "./TextComparison.tsx";

const { readOnlyDiff } = vi.hoisted(() => ({
  readOnlyDiff: vi.fn<(props: { onIncomplete: () => void }) => ReactNode>(),
}));

vi.mock("./ReadOnlyDiff.tsx", () => ({
  ReadOnlyDiff: readOnlyDiff,
}));

beforeEach(() => {
  readOnlyDiff.mockReturnValue(<output>差分</output>);
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

function inputs() {
  return {
    left: screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "左のテキスト",
    }),
    right: screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "右のテキスト",
    }),
  };
}

function button(name: string) {
  return screen.getByRole<HTMLButtonElement>("button", { name });
}

it("左右の本文を比較し、入力へ戻ると本文とフォーカスが戻る", () => {
  render(<TextComparison onClose={vi.fn()} />);
  const { left, right } = inputs();
  expect(document.activeElement).toBe(left);
  fireEvent.change(left, { target: { value: "\uFEFF価格 100\r\n" } });
  right.focus();
  fireEvent.change(right, { target: { value: "価格 120\n" } });

  fireEvent.click(button("比較"));
  expect(readOnlyDiff.mock.lastCall?.[0]).toMatchObject({
    before: "\uFEFF価格 100\n",
    beforeHasBom: false,
    after: "価格 120\n",
    afterHasBom: false,
  });
  expect(document.activeElement).toBe(button("入力に戻る"));

  fireEvent.click(button("入力に戻る"));
  expect(inputs().left.value).toBe("\uFEFF価格 100\n");
  expect(inputs().right.value).toBe("価格 120\n");
  expect(document.activeElement).toBe(inputs().right);
});

function dropFile(
  target: HTMLTextAreaElement,
  read: () => Promise<ArrayBuffer>,
  accompanyingText = "",
) {
  const file = new File([""], "価格.txt");
  Object.defineProperty(file, "arrayBuffer", { value: read });
  fireEvent.drop(target, {
    dataTransfer: {
      types: ["Files", "text/plain"],
      files: [file],
      items: [],
      getData: () => accompanyingText,
    },
  });
}

function buffer(text: string) {
  const bytes = new TextEncoder().encode(text);
  const result = new ArrayBuffer(bytes.length);
  new Uint8Array(result).set(bytes);
  return result;
}

it("左欄の古いファイル読込を編集で破棄し、右欄の実行中の読込は反映する", async () => {
  render(<TextComparison onClose={vi.fn()} />);
  const { left, right } = inputs();
  const previousLeft = deferred<ArrayBuffer>();
  const currentRight = deferred<ArrayBuffer>();
  dropFile(left, () => previousLeft.promise, "ファイル以外のドラッグ本文");
  dropFile(right, () => currentRight.promise);
  fireEvent.change(left, { target: { value: "最新の手入力" } });
  expect(button("比較").disabled).toBe(true);

  await act(async () => {
    currentRight.resolve(buffer("\uFEFF右のファイル\r\n"));
    previousLeft.resolve(buffer("古いファイル"));
  });

  expect(left.value).toBe("最新の手入力");
  expect(right.value).toBe("\uFEFF右のファイル\n");
  expect(button("比較").disabled).toBe(false);
});

it("ファイルとテキストが混ざったドロップの読み込みに失敗しても元の本文を残す", async () => {
  render(<TextComparison onClose={vi.fn()} />);
  const { left, right } = inputs();
  fireEvent.change(left, { target: { value: "元の左本文" } });
  const originalRight = "元の右本文";
  fireEvent.change(right, { target: { value: originalRight } });

  const invalidUtf8 = new ArrayBuffer(1);
  new Uint8Array(invalidUtf8)[0] = 0xff;
  dropFile(left, async () => invalidUtf8, "ドラッグの付随テキスト");
  await screen.findByRole("alert");
  expect(left.value).toBe("元の左本文");
  expect(right.value).toBe(originalRight);

  fireEvent.drop(left, {
    dataTransfer: {
      types: ["text/plain"],
      getData: () => "任意のテキスト\r\n",
    },
  });
  expect(left.value).toBe("任意のテキスト\n");
  expect(right.value).toBe(originalRight);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("差分の左右を入れ替えて入力へ戻ると、入れ替えた本文で再比較できる", () => {
  render(<TextComparison onClose={vi.fn()} />);
  fireEvent.change(inputs().left, { target: { value: "変更前" } });
  fireEvent.change(inputs().right, { target: { value: "変更後" } });
  fireEvent.click(button("比較"));
  fireEvent.click(button("左右を入れ替え"));
  expect(readOnlyDiff.mock.lastCall?.[0]).toMatchObject({
    before: "変更後",
    after: "変更前",
  });

  fireEvent.click(button("入力に戻る"));
  expect(inputs().left.value).toBe("変更後");
  expect(inputs().right.value).toBe("変更前");
  fireEvent.change(inputs().right, { target: { value: "変更後の追記" } });
  fireEvent.click(button("比較"));
  expect(readOnlyDiff.mock.lastCall?.[0]).toMatchObject({
    before: "変更後",
    after: "変更後の追記",
  });
});

it("IMEの変換中は比較を閉じず、破棄を取り消すと本文と選択範囲を保つ", () => {
  const close = vi.fn();
  render(<TextComparison onClose={close} />);
  const { left } = inputs();
  const dialog = screen.getByRole("dialog", { name: "テキストを比較" });
  fireEvent.change(left, { target: { value: "日本語の比較" } });
  left.setSelectionRange(1, 3);
  fireEvent.compositionStart(left);
  fireEvent.keyDown(left, { key: "Escape", isComposing: true });
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  expect(close).not.toHaveBeenCalled();
  expect(
    screen.queryByRole("dialog", { name: "比較の入力を破棄しますか？" }),
  ).toBeNull();
  fireEvent.compositionEnd(left);

  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  expect(
    screen.getByRole("dialog", { name: "比較の入力を破棄しますか？" }),
  ).toBeDefined();
  expect(close).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(button("比較へ戻る"));
  fireEvent.click(button("比較へ戻る"));
  expect(document.activeElement).toBe(left);
  expect(left.value).toBe("日本語の比較");
  expect(left.selectionStart).toBe(1);
  expect(left.selectionEnd).toBe(3);

  fireEvent.click(button("比較を閉じる"));
  fireEvent.click(button("入力を破棄"));
  expect(close).toHaveBeenCalledOnce();
});

it.each(["ディレクトリー", "容量超過"])(
  "%s のドロップは本文を読み込まず既存の入力を残す",
  (invalid) => {
    render(<TextComparison onClose={vi.fn()} />);
    const { right } = inputs();
    fireEvent.change(right, { target: { value: "手入力の本文" } });
    const file = new File([""], "fixture.txt");
    const read = vi.fn();
    Object.defineProperty(file, "arrayBuffer", { value: read });
    if (invalid === "容量超過") {
      Object.defineProperty(file, "size", { value: 8 * 1024 * 1024 + 1 });
    }
    fireEvent.drop(right, {
      dataTransfer: {
        types: ["Files"],
        files: [file],
        items: [
          {
            webkitGetAsEntry: () => ({
              isDirectory: invalid === "ディレクトリー",
            }),
          },
        ],
      },
    });
    expect(read).not.toHaveBeenCalled();
    expect(right.value).toBe("手入力の本文");
    expect(screen.getByRole("alert")).toBeDefined();
  },
);

it("差分の計算が完了しなかった場合も入力を保って再試行できる", () => {
  render(<TextComparison onClose={vi.fn()} />);
  fireEvent.change(inputs().left, { target: { value: "変更前の本文" } });
  fireEvent.click(button("比較"));
  const onIncomplete = readOnlyDiff.mock.lastCall?.[0].onIncomplete;
  expect(onIncomplete).toBeTypeOf("function");
  act(() => onIncomplete?.());

  expect(screen.getByRole("alert").textContent).toMatch(
    "最後まで計算できません",
  );
  expect(screen.queryByText("差分")).toBeNull();
  fireEvent.click(button("入力に戻る"));
  expect(inputs().left.value).toBe("変更前の本文");
  expect(inputs().right.value).toBe("");
});

it("同じ側に再ドロップすると遅れて届いた失敗や本文が新しい結果を消さない", async () => {
  render(<TextComparison onClose={vi.fn()} />);
  const { left } = inputs();
  const old = deferred<void>();
  dropFile(left, async () => {
    await old.promise;
    throw Error("読み込みに失敗");
  });
  await act(async () => dropFile(left, async () => buffer("新しい本文")));
  await act(async () => old.resolve());
  expect(left.value).toBe("新しい本文");
  expect(screen.queryByRole("alert")).toBeNull();
});

it.each([new Uint8Array([0x61, 0, 0x62]), new Uint8Array([0xff])])(
  "UTF-8の本文にできないファイルを拒否して入力を保つ（%#）",
  async (bytes) => {
    render(<TextComparison onClose={vi.fn()} />);
    const { right } = inputs();
    fireEvent.change(right, { target: { value: "残す" } });
    await act(async () => dropFile(right, async () => bytes.buffer));
    expect(screen.getByRole("alert")).toBeDefined();
    expect(right.value).toBe("残す");
  },
);

it("日本語の貼り付けは文字数ではなく UTF-8 の容量で制限する", () => {
  render(<TextComparison onClose={vi.fn()} />);
  const { left } = inputs();
  fireEvent.change(left, { target: { value: "保持する" } });
  fireEvent.change(left, { target: { value: "円".repeat(3 * 1024 * 1024) } });
  expect(screen.getByRole("alert").textContent).toContain("8 MiB");
  expect(left.value).toBe("保持する");
});

it("入力欄ではコピーとして受け入れ、見出しへのファイルやリンクのドロップでは移動しない", () => {
  render(<TextComparison onClose={vi.fn()} />);
  const { left } = inputs();
  const heading = screen.getByRole("heading", { name: "テキストを比較" });
  for (const type of ["Files", "text/plain"]) {
    const dataTransfer = { types: [type], dropEffect: "none" };
    expect(fireEvent.dragOver(left, { dataTransfer })).toBe(false);
    expect(dataTransfer.dropEffect).toBe("copy");
  }
  for (const type of ["Files", "text/uri-list"]) {
    const dataTransfer = { types: [type] };
    expect(fireEvent.dragOver(heading, { dataTransfer })).toBe(false);
    expect(fireEvent.drop(heading, { dataTransfer })).toBe(false);
  }
  expect(left.value).toBe("");
});

it("破棄確認の Esc で入力を残す", () => {
  render(<TextComparison onClose={vi.fn()} />);
  const { left } = inputs();
  fireEvent.change(left, { target: { value: "入力中" } });
  fireEvent.click(button("比較を閉じる"));
  fireEvent(
    screen.getByRole("dialog", { name: "比較の入力を破棄しますか？" }),
    new Event("cancel", { cancelable: true }),
  );
  expect(
    screen.queryByRole("dialog", { name: "比較の入力を破棄しますか？" }),
  ).toBeNull();
  expect(left.value).toBe("入力中");
});

it("読込中と入力がある間だけ再読み込みによる破棄を止める", async () => {
  const panel = render(<TextComparison onClose={vi.fn()} />);
  const canLeave = () =>
    window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  expect(canLeave()).toBe(true);
  const { left } = inputs();
  const file = deferred<ArrayBuffer>();
  dropFile(left, () => file.promise);
  expect(canLeave()).toBe(false);
  await act(async () => file.resolve(buffer("保護する本文")));
  expect(canLeave()).toBe(false);
  fireEvent.change(left, { target: { value: "" } });
  expect(canLeave()).toBe(true);
  fireEvent.change(left, { target: { value: "編集した本文" } });
  expect(canLeave()).toBe(false);
  panel.unmount();
  expect(canLeave()).toBe(true);
});

it("破棄を確認中に差分の計算が失敗しても確認を取り消すと再入力に進める", () => {
  render(<TextComparison onClose={vi.fn()} />);
  fireEvent.change(inputs().left, { target: { value: "比較対象" } });
  fireEvent.click(button("比較"));
  fireEvent.click(button("比較を閉じる"));
  act(() => readOnlyDiff.mock.lastCall?.[0].onIncomplete());
  fireEvent.click(button("比較へ戻る"));
  expect(document.activeElement).toBe(button("入力に戻る"));
});

it("3件目を隠して左右を交換しても入力を残し、閉じる前に確認する", () => {
  render(<TextComparison onClose={vi.fn()} />);
  fireEvent.click(button("3件目を追加"));
  const third = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: "3件目のテキスト",
  });
  expect(document.activeElement).toBe(third);
  fireEvent.change(third, { target: { value: "第三の案" } });
  fireEvent.click(button("2件に戻す"));
  expect(screen.queryByRole("textbox", { name: "3件目のテキスト" })).toBeNull();
  fireEvent.click(button("左右を入れ替え"));
  fireEvent.click(button("比較を閉じる"));
  fireEvent.click(button("比較へ戻る"));
  fireEvent.click(button("3件目を再表示"));
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "3件目のテキスト",
    }).value,
  ).toBe("第三の案");
});

it("選択したファイルの読込中は3件目を隠せず、完了するとその欄だけを置き換える", async () => {
  render(<TextComparison onClose={vi.fn()} />);
  fireEvent.click(button("3件目を追加"));
  const pending = deferred<ArrayBuffer>();
  const file = new File([""], "note.txt");
  Object.defineProperty(file, "arrayBuffer", { value: () => pending.promise });
  fireEvent.change(screen.getByLabelText("3件目のファイルを選択"), {
    target: { files: [file] },
  });
  expect(button("2件に戻す").disabled).toBe(true);
  await act(async () => pending.resolve(buffer("第三の案\r\n")));
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "3件目のテキスト",
    }).value,
  ).toBe("第三の案\n");
  expect(inputs().left.value).toBe("");
  expect(inputs().right.value).toBe("");
});
