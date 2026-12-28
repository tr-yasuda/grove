// @vitest-environment jsdom
import { webcrypto } from "node:crypto";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { editor } from "monaco-editor/editor/editor.api.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LombokResult } from "../../../src/modules/java/lombokSources.ts";
import { deferred } from "../../../test/deferred.ts";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { FileEditor } from "./FileEditor.tsx";
import { SnippetLibrary } from "./SnippetLibrary.tsx";

vi.mock("./drafts.ts", () => ({
  getDraft: async () => undefined,
  putDraft: async () => false,
}));
vi.mock("./ReadOnlyDiff.tsx", () => ({
  ReadOnlyDiff: ({ before, after }: { before: string; after: string }) => (
    <pre>
      {before}
      {after}
    </pre>
  ),
}));

const source = "@lombok.Getter class Product { private int quantity; }";
const expanded =
  "class Product { public int getQuantity() { return quantity; } }";
const generate = vi.fn<() => Promise<LombokResult>>();
const invoke = vi.fn(async (key: string, ..._args: unknown[]) => {
  if (key === "lombokSource") return generate();
  if (key === "cancelLombokSource") throw Error("IPC was disconnected");
});
const title = "Lombok の生成結果";
const versions = { lombokVersion: "1.18.48", javaVersion: "21" };
const preview = () => screen.getByRole("dialog", { name: title });
const open = () => screen.getByRole("button", { name: title });
const close = () =>
  fireEvent.click(
    within(preview()).getByRole("button", { name: "プレビューを閉じる" }),
  );

function renderEditor(saved = source, path = "Product.java") {
  const save = vi.fn(async () => {});
  const view = render(
    <SnippetLibrary>
      <FileEditor
        session="work"
        path={path}
        after={saved}
        onSave={save}
        openLocation={async () => false}
        structureTreeOpen={false}
        setStructureTreeOpen={() => {}}
      />
    </SnippetLibrary>,
  );
  return { ...view, save };
}

beforeEach(() => {
  generate.mockResolvedValue({
    kind: "expanded",
    before: source,
    after: expanded,
    ...versions,
  });
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("grove", { invoke, on: () => () => {} });
  stubMonacoEnvironment();
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
  };
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

it("Java エディターから生成前後の比較を開き、ソースを保存せずに閉じられる", async () => {
  const { save } = renderEditor();
  await screen.findByText("保存済み");
  const button = open();
  button.focus();
  fireEvent.click(button);
  const dialog = preview();
  expect(await within(dialog).findByText(`${source}${expanded}`)).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith(
    "lombokSource",
    "work",
    "Product.java",
    expect.any(String),
    source,
    expect.stringMatching(/^[a-f0-9]{64}$/),
  );
  expect(within(dialog).getByText("Lombok 1.18.48 · JDK 21")).toBeTruthy();
  close();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(button);
  expect(save).not.toHaveBeenCalled();
});

it("読み取り中に本文が変わると応答を破棄し、開き直した時点の未保存本文を渡す", async () => {
  const delayed = deferred<LombokResult>();
  generate.mockReturnValueOnce(delayed.promise);
  renderEditor();
  await screen.findByText("保存済み");
  fireEvent.click(open());
  await waitFor(() => expect(generate).toHaveBeenCalledOnce());
  const request = invoke.mock.calls.find(
    ([method]) => method === "lombokSource",
  )?.[3];
  const draft = source.replace("quantity", "price");
  act(() => editor.getEditors()[0]?.setValue(draft));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(invoke).toHaveBeenCalledWith("cancelLombokSource", request);
  await act(async () => {
    delayed.resolve({
      kind: "expanded",
      before: source,
      after: expanded,
      ...versions,
    });
  });
  expect(screen.queryByRole("dialog")).toBeNull();
  generate.mockResolvedValueOnce({ kind: "unchanged", ...versions });
  fireEvent.click(open());
  expect(
    await within(preview()).findByText("Lombok による変更はありません。"),
  ).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith(
    "lombokSource",
    "work",
    "Product.java",
    expect.any(String),
    draft,
    expect.any(String),
  );
});

it("設定、実行環境や本文の失敗時に比較を表示せず、原因に合う案内を出す", async () => {
  const outcomes: [LombokResult, RegExp][] = [
    [{ kind: "jarMissing", version: "1.18.48" }, /1.18.48.*GROVE_LOMBOK_JAR/],
    [{ kind: "jarInvalid", version: "1.18.48" }, /JAR を確認できません/],
    [{ kind: "jdk" }, /JDK 17 以降/],
    [{ kind: "diagnostics" }, /Java の構文、作業ツリーの lombok.config/],
    [{ kind: "configImport" }, /lombok.config に import/],
    [{ kind: "configOutside" }, /作業ツリーの外/],
    [{ kind: "configUnreadable" }, /文字コード、ファイルの種類/],
    [{ kind: "changed" }, /ファイルを開き直して/],
    [{ kind: "tooLarge" }, /512 KiB/],
    [{ kind: "busy" }, /別の比較を実行中/],
    [{ kind: "cancelled" }, /生成を中止しました/],
  ];
  renderEditor();
  await screen.findByText("保存済み");
  for (const [result, message] of outcomes) {
    generate.mockResolvedValueOnce(result);
    fireEvent.click(open());
    expect((await within(preview()).findByRole("alert")).textContent).toMatch(
      message,
    );
    expect(within(preview()).queryByText(`${source}${expanded}`)).toBeNull();
    close();
  }
  generate.mockRejectedValueOnce(Error("IPC was disconnected"));
  fireEvent.click(open());
  expect((await within(preview()).findByRole("alert")).textContent).toMatch(
    /生成に失敗しました/,
  );
});

it("UTF-8 で 512 KiB を超える Java は JVM に依頼せずに案内する", async () => {
  renderEditor(`class Product {} /* ${"é".repeat(256 * 1024)} */`);
  await screen.findByText("保存済み");
  fireEvent.click(open());
  expect((await within(preview()).findByRole("alert")).textContent).toMatch(
    /512 KiB/,
  );
  expect(generate).not.toHaveBeenCalled();
});

it("delombok が受け付ける小文字の .java 拡張子でのみ比較を案内する", async () => {
  renderEditor(source, "Product.JAVA");
  await screen.findByText("保存済み");
  expect(screen.queryByRole("button", { name: title })).toBeNull();
});
