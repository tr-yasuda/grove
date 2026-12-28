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
import { editor } from "monaco-editor/editor/editor.api.js";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  ConnectionStatus,
  LanguageResult,
} from "../../../src/modules/lsp/contracts.ts";
import { deferred } from "../../../test/deferred.ts";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { getDraft, putDraft } from "./drafts.ts";
import { FileEditor } from "./FileEditor.tsx";
import { SnippetLibrary } from "./SnippetLibrary.tsx";

vi.mock("./drafts.ts", () => ({ getDraft: vi.fn(), putDraft: vi.fn() }));

const session = "invoices";
const path = "billing/invoice.go";
const source = "package billing\n\nfunc Saved() {}\n";
const draft = "package billing\n\nfunc Draft() {}\n";
const connection = {
  state: "connected",
  id: "go-invoices",
  cwd: "/worktrees/invoices",
  features: ["documentSymbol"],
  config: {
    executable: "/tools/gopls",
    args: [],
    language: "go",
    suffix: ".go",
  },
} satisfies ConnectionStatus;
const invoke = vi.fn<Window["grove"]["invoke"]>();

function declaration(name: "Saved" | "Draft"): LanguageResult {
  return {
    kind: "documentSymbol",
    symbols: [
      {
        name,
        kind: 12,
        range: {
          start: { line: 2, character: 0 },
          end: { line: 2, character: 15 },
        },
        selectionRange: {
          start: { line: 2, character: 5 },
          end: { line: 2, character: 10 },
        },
        children: [],
      },
    ],
  };
}

beforeEach(() => {
  vi.mocked(getDraft).mockResolvedValue(undefined);
  vi.mocked(putDraft).mockResolvedValue(false);
  vi.stubGlobal("grove", { invoke, on: () => () => {} });
  stubMonacoEnvironment();
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
const requests = (method: string) =>
  invoke.mock.calls.filter(([command]) => command === method);

async function openGoFile({
  read = vi.fn(() => Promise.resolve(declaration("Draft"))),
  initial = source,
  status = connection,
}: {
  read?: () => Promise<LanguageResult>;
  initial?: string;
  status?: ConnectionStatus;
} = {}) {
  invoke.mockImplementation(async (method) => {
    if (method === "indentation") return { tabSize: 2, insertSpaces: true };
    if (method === "languageServerStatus") return status;
    if (method === "languageServerSync") return "synced";
    if (method === "languageServerDocumentSymbols") return read();
  });
  function EditorWithStructure() {
    const [structureTreeOpen, setStructureTreeOpen] = useState(false);
    return (
      <FileEditor
        session={session}
        path={path}
        after={initial}
        onSave={async () => {}}
        openLocation={async () => false}
        structureTreeOpen={structureTreeOpen}
        setStructureTreeOpen={setStructureTreeOpen}
      />
    );
  }
  render(
    <SnippetLibrary>
      <EditorWithStructure />
    </SnippetLibrary>,
  );
  await screen.findByText("保存済み");
  const [pane] = editor.getEditors();
  const model = pane?.getModel();
  if (!pane || !model) throw Error("Go エディターを開けませんでした。");
  expect(screen.queryByRole("button", { name: "構造ツリー" })).toBeNull();
  click("言語サーバー");
  await screen.findByText("接続済み");
  return { pane, model };
}

it("対応するサーバーへ未保存の Go 本文を送り、構造ツリーから宣言名の先頭へ移動する", async () => {
  const { pane, model } = await openGoFile();
  act(() => model.setValue(draft));
  click("構造ツリー");
  const tree = within(screen.getByRole("tree", { name: "構造ツリー" }));
  fireEvent.click(await tree.findByRole("treeitem", { name: "Draft" }));

  expect(requests("languageServerDocumentSymbols")).toEqual([
    [
      "languageServerDocumentSymbols",
      "invoices",
      "go-invoices",
      {
        path: "billing/invoice.go",
        text: draft,
        version: model.getVersionId(),
        view: expect.any(Number),
      },
      expect.any(String),
    ],
  ]);
  expect(pane.getPosition()).toMatchObject({ lineNumber: 3, column: 6 });
  expect(pane.hasTextFocus()).toBe(true);
  expect(model.getValue()).toBe(draft);
  expect(tree.queryByRole("treeitem", { name: "Saved" })).toBeNull();
  fireEvent.keyDown(screen.getByRole("tree", { name: "構造ツリー" }), {
    key: "Escape",
  });
  expect(screen.queryByRole("tree", { name: "構造ツリー" })).toBeNull();
  expect(requests("languageServerCancelQuery")).toEqual([]);
});

it("編集前の問い合わせを中止し、再試行で現在の宣言が出た後に古い応答を受けても表示を保つ", async () => {
  const outdated = deferred<LanguageResult>();
  const read = vi
    .fn<() => Promise<LanguageResult>>()
    .mockReturnValueOnce(outdated.promise)
    .mockResolvedValueOnce({ kind: "failed" })
    .mockResolvedValueOnce(declaration("Draft"));
  const { model } = await openGoFile({ read });
  click("構造ツリー");
  expect(await screen.findByText("宣言を読み込み中…")).toBeTruthy();
  const first = requests("languageServerDocumentSymbols")[0];
  expect(first).toEqual([
    "languageServerDocumentSymbols",
    session,
    "go-invoices",
    expect.objectContaining({ path, text: source }),
    expect.any(String),
  ]);

  act(() => model.setValue(draft));
  expect(await screen.findByText("構造を取得できません。")).toBeTruthy();
  expect(requests("languageServerCancelQuery")).toEqual([
    ["languageServerCancelQuery", session, "go-invoices", first.at(-1)],
  ]);
  const tree = within(screen.getByRole("tree", { name: "構造ツリー" }));
  expect(tree.queryAllByRole("treeitem")).toEqual([]);
  click("再試行");
  expect(await tree.findByRole("treeitem", { name: "Draft" })).toBeTruthy();
  await act(() => outdated.resolve(declaration("Saved")));
  expect(
    tree.getAllByRole("treeitem").map((row) => row.getAttribute("aria-label")),
  ).toEqual(["Draft"]);
  expect(
    requests("languageServerDocumentSymbols")
      .slice(1)
      .map((request) => request[3]),
  ).toEqual([
    expect.objectContaining({
      path,
      text: draft,
      version: model.getVersionId(),
    }),
    expect.objectContaining({
      path,
      text: draft,
      version: model.getVersionId(),
    }),
  ]);
});

it("言語サーバーが宣言の取得に対応していないファイルでは、構造ツリーを開けない", async () => {
  await openGoFile({ status: { ...connection, features: ["definition"] } });
  expect(screen.queryByRole("button", { name: "構造ツリー" })).toBeNull();
  expect(requests("languageServerDocumentSymbols")).toEqual([]);
});

it("Go の未保存の本文がサーバーに送れるバイト数を超えた場合は、本文を保って再試行できる", async () => {
  const { model } = await openGoFile();
  const large = source + "// " + "請".repeat(350_000) + "\n";
  act(() => model.setValue(large));
  click("構造ツリー");
  expect(await screen.findByText("構造を取得できません。")).toBeTruthy();
  expect(requests("languageServerDocumentSymbols")).toEqual([]);
  expect(model.getValue()).toBe(large);
  act(() => model.setValue(draft));
  const tree = within(screen.getByRole("tree", { name: "構造ツリー" }));
  await waitFor(() =>
    expect(tree.getByRole("treeitem", { name: "Draft" })).toBeTruthy(),
  );
  expect(requests("languageServerDocumentSymbols")).toEqual([
    [
      "languageServerDocumentSymbols",
      session,
      "go-invoices",
      expect.objectContaining({ path, text: draft }),
      expect.any(String),
    ],
  ]);
});
