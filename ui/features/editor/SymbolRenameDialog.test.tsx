// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Service } from "../../../src/service.ts";
import { deferred } from "../../../test/deferred.ts";
import { getDraft } from "./drafts.ts";
import { analyzeConfiguredProject } from "./symbolProjectClient.ts";
import { SymbolRenameDialog } from "./SymbolRenameDialog.tsx";

vi.mock("./drafts.ts", () => ({ getDraft: vi.fn() }));
vi.mock("./symbolProjectClient.ts", () => ({
  analyzeConfiguredProject: vi.fn(),
}));

const session = "billing";
const path = "ledger.ts";
const dependency = "account.ts";
const configPath = "tsconfig.build.json";
const source = `export const oldName = 1; /* ${" ".repeat(1116)} */ oldName;`;
const inventory = {
  version: "inventory",
  files: [path, dependency],
  configPaths: [configPath],
};
const rename = {
  status: "rename" as const,
  configPath,
  files: [
    {
      path,
      edits: [
        { start: 13, before: "oldName", after: "newName" },
        { start: 1149, before: "oldName", after: "newName" },
      ],
    },
  ],
  versions: [{ path: configPath, version: "config" }],
  sources: [
    { path, version: "saved" },
    { path: dependency, version: "dependency" },
  ],
};
type Preview = Awaited<ReturnType<Service["api"]["previewSymbolRename"]>>;
type Receipt = Awaited<ReturnType<Service["api"]["applySymbolRename"]>>;
const preview = {
  key: "d4ec8d24-78f5-4bd1-be68-1db187ab29c7",
  files: [
    {
      path,
      changes: [
        {
          line: 1,
          column: 14,
          before: "export const oldName = 1;…",
          after: "export const newName = 1;…",
          count: 1,
          excerpt: true,
        },
        {
          line: 1,
          column: 1150,
          before: "…*/ oldName;",
          after: "…*/ newName;",
          count: 1,
          excerpt: true,
        },
      ],
    },
  ],
} satisfies Preview;
const invoke = vi.fn<Window["grove"]["invoke"]>();
const pendingPreview = vi.fn<() => Promise<Preview>>();
const applyRename = vi.fn<() => Promise<Receipt>>();

beforeEach(() => {
  vi.mocked(getDraft).mockResolvedValue(undefined);
  vi.mocked(analyzeConfiguredProject).mockResolvedValue(rename);
  pendingPreview.mockResolvedValue(preview);
  applyRename.mockResolvedValue({
    status: "recorded",
    result: {
      key: preview.key,
      files: [{ path, state: "applied" }],
    },
  });
  invoke.mockImplementation(async (method) => {
    switch (method) {
      case "symbolRenameInventory":
        return inventory;
      case "readSymbolSource":
        return { status: "file", content: source, version: "saved" };
      case "previewSymbolRename":
        return pendingPreview();
      case "applySymbolRename":
        return applyRename();
    }
  });
  vi.stubGlobal("grove", { invoke, on: () => () => {} });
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
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

function showRename() {
  const close = vi.fn();
  const usable = vi.fn(() => true);
  const editedPath = vi.fn<() => string | undefined>();
  const filesChanged = vi.fn<(paths: string[]) => Promise<void>>();
  const view = render(
    <SymbolRenameDialog
      session={session}
      path={path}
      offset={13}
      source={source}
      usable={usable}
      close={close}
      workspace={{ worktree: "/worktrees/billing", editedPath, filesChanged }}
    />,
  );
  const dialog = within(
    screen.getByRole("dialog", { name: "TypeScript の名前を変更" }),
  );
  return { ...view, dialog, close, filesChanged };
}

function requestPreview(dialog: ReturnType<typeof within>) {
  fireEvent.change(dialog.getByRole("textbox", { name: "新しい名前" }), {
    target: { value: "newName" },
  });
  fireEvent.click(dialog.getByRole("button", { name: "差分を確認" }));
}

it("改名差分が初めて表示された時点で見出しにフォーカスがある", async () => {
  const { dialog, baseElement } = showRename();
  let firstFocus: Element | null = null;
  const heading = { name: "名前を変更する差分" };
  const observer = new MutationObserver(() => {
    if (!dialog.queryByRole("heading", heading)) return;
    firstFocus = document.activeElement;
    observer.disconnect();
  });
  observer.observe(baseElement, { childList: true, subtree: true });
  try {
    requestPreview(dialog);
    const review = await dialog.findByRole("heading", heading);
    expect(firstFocus).toBe(review);
  } finally {
    observer.disconnect();
  }
});

it("長い行の各改名箇所を見せ、適用後の再読込まで閉じる操作と二重適用を防ぐ", async () => {
  const { dialog, close, filesChanged } = showRename();
  const writing = deferred<Receipt>();
  const reloading = deferred<void>();
  applyRename.mockReturnValue(writing.promise);
  filesChanged.mockReturnValue(reloading.promise);

  requestPreview(dialog);
  const apply = await dialog.findByRole<HTMLButtonElement>("button", {
    name: "名前を変更",
  });
  const heading = dialog.getByRole("heading", { name: "名前を変更する差分" });
  expect(document.activeElement).toBe(heading);
  expect(
    dialog.getByText("TypeScript プロジェクト · tsconfig.build.json"),
  ).toBeTruthy();
  expect(dialog.getByText("1 ファイルの 2 箇所で名前を変更")).toBeTruthy();
  const excerpts = within(
    dialog.getByRole("region", { name: "変更前後の内容" }),
  );
  expect(excerpts.getByText("1 行・14 列 · 長い行の抜粋")).toBeTruthy();
  expect(excerpts.getByText("1 行・1150 列 · 長い行の抜粋")).toBeTruthy();
  expect(excerpts.getByText("…*/ oldName;")).toBeTruthy();
  expect(excerpts.getByText("…*/ newName;")).toBeTruthy();

  await act(async () => {
    fireEvent.click(apply);
  });
  expect(apply.disabled).toBe(true);
  expect(filesChanged).not.toHaveBeenCalled();
  await act(() =>
    writing.resolve({
      status: "recorded",
      result: {
        key: preview.key,
        files: [{ path, state: "applied" }],
      },
    }),
  );
  expect(filesChanged).toHaveBeenCalledWith([path]);
  expect(apply.disabled).toBe(true);
  fireEvent.click(dialog.getByRole("button", { name: "閉じる" }));
  fireEvent.click(apply);
  expect(applyRename).toHaveBeenCalledTimes(1);
  expect(close).not.toHaveBeenCalled();

  await act(() => reloading.resolve());
  expect(close).toHaveBeenCalledTimes(1);
});

it("プレビュー後に関係するファイルへ下書きができた場合は適用しない", async () => {
  const { dialog, close } = showRename();
  requestPreview(dialog);
  const apply = await dialog.findByRole("button", { name: "名前を変更" });
  const draftKey = JSON.stringify([session, dependency]);
  vi.mocked(getDraft).mockImplementation(async (key) =>
    key === draftKey
      ? { key, base: "export {};", text: "export const draft = 1;", time: 1 }
      : undefined,
  );
  fireEvent.click(apply);

  expect((await dialog.findByRole("alert")).textContent).toContain(
    "未保存の編集があります。保存して差分を確認し直してください。 account.ts",
  );
  expect(applyRename).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole("button", { name: "戻る" }));
  expect(invoke).toHaveBeenCalledWith(
    "cancelTextReplacementPreview",
    session,
    preview.key,
  );
  expect(document.activeElement).toBe(
    dialog.getByRole("textbox", { name: "新しい名前" }),
  );
});

it("適用結果の応答を受け取れないときは再適用を出さず、置換履歴への手順を示す", async () => {
  const { dialog, close, filesChanged } = showRename();
  const reloading = deferred<void>();
  filesChanged.mockReturnValue(reloading.promise);
  applyRename.mockRejectedValue(Error("応答が途切れました"));
  requestPreview(dialog);
  fireEvent.click(await dialog.findByRole("button", { name: "名前を変更" }));

  expect((await dialog.findByRole("alert")).textContent).toContain(
    "「作業ツリー内を検索」の「置換対象を選ぶ」にある「前回の置換結果」",
  );
  expect(dialog.queryByRole("button", { name: "名前を変更" })).toBeNull();
  expect(dialog.queryByRole("button", { name: "差分を確認" })).toBeNull();
  fireEvent.click(dialog.getByText("閉じる", { selector: "button" }));
  expect(filesChanged).toHaveBeenCalledWith([path]);
  expect(close).not.toHaveBeenCalled();
  await act(() => reloading.resolve());
  expect(close).toHaveBeenCalledTimes(1);
});

it("閉じたあとに差分が届いた場合は適用用のプレビューを失効させる", async () => {
  const { dialog, unmount, close } = showRename();
  close.mockImplementation(unmount);
  const preparing = deferred<Preview>();
  pendingPreview.mockReturnValue(preparing.promise);
  await act(async () => {
    requestPreview(dialog);
  });
  expect(pendingPreview).toHaveBeenCalledTimes(1);
  fireEvent.click(dialog.getByRole("button", { name: "キャンセル" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  await act(() => preparing.resolve(preview));
  expect(invoke).toHaveBeenCalledWith(
    "cancelTextReplacementPreview",
    session,
    preview.key,
  );
  expect(applyRename).not.toHaveBeenCalled();
});
