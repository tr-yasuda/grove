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
import { runIsolatedTextWorker } from "../../shared/isolatedTextWorker.ts";
import ScratchNotes from "./ScratchNotes.tsx";
import {
  readScratchNote,
  readScratchSummary,
  readScratchSummaries,
  writeScratchNote,
  type ScratchNote,
} from "./storage.ts";

vi.mock("./storage.ts", () => ({
  readScratchNote: vi.fn(),
  readScratchSummaries: vi.fn(),
  readScratchSummary: vi.fn(),
  writeScratchNote: vi.fn(),
}));
vi.mock("../../shared/isolatedTextWorker.ts", () => ({
  runIsolatedTextWorker: vi.fn(),
}));
vi.mock("../editor/monaco.ts", () => ({ options: {} }));
vi.mock("../editor/languages.ts", () => ({
  reviewLanguage: (language: string) => language,
}));
vi.mock("monaco-editor/editor/editor.api.js", () => {
  function createModel(initial: string) {
    let value = initial;
    let contentChanged: (() => void) | undefined;
    return {
      setValue(text: string) {
        value = text;
        contentChanged?.();
      },
      getValue: () => value,
      onDidChangeContent(listener: () => void) {
        contentChanged = listener;
        return {
          dispose: () => {
            contentChanged = undefined;
          },
        };
      },
      dispose() {},
    };
  }
  return {
    editor: {
      createModel,
      setModelLanguage: vi.fn(),
      create(
        host: HTMLElement,
        {
          model,
          ariaLabel,
        }: { model: ReturnType<typeof createModel>; ariaLabel: string },
      ) {
        const field = document.createElement("textarea");
        field.value = model.getValue();
        field.setAttribute("aria-label", ariaLabel);
        const input = () => model.setValue(field.value);
        field.addEventListener("input", input);
        host.append(field);
        function listen(event: string, listener: () => void) {
          field.addEventListener(event, listener);
          return { dispose: () => field.removeEventListener(event, listener) };
        }
        return {
          updateOptions: ({ readOnly }: { readOnly: boolean }) => {
            field.readOnly = readOnly;
          },
          onDidCompositionStart: (listener: () => void) =>
            listen("compositionstart", listener),
          onDidCompositionEnd: (listener: () => void) =>
            listen("compositionend", listener),
          onDidBlurEditorText: (listener: () => void) =>
            listen("blur", listener),
          dispose: () => {
            field.removeEventListener("input", input);
            field.remove();
          },
        };
      },
    },
    languages: {
      getLanguages: () => [
        { id: "plaintext" },
        { id: "grove-ts" },
        { id: "json", aliases: ["JSON"] },
        { id: "typescript", aliases: ["TypeScript"] },
        { id: "custom" },
      ],
    },
  };
});

const readIndex = vi.mocked(readScratchSummaries);
const readNote = vi.mocked(readScratchNote);
const writeNote = vi.mocked(writeScratchNote);
const invoice: ScratchNote = {
  id: "590b64fb-5854-4c50-b6ae-054088905c68",
  name: "請求書の前提",
  language: "typescript",
  body: "const rate = 1200;",
  revision: 1,
  archived: false,
};
const memo: ScratchNote = {
  id: "1df61c83-57f9-40e7-b93f-383ba83d87f9",
  name: "確認事項",
  language: "plaintext",
  body: "次回の更新日を確認する",
  revision: 1,
  archived: false,
};

function stored({ body, ...summary }: ScratchNote) {
  return { body, summary };
}
function screenDialog() {
  return screen.getByRole("dialog", { name: "スクラッチ" });
}
function button(name: string) {
  return within(
    screen.getByRole("heading", { name: "スクラッチ" }).closest("section")!,
  ).getByRole<HTMLButtonElement>("button", { name });
}
function click(name: string) {
  fireEvent.click(button(name));
}
function selectNote(id: string) {
  fireEvent.change(screen.getByRole("combobox", { name: "スクラッチ一覧" }), {
    target: { value: id },
  });
}
function nameField() {
  return screen.getByRole<HTMLInputElement>("textbox", { name: "名前" });
}
function bodyField() {
  return screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: "スクラッチの本文",
  });
}
function changeName(name: string) {
  fireEvent.change(nameField(), { target: { value: name } });
}
function changeBody(body: string) {
  fireEvent.input(bodyField(), { target: { value: body } });
}
function showNotes(notes: ScratchNote[] = [invoice, memo]) {
  readIndex.mockResolvedValue(notes.map((note) => stored(note).summary));
  readNote.mockImplementation(async (id) => {
    const note = notes.find((candidate) => candidate.id === id);
    return note ? stored(note) : undefined;
  });
  const close = vi.fn();
  const view = render(<ScratchNotes close={close} />);
  return { ...view, close };
}
async function openInvoice() {
  await screen.findByRole("combobox", { name: "スクラッチ一覧" });
  selectNote(invoice.id);
  await screen.findByRole("textbox", { name: "名前" });
}

beforeEach(() => {
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = true;
      },
    },
    close: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = false;
      },
    },
  });
  vi.spyOn(window, "confirm").mockReturnValue(false);
  readIndex.mockReset();
  readNote.mockReset();
  writeNote.mockReset();
  vi.mocked(readScratchSummary).mockReset();
  vi.mocked(runIsolatedTextWorker).mockReset();
  vi.mocked(editor.setModelLanguage).mockClear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

it("一覧と本文の読み込みを個別に再試行でき、削除されたノートは一覧から消える", async () => {
  readIndex.mockRejectedValueOnce(Error("保存先が一時的に開かない"));
  showNotes();
  expect((await screen.findByRole("alert")).textContent).toBe(
    "スクラッチを読み込めませんでした。",
  );
  expect(button("新規スクラッチ").disabled).toBe(true);
  click("再試行");
  expect(
    await screen.findByRole("option", { name: invoice.name }),
  ).toBeTruthy();
  readNote.mockRejectedValueOnce(Error("本文の読み取りが中断された"));
  selectNote(invoice.id);
  expect((await screen.findByRole("alert")).textContent).toBe(
    "スクラッチの本文を読み込めませんでした。",
  );
  expect(
    screen.queryByRole("textbox", { name: "スクラッチの本文" }),
  ).toBeNull();
  click("再試行");
  await screen.findByRole("textbox", { name: "スクラッチの本文" });
  expect(bodyField().value).toBe(invoice.body);
  expect(nameField().value).toBe(invoice.name);
  readNote.mockResolvedValueOnce(undefined);
  selectNote(memo.id);
  expect((await screen.findByRole("alert")).textContent).toBe(
    "スクラッチが見つかりません。",
  );
  expect(screen.queryByRole("option", { name: memo.name })).toBeNull();
  expect(
    screen.queryByRole("textbox", { name: "スクラッチの本文" }),
  ).toBeNull();
});

it.each(["成功", "失敗"])(
  "別の項目を開いた後に届いた本文の応答（%s）は編集中の下書きを変えない",
  async (outcome) => {
    const previous = deferred<ReturnType<typeof stored>>();
    showNotes();
    readNote.mockImplementationOnce(async () => {
      const note = await previous.promise;
      if (outcome === "失敗") throw Error("失効した読み取り");
      return note;
    });
    await screen.findByRole("combobox", { name: "スクラッチ一覧" });
    selectNote(invoice.id);
    expect(screen.getByText("読み込み中…")).toBeTruthy();
    selectNote(memo.id);
    await screen.findByRole("textbox", { name: "スクラッチの本文" });
    changeBody("編集中の支払いメモ");
    await act(async () => previous.resolve(stored(invoice)));
    expect(bodyField().value).toBe("編集中の支払いメモ");
    expect(nameField().value).toBe(memo.name);
    expect(screen.queryByRole("alert")).toBeNull();
  },
);

it("編集中に離脱をキャンセルすると本文を保持し、破棄を承認したときだけ閉じる", async () => {
  const { close } = showNotes();
  await openInvoice();
  changeName("手元の請求書");
  changeBody("手元の計算式");
  click("新規スクラッチ");
  click("閉じる");
  fireEvent(screenDialog(), new Event("cancel", { cancelable: true }));
  fireEvent.click(screen.getByRole("checkbox", { name: "アーカイブを表示" }));
  selectNote(memo.id);
  expect(nameField().value).toBe("手元の請求書");
  expect(bodyField().value).toBe("手元の計算式");
  expect(
    screen.getByRole("combobox", { name: "スクラッチ一覧" }),
  ).toHaveProperty("value", invoice.id);
  expect(
    screen.getByRole("checkbox", { name: "アーカイブを表示" }),
  ).toHaveProperty("checked", false);
  expect(writeNote).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  expect(readNote).toHaveBeenCalledTimes(1);
  expect(window.confirm).toHaveBeenCalledWith(
    expect.stringContaining("未保存の変更を破棄"),
  );
  expect(
    window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
  ).toBe(false);
  vi.mocked(window.confirm).mockReturnValueOnce(true);
  click("閉じる");
  expect(close).toHaveBeenCalledTimes(1);
});

it("IME変換中は保存せず、失敗しても名前・本文・言語を残してCtrl+Sで保存し直せる", async () => {
  showNotes([]);
  await screen.findByText("スクラッチはまだありません。");
  click("新規スクラッチ");
  expect(document.activeElement).toBe(nameField());
  changeBody('{"rate": 1200}');
  expect(button("保存").disabled).toBe(true);
  changeName("  請求設定  ");
  fireEvent.compositionStart(nameField());
  fireEvent.keyDown(nameField(), { key: "s", ctrlKey: true });
  expect(writeNote).not.toHaveBeenCalled();
  fireEvent.compositionEnd(nameField());
  const language = screen.getByRole<HTMLSelectElement>("combobox", {
    name: "言語",
  });
  expect(screen.queryByRole("option", { name: "grove-ts" })).toBeNull();
  fireEvent.change(language, { target: { value: "json" } });
  expect(editor.setModelLanguage).toHaveBeenLastCalledWith(
    expect.anything(),
    "json",
  );
  bodyField().focus();
  fireEvent.keyDown(bodyField(), { key: "F6", shiftKey: true });
  expect(document.activeElement).toBe(language);
  fireEvent.keyDown(bodyField(), { key: "F6" });
  expect(document.activeElement).toBe(button("保存"));
  bodyField().focus();
  fireEvent.compositionStart(bodyField());
  fireEvent.keyDown(bodyField(), { key: "F6" });
  expect(document.activeElement).toBe(bodyField());
  fireEvent.keyDown(bodyField(), { key: "s", ctrlKey: true });
  expect(writeNote).not.toHaveBeenCalled();
  fireEvent.keyDown(bodyField(), { key: "a" });
  fireEvent.compositionEnd(bodyField());
  fireEvent.keyDown(bodyField(), { key: "s", ctrlKey: true, keyCode: 229 });
  expect(writeNote).not.toHaveBeenCalled();
  writeNote.mockRejectedValueOnce(
    new DOMException("容量不足", "QuotaExceededError"),
  );
  fireEvent.keyDown(bodyField(), { key: "s", ctrlKey: true });
  expect((await screen.findByRole("alert")).textContent).toContain(
    "スクラッチを保存できませんでした",
  );
  expect(nameField().value).toBe("  請求設定  ");
  expect(bodyField().value).toBe('{"rate": 1200}');
  expect(language.value).toBe("json");
  expect(screen.getByText("未保存の変更")).toBeTruthy();
  writeNote.mockImplementationOnce(async ({ body: _body, ...summary }) => ({
    status: "saved",
    summary: { ...summary, name: "請求設定", revision: 1 },
  }));
  fireEvent.keyDown(bodyField(), { key: "s", ctrlKey: true });
  await screen.findByText("保存済み");
  expect(nameField().value).toBe("請求設定");
  expect(writeNote).toHaveBeenLastCalledWith(
    {
      id: expect.any(String),
      name: "  請求設定  ",
      language: "json",
      body: '{"rate": 1200}',
      archived: false,
    },
    0,
  );
  expect(screen.queryByRole("alert")).toBeNull();
  expect(
    window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
  ).toBe(true);
});

it("保存が確定するまで離脱と再送を止め、保存した名前と本文を開き直せる", async () => {
  const saved = deferred<Awaited<ReturnType<typeof writeScratchNote>>>();
  const view = showNotes();
  await openInvoice();
  changeName("確定した請求書");
  changeBody("const rate = 1500;");
  writeNote.mockReturnValueOnce(saved.promise);
  click("保存");
  expect(screen.getByText("保存中…")).toBeTruthy();
  expect(button("保存").disabled).toBe(true);
  expect(button("閉じる").disabled).toBe(true);
  expect(button("新規スクラッチ").disabled).toBe(true);
  expect(nameField().readOnly).toBe(true);
  expect(bodyField().readOnly).toBe(true);
  fireEvent(screenDialog(), new Event("cancel", { cancelable: true }));
  fireEvent.keyDown(bodyField(), { key: "s", ctrlKey: true });
  expect(view.close).not.toHaveBeenCalled();
  expect(writeNote).toHaveBeenCalledTimes(1);
  const updated = {
    ...invoice,
    name: "確定した請求書",
    body: "const rate = 1500;",
    revision: 2,
  };
  await act(async () =>
    saved.resolve({ status: "saved", summary: stored(updated).summary }),
  );
  expect(screen.getByText("保存済み")).toBeTruthy();
  view.unmount();
  showNotes([updated, memo]);
  await openInvoice();
  expect(nameField().value).toBe("確定した請求書");
  expect(bodyField().value).toBe("const rate = 1500;");
});

it("他の画面が先に保存したときは手元の本文を残し、別名で保存できる", async () => {
  const latest = {
    ...invoice,
    name: "先に保存した請求書",
    body: "const rate = 1700;",
    revision: 2,
  };
  showNotes();
  await openInvoice();
  changeName("請求書の変更案");
  changeBody("const rate = 1800;");
  writeNote.mockResolvedValueOnce({
    status: "changed",
    current: stored(latest).summary,
  });
  click("保存");
  expect((await screen.findByRole("alert")).textContent).toContain("別の画面");
  expect(button("保存").disabled).toBe(true);
  click("別名で編集");
  expect(bodyField().value).toBe("const rate = 1800;");
  expect(nameField().value).toBe("請求書の変更案");
  expect(screen.getByText("未保存の変更")).toBeTruthy();
  writeNote.mockImplementationOnce(async ({ body: _body, ...summary }) => ({
    status: "saved",
    summary: { ...summary, revision: 1 },
  }));
  click("保存");
  await screen.findByText("保存済み");
  const copyId = writeNote.mock.calls.at(-1)?.[0].id;
  expect(copyId).toEqual(expect.any(String));
  expect(copyId).not.toBe(invoice.id);
  expect(writeNote).toHaveBeenLastCalledWith(
    expect.objectContaining({ body: "const rate = 1800;" }),
    0,
  );
  readNote.mockResolvedValueOnce(stored(latest));
  selectNote(invoice.id);
  expect(
    await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "スクラッチの本文",
    }),
  ).toHaveProperty("value", latest.body);
});

it("最新の版を開く操作は破棄を許可するまで手元の編集を消さない", async () => {
  const latest = {
    ...invoice,
    language: "previously-installed-language",
    body: "別の画面が保存した本文",
    revision: 2,
  };
  showNotes();
  await openInvoice();
  changeBody("まだ保存していない本文");
  writeNote.mockResolvedValueOnce({
    status: "changed",
    current: stored(latest).summary,
  });
  click("保存");
  await screen.findByRole("button", { name: "最新の版を開く" });
  click("最新の版を開く");
  expect(readNote).toHaveBeenCalledTimes(1);
  expect(bodyField().value).toBe("まだ保存していない本文");
  vi.mocked(window.confirm).mockReturnValueOnce(true);
  readNote.mockResolvedValueOnce(stored(latest));
  click("最新の版を開く");
  expect(
    await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "スクラッチの本文",
    }),
  ).toHaveProperty("value", latest.body);
  expect(screen.getByRole("combobox", { name: "言語" })).toHaveProperty(
    "value",
    latest.language,
  );
  expect(editor.setModelLanguage).toHaveBeenLastCalledWith(
    expect.anything(),
    "plaintext",
  );
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByText("保存済み")).toBeTruthy();
});

it("同名エラーでは入力を保持し、名前を変えて同じ本文を保存できる", async () => {
  showNotes();
  await openInvoice();
  changeName(memo.name);
  changeBody("請求書の追記");
  writeNote.mockResolvedValueOnce({ status: "duplicate" });
  click("保存");
  expect((await screen.findByRole("alert")).textContent).toContain("同じ名前");
  expect(nameField().value).toBe(memo.name);
  expect(bodyField().value).toBe("請求書の追記");
  expect(button("アーカイブへ移す").disabled).toBe(true);
  changeName("請求書の追記案");
  expect(screen.queryByRole("alert")).toBeNull();
  writeNote.mockImplementationOnce(async ({ body: _body, ...summary }) => ({
    status: "saved",
    summary: { ...summary, revision: 2 },
  }));
  click("保存");
  await screen.findByText("保存済み");
  expect(writeNote).toHaveBeenLastCalledWith(
    expect.objectContaining({
      id: invoice.id,
      name: "請求書の追記案",
      body: "請求書の追記",
    }),
    1,
  );
});

it("アーカイブと復元が失敗したら元の一覧と本文を保持し、再試行できる", async () => {
  const archived = { ...invoice, archived: true, revision: 2 };
  showNotes();
  await openInvoice();
  click("アーカイブへ移す");
  expect(writeNote).not.toHaveBeenCalled();
  vi.mocked(window.confirm).mockReturnValue(true);
  writeNote.mockRejectedValueOnce(Error("アーカイブの書き込みが中断"));
  click("アーカイブへ移す");
  expect((await screen.findByRole("alert")).textContent).toContain(
    "アーカイブできませんでした",
  );
  expect(bodyField().value).toBe(invoice.body);
  writeNote.mockResolvedValueOnce({
    status: "saved",
    summary: stored(archived).summary,
  });
  click("アーカイブへ移す");
  await act(async () => {});
  expect(screen.queryByRole("option", { name: invoice.name })).toBeNull();
  expect(document.activeElement).toBe(
    screen.getByRole("combobox", { name: "スクラッチ一覧" }),
  );
  fireEvent.click(screen.getByRole("checkbox", { name: "アーカイブを表示" }));
  readNote.mockResolvedValueOnce(stored(archived));
  selectNote(invoice.id);
  await screen.findByText("アーカイブ済み");
  expect(nameField().readOnly).toBe(true);
  expect(bodyField().readOnly).toBe(true);
  fireEvent.keyDown(bodyField(), { key: "F6", shiftKey: true });
  expect(document.activeElement).toBe(nameField());
  writeNote.mockRejectedValueOnce(Error("復元の書き込みが中断"));
  click("復元");
  expect((await screen.findByRole("alert")).textContent).toContain(
    "復元できませんでした",
  );
  expect(bodyField().value).toBe(invoice.body);
  writeNote.mockResolvedValueOnce({
    status: "saved",
    summary: stored({ ...invoice, revision: 3 }).summary,
  });
  click("復元");
  await screen.findByText("保存済み");
  expect(
    screen.getByRole("checkbox", { name: "アーカイブを表示" }),
  ).toHaveProperty("checked", false);
  expect(document.activeElement).toBe(nameField());
  expect(bodyField().readOnly).toBe(false);
  expect(writeNote).toHaveBeenLastCalledWith(
    expect.objectContaining({
      id: invoice.id,
      archived: false,
      body: invoice.body,
    }),
    2,
  );
});

it("最後のスクラッチをアーカイブしたら新規作成にフォーカスを戻し、アーカイブの一覧から読み直せる", async () => {
  showNotes([invoice]);
  await openInvoice();
  expect(button("保存").disabled).toBe(true);
  fireEvent.click(screen.getByRole("checkbox", { name: "アーカイブを表示" }));
  expect(
    screen.getByText("アーカイブ済みのスクラッチはありません。"),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox", { name: "アーカイブを表示" }));
  await openInvoice();
  vi.mocked(window.confirm).mockReturnValueOnce(true);
  const archived = { ...invoice, archived: true, revision: 2 };
  writeNote.mockResolvedValueOnce({
    status: "saved",
    summary: stored(archived).summary,
  });
  click("アーカイブへ移す");
  await screen.findByText("スクラッチはまだありません。");
  expect(document.activeElement).toBe(button("新規スクラッチ"));
  fireEvent.click(screen.getByRole("checkbox", { name: "アーカイブを表示" }));
  readNote.mockResolvedValueOnce(stored(archived));
  selectNote(invoice.id);
  await screen.findByText("アーカイブ済み");
  expect(bodyField().value).toBe(invoice.body);
  expect(bodyField().readOnly).toBe(true);
  const language = screen.getByRole<HTMLSelectElement>("combobox", {
    name: "言語",
  });
  expect(language.disabled).toBe(true);
  bodyField().focus();
  fireEvent.keyDown(bodyField(), { key: "F6", shiftKey: true });
  expect(document.activeElement).toBe(nameField());
  bodyField().focus();
  fireEvent.keyDown(bodyField(), { key: "F6" });
  expect(document.activeElement).toBe(button("復元"));
});

it("別環境で作った未対応の言語を保ち、本文から F6 で次の入力欄へ移動できる", async () => {
  const foreign = { ...invoice, language: "unknown-language" };
  showNotes([foreign]);
  await openInvoice();
  expect(bodyField().value).toBe(invoice.body);
  expect(
    screen.getByRole<HTMLSelectElement>("combobox", { name: "言語" }).value,
  ).toBe("unknown-language");
  expect(vi.mocked(editor.setModelLanguage)).toHaveBeenLastCalledWith(
    expect.any(Object),
    "plaintext",
  );
  bodyField().focus();
  fireEvent.keyDown(bodyField(), { key: "F6" });
  expect(document.activeElement).toBe(button("アーカイブへ移す"));
  click("新規スクラッチ");
  expect(button("保存").disabled).toBe(true);
  bodyField().focus();
  fireEvent.keyDown(bodyField(), { key: "F6" });
  expect(document.activeElement).toBe(nameField());
  expect(writeNote).not.toHaveBeenCalled();
});

it("IME の変換中はアーカイブの確認を出さず、変換終了後に確認してから移動する", async () => {
  showNotes();
  await openInvoice();
  vi.mocked(window.confirm).mockReturnValue(true);
  const archived = stored({ ...invoice, revision: 2, archived: true });
  writeNote.mockResolvedValue({ status: "saved", summary: archived.summary });
  fireEvent.compositionStart(bodyField());
  click("アーカイブへ移す");
  expect(window.confirm).not.toHaveBeenCalled();
  expect(writeNote).not.toHaveBeenCalled();
  fireEvent.compositionEnd(bodyField());
  await act(async () => click("アーカイブへ移す"));
  expect(window.confirm).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining(invoice.name),
  );
  expect(writeNote).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ id: invoice.id, archived: true }),
    invoice.revision,
  );
  expect(screen.queryByRole("option", { name: invoice.name })).toBeNull();
});

it("保存済みスクラッチを開き、IME 確定後に手入力した値を計算して結果を選べる", async () => {
  const script = {
    ...invoice,
    name: "色の名前を囲む",
    language: "javascript",
    body: 'function calculate(value) { return "【" + value + "】"; }',
  };
  showNotes([script]);
  vi.mocked(readScratchSummary).mockResolvedValue(stored(script).summary);
  vi.mocked(runIsolatedTextWorker).mockResolvedValueOnce("【緑】");
  await openInvoice();

  const title = "スクラッチで計算";
  fireEvent.compositionStart(bodyField());
  click(title);
  expect(screen.queryByRole("dialog", { name: title })).toBeNull();
  fireEvent.compositionEnd(bodyField());

  button(title).focus();
  click(title);
  const dialog = screen.getByRole("dialog", { name: title });
  const calculation = within(dialog);
  const input = calculation.getByRole<HTMLTextAreaElement>("textbox", {
    name: "渡す値",
  });
  const calculate = calculation.getByRole("button", { name: "計算する" });
  expect(document.activeElement).toBe(input);
  expect(calculation.getByText(script.name)).toBeTruthy();

  fireEvent.compositionStart(input);
  fireEvent.change(input, { target: { value: "みどり" } });
  await act(async () => fireEvent.click(calculate));
  expect(runIsolatedTextWorker).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: "緑" } });
  fireEvent.compositionEnd(input);
  fireEvent.click(calculate);

  const result = await calculation.findByRole<HTMLTextAreaElement>("textbox", {
    name: "計算結果",
  });
  expect(runIsolatedTextWorker).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ input: { value: "緑" } }),
    expect.any(AbortSignal),
    expect.any(Function),
  );
  expect(result.value).toBe("【緑】");
  fireEvent.click(calculation.getByRole("button", { name: "結果を選択" }));
  expect(document.activeElement).toBe(result);
  expect(result.value.slice(result.selectionStart, result.selectionEnd)).toBe(
    "【緑】",
  );

  input.focus();
  fireEvent.compositionStart(input);
  fireEvent.change(input, { target: { value: "赤" } });
  expect(calculation.queryByRole("textbox", { name: "計算結果" })).toBeNull();
  vi.mocked(runIsolatedTextWorker).mockResolvedValueOnce("【赤】");
  calculate.focus();
  fireEvent.click(calculate);
  expect(
    (
      await calculation.findByRole<HTMLTextAreaElement>("textbox", {
        name: "計算結果",
      })
    ).value,
  ).toBe("【赤】");
  expect(runIsolatedTextWorker).toHaveBeenLastCalledWith(
    expect.objectContaining({ input: { value: "赤" } }),
    expect.any(AbortSignal),
    expect.any(Function),
  );

  fireEvent.click(calculation.getByText("閉じる"));
  expect(screen.queryByRole("dialog", { name: title })).toBeNull();
  expect(bodyField().value).toBe(script.body);
  expect(document.activeElement).toBe(button(title));
});
