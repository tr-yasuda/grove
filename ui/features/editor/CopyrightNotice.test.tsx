// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { editor } from "monaco-editor/editor/editor.api.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { FileEditor, type FileEditorProps } from "./FileEditor.tsx";
import { SnippetLibrary } from "./SnippetLibrary.tsx";
import { trackLineBookmarks } from "./lineBookmarkTracker.ts";
import {
  loadCopyrightProfiles,
  saveCopyrightProfiles,
} from "./copyrightProfiles.ts";

vi.mock("./drafts.ts", () => ({
  getDraft: vi.fn().mockResolvedValue(undefined),
  putDraft: vi.fn().mockResolvedValue(false),
}));

beforeEach(() => {
  stubMonacoEnvironment();
  vi.stubGlobal("grove", {
    invoke: vi.fn().mockResolvedValue({}),
    on: () => () => {},
  });
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  vi.unstubAllGlobals();
});

const source = "export const value = 4;\r\n";
const notice = "Copyright 2026 Grove contributors";
const props = {
  session: "invoice",
  path: "src/invoice.ts",
  after: source,
  openLocation: async () => false,
  structureTreeOpen: false,
  setStructureTreeOpen: () => {},
} satisfies FileEditorProps;

function renderTarget(overrides: Partial<FileEditorProps> = {}) {
  const save = vi.fn().mockResolvedValue(undefined);
  const view = render(
    <SnippetLibrary>
      <FileEditor {...props} onSave={save} {...overrides} />
    </SnippetLibrary>,
  );
  return { ...view, save };
}

function openNotice() {
  fireEvent.click(screen.getByRole("button", { name: "著作権通知" }));
  return within(screen.getByRole("dialog", { name: "著作権通知" }));
}

it("開いているファイルの著作権通知を差分で確認し、下書きで適用と Undo ができる", async () => {
  const { save } = renderTarget();
  await screen.findByText("保存済み");
  const model = editor.getModels()[0]!;
  const pane = editor.getEditors()[0]!;
  pane.setPosition({ lineNumber: 1, column: 8 });
  const form = openNotice();
  fireEvent.change(form.getByLabelText("通知文"), {
    target: { value: notice },
  });
  fireEvent.click(form.getByRole("button", { name: "差分を確認" }));
  const preview = within(
    screen.getByRole("dialog", { name: "著作権通知の差分" }),
  );
  expect(preview.getByText(props.path)).toBeTruthy();
  expect(model.getValue()).toBe(source);
  const apply = preview.getByRole<HTMLButtonElement>("button", {
    name: "適用",
  });
  await waitFor(() => expect(apply.disabled).toBe(false));
  fireEvent.click(apply);
  expect(model.getValue()).toBe(`// ${notice}\r\n\r\n${source}`);
  expect(pane.getPosition()).toMatchObject({ lineNumber: 3, column: 8 });
  expect(save).not.toHaveBeenCalled();
  await model.undo();
  expect(model.getValue()).toBe(source);
});

it("保存した複数のプロファイルから選び、別のエディターで選択した旧通知だけを更新する", async () => {
  const old = "Copyright 2025 Grove contributors";
  const thirdParty = "Copyright 2024 External";
  const original = `// ${thirdParty}\r\n// ${old}\r\n${source}`;
  const first = renderTarget({ after: original });
  await screen.findByText("保存済み");
  const form = openNotice();
  const choose = form.getByRole("combobox", { name: "プロファイル" });
  const name = form.getByLabelText("プロファイル名");
  const text = form.getByLabelText("通知文");
  const previous = form.getByLabelText("置き換える旧通知文");
  const saveProfile = form.getByRole("button", { name: "プロファイルを保存" });
  fireEvent.change(name, { target: { value: "Grove" } });
  fireEvent.change(text, { target: { value: notice } });
  fireEvent.change(previous, { target: { value: old } });
  fireEvent.click(saveProfile);
  fireEvent.change(choose, { target: { value: "" } });
  fireEvent.change(name, { target: { value: "Other" } });
  fireEvent.change(text, { target: { value: "Copyright 2026 Other" } });
  fireEvent.click(saveProfile);
  first.unmount();

  renderTarget({ session: "other-session", after: original });
  await screen.findByText("保存済み");
  const next = openNotice();
  const nextChoice = next.getByRole("combobox", { name: "プロファイル" });
  expect(next.getByRole("option", { name: "Other" })).toBeTruthy();
  fireEvent.change(nextChoice, { target: { value: "Grove" } });
  fireEvent.click(next.getByRole("button", { name: "差分を確認" }));
  const preview = within(
    screen.getByRole("dialog", { name: "著作権通知の差分" }),
  );
  const apply = preview.getByRole<HTMLButtonElement>("button", {
    name: "適用",
  });
  await waitFor(() => expect(apply.disabled).toBe(false));
  fireEvent.click(apply);
  expect(editor.getModels()[0]!.getValue()).toBe(
    `// ${thirdParty}\r\n// ${notice}\r\n${source}`,
  );
});

it("プレビュー後に本文が変わったら、プレビューの適用を拒否して下書きを保持する", async () => {
  const { save } = renderTarget();
  await screen.findByText("保存済み");
  const model = editor.getModels()[0]!;
  const form = openNotice();
  fireEvent.change(form.getByLabelText("通知文"), {
    target: { value: notice },
  });
  fireEvent.click(form.getByRole("button", { name: "差分を確認" }));
  const preview = within(
    screen.getByRole("dialog", { name: "著作権通知の差分" }),
  );
  const apply = preview.getByRole<HTMLButtonElement>("button", {
    name: "適用",
  });
  await waitFor(() => expect(apply.disabled).toBe(false));
  const draft = "export const value = 9;\r\n";
  model.setValue(draft);
  fireEvent.click(apply);
  expect(
    within(screen.getByRole("dialog", { name: "著作権通知" })).getByRole(
      "alert",
    ).textContent,
  ).toContain("差分を確認し直してください");
  expect(model.getValue()).toBe(draft);
  expect(save).not.toHaveBeenCalled();
});

it("削除したプロファイルの通知文は入力欄に残り、同じ名前で保存し直せる", async () => {
  renderTarget();
  await screen.findByText("保存済み");
  const form = openNotice();
  const name = form.getByLabelText("プロファイル名");
  const text = form.getByLabelText("通知文");
  const saveProfile = form.getByRole("button", { name: "プロファイルを保存" });
  fireEvent.change(name, { target: { value: "Grove" } });
  fireEvent.change(text, { target: { value: notice } });
  fireEvent.click(saveProfile);
  fireEvent.change(text, { target: { value: "未保存のプロファイル変更" } });
  fireEvent.click(form.getByRole("button", { name: "プロファイルを削除" }));
  expect(form.queryByRole("option", { name: "Grove" })).toBeNull();
  expect((text as HTMLTextAreaElement).value).toBe(notice);
  fireEvent.click(saveProfile);
  expect(form.getByRole("option", { name: "Grove" })).toBeTruthy();
});

it("重複したプロファイル名やストレージの失敗で既存の設定を上書きしない", async () => {
  renderTarget();
  await screen.findByText("保存済み");
  const form = openNotice();
  const choose = form.getByRole("combobox", { name: "プロファイル" });
  const name = form.getByLabelText("プロファイル名");
  const text = form.getByLabelText("通知文");
  const saveProfile = form.getByRole("button", { name: "プロファイルを保存" });
  fireEvent.change(name, { target: { value: "Grove" } });
  fireEvent.change(text, { target: { value: notice } });
  fireEvent.click(saveProfile);
  fireEvent.change(choose, { target: { value: "" } });
  fireEvent.change(name, { target: { value: "Grove" } });
  fireEvent.change(text, { target: { value: "Temporary draft" } });
  fireEvent.click(saveProfile);
  expect(form.getByRole("alert").textContent).toContain("同じ名前");
  fireEvent.change(choose, { target: { value: "Grove" } });
  expect((text as HTMLTextAreaElement).value).toBe(notice);
  fireEvent.change(text, { target: { value: "Temporary draft" } });
  const writes = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementationOnce(() => {
      throw new DOMException("Quota exceeded", "QuotaExceededError");
    });
  try {
    fireEvent.click(saveProfile);
    expect(form.getByRole("alert").textContent).toContain(
      "入力内容はここに残っています",
    );
    expect((text as HTMLTextAreaElement).value).toBe("Temporary draft");
  } finally {
    writes.mockRestore();
  }
});

it.each([
  {
    after: "export {};\r\nlet count = 2;\n",
    notice,
    previous: "",
    message: "改行コードが混在",
  },
  {
    after: "// SPDX-FileCopyrightText: 2026 External\nexport {};",
    notice,
    previous: "",
    message: "先頭に著作権通知があります",
  },
  {
    after: "// Copyright 2025 Grove\nexport {};",
    notice,
    previous: "Copyright 2025 Another",
    message: "完全に一致する箇所がありません",
  },
  {
    after: "// Copyright 2025 Grove\n// Copyright 2025 Grove\nexport {};",
    notice,
    previous: "Copyright 2025 Grove",
    message: "旧通知文が複数ある",
  },
  {
    after: "export {};",
    notice: "@vitest-environment jsdom",
    previous: "",
    message: "ファイルの指令",
  },
  {
    after: "export {};",
    notice: "Copyright 2026\u2028Grove",
    previous: "",
    message: "安全にコメントとして扱える文字",
  },
])(
  "$message と表示し、下書きへの適用をできなくする",
  async ({ after, notice, previous, message }) => {
    const { save } = renderTarget({ after });
    await screen.findByText("保存済み");
    const model = editor.getModels()[0]!;
    const before = model.getValue();
    const form = openNotice();
    fireEvent.change(form.getByLabelText("通知文"), {
      target: { value: notice },
    });
    fireEvent.change(form.getByLabelText("置き換える旧通知文"), {
      target: { value: previous },
    });
    fireEvent.click(form.getByRole("button", { name: "差分を確認" }));
    expect(form.getByRole("alert").textContent).toContain(message);
    expect(
      screen.queryByRole("dialog", { name: "著作権通知の差分" }),
    ).toBeNull();
    expect(model.getValue()).toBe(before);
    expect(save).not.toHaveBeenCalled();
  },
);

it("同じ通知文がある場合は変更なしを表示し、プレビューを開かない", async () => {
  renderTarget({ after: `// ${notice}\n${source.replaceAll("\r\n", "\n")}` });
  await screen.findByText("保存済み");
  const form = openNotice();
  fireEvent.change(form.getByLabelText("通知文"), {
    target: { value: notice },
  });
  fireEvent.click(form.getByRole("button", { name: "差分を確認" }));
  expect(form.getByText("同じ通知文が既にあります。")).toBeTruthy();
  expect(screen.queryByRole("dialog", { name: "著作権通知の差分" })).toBeNull();
});

it("複数行の通知を更新しても変わらない行のブックマークを保つ", async () => {
  const prior = "Copyright 2025 Grove contributors";
  const retained = "All rights reserved.";
  renderTarget({ after: `// ${prior}\r\n// ${retained}\r\n${source}` });
  await screen.findByText("保存済み");
  const model = editor.getModels()[0]!;
  const bookmarks = trackLineBookmarks(model);
  bookmarks.attach("rights", 2);
  try {
    const form = openNotice();
    fireEvent.change(form.getByLabelText("通知文"), {
      target: { value: `${notice}\n${retained}` },
    });
    fireEvent.change(form.getByLabelText("置き換える旧通知文"), {
      target: { value: `${prior}\n${retained}` },
    });
    fireEvent.click(form.getByRole("button", { name: "差分を確認" }));
    const preview = within(
      screen.getByRole("dialog", { name: "著作権通知の差分" }),
    );
    const apply = preview.getByRole<HTMLButtonElement>("button", {
      name: "適用",
    });
    await waitFor(() => expect(apply.disabled).toBe(false));
    fireEvent.click(apply);
    expect(model.getValue()).toBe(
      `// ${notice}\r\n// ${retained}\r\n${source}`,
    );
    expect(bookmarks.line("rights")).toBe(2);
  } finally {
    bookmarks.dispose();
  }
});

it("確認後に編集して元の本文に戻した場合も古い差分の適用を止める", async () => {
  renderTarget();
  await screen.findByText("保存済み");
  const model = editor.getModels()[0]!;
  const form = openNotice();
  fireEvent.change(form.getByLabelText("通知文"), {
    target: { value: notice },
  });
  fireEvent.click(form.getByRole("button", { name: "差分を確認" }));
  const preview = within(
    screen.getByRole("dialog", { name: "著作権通知の差分" }),
  );
  const apply = preview.getByRole<HTMLButtonElement>("button", {
    name: "適用",
  });
  await waitFor(() => expect(apply.disabled).toBe(false));
  model.setValue("export const value = 9;\r\n");
  model.setValue(source);
  fireEvent.click(apply);
  expect(
    within(screen.getByRole("dialog", { name: "著作権通知" })).getByRole(
      "alert",
    ).textContent,
  ).toContain("差分を確認し直してください");
  expect(model.getValue()).toBe(source);
});

it("セッションを切り替えると同じ名前のファイルに前の差分を適用できない", async () => {
  const { rerender, save } = renderTarget();
  await screen.findByText("保存済み");
  const form = openNotice();
  fireEvent.change(form.getByLabelText("通知文"), {
    target: { value: notice },
  });
  fireEvent.click(form.getByRole("button", { name: "差分を確認" }));
  expect(screen.getByRole("dialog", { name: "著作権通知の差分" })).toBeTruthy();
  const next = "export const next = true;\r\n";
  rerender(
    <SnippetLibrary>
      <FileEditor {...props} session="other" after={next} onSave={save} />
    </SnippetLibrary>,
  );
  await screen.findByText("保存済み");
  expect(screen.queryByRole("dialog", { name: "著作権通知の差分" })).toBeNull();
  expect(editor.getModels()[0]!.getValue()).toBe(next);
  expect(save).not.toHaveBeenCalled();
});

it("壊れたプロファイルを上書きせず、その場で通知の入力と取り消しができる", async () => {
  localStorage.setItem("grove.copyrightProfiles", '[{"notice":42}]');
  renderTarget();
  await screen.findByText("保存済み");
  const form = openNotice();
  expect(form.getByRole("alert").textContent).toContain("読み込めませんでした");
  fireEvent.change(form.getByLabelText("通知文"), {
    target: { value: notice },
  });
  expect(
    form.getByRole<HTMLButtonElement>("button", { name: "プロファイルを保存" })
      .disabled,
  ).toBe(true);
  expect(
    form.getByRole<HTMLButtonElement>("button", { name: "差分を確認" })
      .disabled,
  ).toBe(false);
  fireEvent.click(form.getByRole("button", { name: "キャンセル" }));
  expect(screen.queryByRole("dialog", { name: "著作権通知" })).toBeNull();
  expect(localStorage.getItem("grove.copyrightProfiles")).toBe(
    '[{"notice":42}]',
  );
});

it.each([
  { count: 1, changed: true, message: "保存済みのプロファイルが変わりました" },
  {
    count: 32,
    changed: false,
    message: "保存できるプロファイルが上限に達しました",
  },
])(
  "$message と伝え、入力内容と保存データを保つ",
  async ({ count, changed, message }) => {
    const saved = Array.from({ length: count }, (_, index) => ({
      name: `Profile ${index}`,
      notice,
      previous: "",
    }));
    expect(saveCopyrightProfiles([], saved)).toBe("saved");
    renderTarget();
    await screen.findByText("保存済み");
    const form = openNotice();
    const next = changed
      ? [{ ...saved[0]!, notice: "Copyright 2026 Updated" }]
      : saved;
    if (changed) saveCopyrightProfiles(saved, next);
    expect(loadCopyrightProfiles()).toEqual(next);
    const text = form.getByLabelText("通知文") as HTMLTextAreaElement;
    fireEvent.change(form.getByLabelText("プロファイル名"), {
      target: { value: "Grove" },
    });
    fireEvent.change(text, { target: { value: notice } });
    fireEvent.click(form.getByRole("button", { name: "プロファイルを保存" }));
    expect(form.getByRole("alert").textContent).toContain(message);
    expect(text.value).toBe(notice);
    expect(loadCopyrightProfiles()).toEqual(next);
  },
);

it("編集中のファイルが読み取り専用に変わったら差分を作らない", async () => {
  renderTarget();
  await screen.findByText("保存済み");
  const pane = editor.getEditors()[0]!;
  const form = openNotice();
  fireEvent.change(form.getByLabelText("通知文"), {
    target: { value: notice },
  });
  pane.updateOptions({ readOnly: true });
  fireEvent.click(form.getByRole("button", { name: "差分を確認" }));
  expect(form.getByRole("alert").textContent).toContain(
    "編集状態が変わりました",
  );
  expect(pane.getModel()?.getValue()).toBe(source);
});

it("モナコが編集を受け付けない場合は本文と通知文の入力を保つ", async () => {
  renderTarget();
  await screen.findByText("保存済み");
  const pane = editor.getEditors()[0]!;
  const form = openNotice();
  fireEvent.change(form.getByLabelText("通知文"), {
    target: { value: notice },
  });
  fireEvent.click(form.getByRole("button", { name: "差分を確認" }));
  const preview = within(
    screen.getByRole("dialog", { name: "著作権通知の差分" }),
  );
  const apply = preview.getByRole<HTMLButtonElement>("button", {
    name: "適用",
  });
  await waitFor(() => expect(apply.disabled).toBe(false));
  const edit = vi.spyOn(pane, "executeEdits").mockReturnValueOnce(false);
  try {
    fireEvent.click(apply);
    const returned = within(screen.getByRole("dialog", { name: "著作権通知" }));
    expect(returned.getByRole("alert").textContent).toContain(
      "差分を確認し直してください",
    );
    expect(
      (returned.getByLabelText("通知文") as HTMLTextAreaElement).value,
    ).toBe(notice);
    expect(pane.getModel()?.getValue()).toBe(source);
  } finally {
    edit.mockRestore();
  }
});
