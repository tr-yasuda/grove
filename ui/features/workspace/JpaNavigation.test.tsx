// @vitest-environment jsdom
import { createHash, webcrypto } from "node:crypto";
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
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { JpaResult } from "../../../src/modules/java/jpaDeclarations.ts";
import type {
  JpaProjectDeclaration,
  JpaProjectResult,
} from "../../../src/modules/java/jpaProject.ts";
import { deferred } from "../../../test/deferred.ts";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { getDraft, putDraft } from "../editor/drafts.ts";
import { SnippetLibrary } from "../editor/SnippetLibrary.tsx";
import { EditorCanvas } from "./EditorCanvas.tsx";
import { useWorkspace } from "./useWorkspace.ts";

vi.mock("../editor/drafts.ts", () => ({
  getDraft: vi.fn(),
  putDraft: vi.fn(),
}));

// XML の診断 Worker は JPA の IPC 解析とは別に起動する。
vi.mock("../editor/validate.worker.ts?worker", () => ({
  default: class {
    postMessage() {}
    terminate() {}
  },
}));

const billingWorkspaceId = "billing";
const xmlPath = "active/resources/orm.xml";
const javaPath = "active/src/store/Order.java";
const duplicatePath = "archive/src/store/Order.java";
const xml = `<entity-mappings xmlns="https://jakarta.ee/xml/ns/persistence/orm">
  <entity class="store.Order" metadata-complete="true"/>
</entity-mappings>
`;
const java = "package store;\n  @jakarta.persistence.Entity class Order {}\n";
const title = "JPA の宣言";

beforeAll(async () => {
  await import("monaco-editor/nls/lang/ja.js");
  await import("./Code.tsx");
});

beforeEach(() => {
  stubMonacoEnvironment();
  vi.stubGlobal("crypto", webcrypto);
  vi.mocked(getDraft).mockResolvedValue(undefined);
  vi.mocked(putDraft).mockResolvedValue(false);
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Workspace() {
  const { canvas } = useWorkspace();
  return (
    <SnippetLibrary>
      <EditorCanvas canvas={canvas} split />
    </SnippetLibrary>
  );
}

async function openFile(
  path: string,
  source: string,
  reply: Window["grove"]["invoke"],
) {
  localStorage.setItem("selected", JSON.stringify(path));
  localStorage.setItem("editing", "true");
  const invoke = vi.fn<Window["grove"]["invoke"]>(
    async (operation, ...args) => {
      switch (operation) {
        case "list":
          return [{ id: billingWorkspaceId, base: "head", state: "completed" }];
        case "detail":
          return { events: [], asks: [], notes: [], points: [] };
        case "inspect":
          return {
            rev: "head",
            files: [path, javaPath, duplicatePath, xmlPath],
            branches: [],
            trees: [],
          };
        case "readEditorText":
          if (args[0] === billingWorkspaceId && args[1] === path) return source;
          throw Error("編集中のファイルと異なるパスを読み込みました。");
        case "changes":
          return [];
        case "javaRunState":
        case "nodeRunState":
          return undefined;
        default:
          return reply(operation, ...args);
      }
    },
  );
  vi.stubGlobal("grove", { invoke, on: () => () => {} });
  await act(async () => {
    render(<Workspace />);
  });
  await screen.findByText("保存済み");
  return invoke;
}

function activeEditor() {
  const [pane] = editor.getEditors();
  if (!pane) throw Error("エディターを開けませんでした。");
  return pane;
}

function prepend(text: string) {
  act(() => {
    const pane = activeEditor();
    pane.setPosition({ lineNumber: 1, column: 1 });
    pane.trigger("keyboard", "type", { text });
  });
}

function click(name: string | RegExp) {
  fireEvent.click(screen.getByRole("button", { name }));
}

function declarationPanel() {
  return within(screen.getByRole("region", { name: title }));
}

function expectPosition(lineNumber: number, column: number) {
  expect(activeEditor().getPosition()).toMatchObject({ lineNumber, column });
}

function expectCurrentFile(path: string, source: string) {
  expect(localStorage.getItem("selected")).toBe(JSON.stringify(path));
  expect(activeEditor().getValue()).toBe(source);
}

it.each([
  {
    path: javaPath,
    source: java,
    prefix: "// draft\n",
    kind: "Entity",
    label: "@Entity",
    fileName: "Order.java",
  },
  {
    path: xmlPath,
    source: xml,
    prefix: "<!-- draft -->\n",
    kind: "entity",
    label: "<entity>",
    fileName: "orm.xml",
  },
] as const)(
  "$fileName の解析に失敗しても未保存の本文を保ち、再試行して宣言行へ移動する",
  async ({ path, source, prefix, kind, label, fileName }) => {
    const pending = deferred<JpaResult>();
    const inspect = vi
      .fn()
      .mockRejectedValueOnce(Error("解析に失敗しました。"))
      .mockReturnValueOnce(pending.promise);
    const invoke = await openFile(path, source, async (operation) => {
      if (operation === "jpaDeclarations") return inspect();
      throw Error(operation);
    });
    prepend(prefix);
    const position = activeEditor().getPosition();
    click(title);
    await screen.findByText(/解析できませんでした。対象ディレクトリ/);
    expectCurrentFile(path, prefix + source);
    expect(activeEditor().getPosition()).toEqual(position);

    click("このファイル");
    expect(
      declarationPanel().getByText("JPA の宣言を解析しています…"),
    ).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith(
      "jpaDeclarations",
      expect.any(String),
      prefix + source,
      fileName,
    );
    await act(async () =>
      pending.resolve({
        kind: "declarations",
        declarations: [
          { kind, line: 3, owner: "store.Order", member: "", name: "" },
        ],
      }),
    );
    click(`${label} · store.Order · （3 行）`);
    expectPosition(3, 3);
    expectCurrentFile(path, prefix + source);
    expect(screen.getByText("未保存")).toBeTruthy();
    expect(
      invoke.mock.calls.some(
        ([operation]) =>
          operation === "write" || operation === "readWorktreeLocation",
      ),
    ).toBe(false);

    const region = screen.getByRole("region", { name: title });
    fireEvent.keyDown(region, { key: "Escape", isComposing: true });
    expect(screen.getByRole("region", { name: title })).toBe(region);
    fireEvent.keyDown(region, { key: "Escape" });
    expect(screen.queryByRole("region", { name: title })).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: title }),
    );
  },
);

it("解析中の追記で一覧を閉じ、遅れた解析結果が新しい一覧を上書きしない", async () => {
  const previous = deferred<JpaResult>();
  const draft = "// draft\n" + java;
  const invoke = await openFile(
    javaPath,
    java,
    async (operation, _id, source) => {
      if (operation === "cancelJpaInspection") return undefined;
      if (operation !== "jpaDeclarations") throw Error(operation);
      if (source === java) return previous.promise;
      if (source === draft)
        return {
          kind: "declarations",
          declarations: [
            {
              kind: "Entity",
              line: 3,
              owner: "store.Order",
              member: "",
              name: "",
            },
          ],
        } satisfies JpaResult;
      throw Error("解析本文がエディターと一致しません。");
    },
  );
  click(title);
  await screen.findByText("JPA の宣言を解析しています…");
  const request = invoke.mock.calls.find(
    ([operation]) => operation === "jpaDeclarations",
  );
  expect(request).toEqual([
    "jpaDeclarations",
    expect.any(String),
    java,
    "Order.java",
  ]);
  prepend("// draft\n");
  expect(screen.queryByRole("region", { name: title })).toBeNull();
  expect(invoke).toHaveBeenCalledWith("cancelJpaInspection", request?.[1]);

  click(title);
  const latest = await screen.findByRole("button", {
    name: "@Entity · store.Order · （3 行）",
  });
  await act(async () =>
    previous.resolve({
      kind: "declarations",
      declarations: [
        { kind: "Entity", line: 2, owner: "store.Order", member: "", name: "" },
      ],
    }),
  );
  expect(
    screen.queryByRole("button", { name: "@Entity · store.Order · （2 行）" }),
  ).toBeNull();
  fireEvent.click(latest);
  expectPosition(3, 3);
  expectCurrentFile(javaPath, draft);
  expect(screen.getByText("未保存")).toBeTruthy();
});

const version = (text: string) =>
  createHash("sha256").update(text).digest("hex");
const archiveJava = "package store;\n\nclass Order {}\n";
const updatedArchiveJava = "// extra line\n" + archiveJava;
const archiveLocation = {
  path: duplicatePath,
  line: 3,
  version: version(archiveJava),
};
const updatedArchiveLocation = {
  path: duplicatePath,
  line: 4,
  version: version(updatedArchiveJava),
};

function projectResult({
  candidates = [
    { path: javaPath, line: 2, version: version(java) },
    archiveLocation,
  ],
  javaUnavailable = false,
  skipped = 0,
  source = xml,
  line = 2,
}: {
  candidates?: JpaProjectDeclaration["candidates"];
  javaUnavailable?: boolean;
  skipped?: number;
  source?: string;
  line?: number;
} = {}): Extract<JpaProjectResult, { kind: "project" }> {
  return {
    kind: "project",
    javaUnavailable,
    skipped,
    declarations: [
      {
        kind: "entity",
        line,
        owner: "store.Order",
        name: "",
        member: "",
        metadataComplete: true,
        path: xmlPath,
        version: version(source),
        candidates,
      },
    ],
  };
}

it("XML の同名候補をパスで区別し、移動先を読み込めなかった場合は再検索した版の行を開く", async () => {
  const search = vi
    .fn()
    .mockResolvedValueOnce(projectResult())
    .mockResolvedValueOnce(
      projectResult({ candidates: [updatedArchiveLocation] }),
    );
  const readLocation = vi
    .fn()
    .mockRejectedValueOnce(Error("EACCES"))
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce({ content: updatedArchiveJava });
  const invoke = await openFile(xmlPath, xml, async (operation, ...args) => {
    if (operation === "jpaDeclarations")
      return { kind: "declarations", declarations: [] };
    if (operation === "searchJpaDeclarations") return search(...args);
    if (operation === "readWorktreeLocation") return readLocation(...args);
    throw Error(operation);
  });
  click(title);
  await screen.findByText("このファイルに JPA の宣言が見つかりません。");
  click("作業ツリーを検索");
  const candidates = within(
    await screen.findByRole("list", { name: "Java ソース候補" }),
  );
  expect(
    candidates.getAllByRole("button").map(({ textContent }) => textContent),
  ).toEqual([`${javaPath} （2 行）`, `${duplicatePath} （3 行）`]);
  const target = candidates.getByRole("button", {
    name: `${duplicatePath} （3 行）`,
  });
  const xmlPosition = activeEditor().getPosition();
  fireEvent.click(target);
  expect((await declarationPanel().findByRole("alert")).textContent).toContain(
    "ファイルを読み込めませんでした。",
  );
  expectCurrentFile(xmlPath, xml);
  expect(activeEditor().getPosition()).toEqual(xmlPosition);

  fireEvent.click(target);
  await declarationPanel().findByText(
    "ファイルが変更されたか、行が存在しません。再検索してください。",
  );
  expectCurrentFile(xmlPath, xml);
  expect(activeEditor().getPosition()).toEqual(xmlPosition);
  expect(readLocation.mock.calls).toEqual([
    [{ session: billingWorkspaceId, ...archiveLocation }],
    [{ session: billingWorkspaceId, ...archiveLocation }],
  ]);

  click("作業ツリーを検索");
  expect(invoke).toHaveBeenCalledWith(
    "searchJpaDeclarations",
    billingWorkspaceId,
    expect.any(String),
    { path: xmlPath, source: xml, directory: undefined },
  );
  expect(declarationPanel().queryByRole("alert")).toBeNull();
  fireEvent.click(
    await screen.findByRole("button", { name: `${duplicatePath} （4 行）` }),
  );
  await waitFor(() => expectCurrentFile(duplicatePath, updatedArchiveJava));
  expectPosition(4, 1);
  expect(readLocation).toHaveBeenLastCalledWith({
    session: billingWorkspaceId,
    ...updatedArchiveLocation,
  });
  expect(screen.queryByRole("region", { name: title })).toBeNull();
});

it("Java の移動先を読み込み中に XML を追記すると、追記を残し、保存と再検索の後に移動できる", async () => {
  const pending = deferred<{ content: string }>();
  const prefix = "<!-- draft -->\n";
  const draft = prefix + xml;
  const readLocation = vi
    .fn()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce({ content: archiveJava });
  const invoke = await openFile(xmlPath, xml, async (operation, ...args) => {
    switch (operation) {
      case "jpaDeclarations": {
        const { declarations } = projectResult();
        return { kind: "declarations", declarations };
      }
      case "searchJpaDeclarations":
        return (args[2] as { source?: string }).source === draft
          ? projectResult({ source: draft, line: 3 })
          : projectResult();
      case "readWorktreeLocation":
        return readLocation(...args);
      case "write":
        return undefined;
      default:
        throw Error(operation);
    }
  });
  click(title);
  await screen.findByRole("button", {
    name: "<entity> · store.Order · metadata-complete · （2 行）",
  });
  click("作業ツリーを検索");
  const row = await screen.findByRole("button", {
    name: /<entity> · store\.Order · metadata-complete · （2 行）\s*active\/resources\/orm\.xml/,
  });
  fireEvent.click(row);
  expectPosition(2, 3);
  const candidate = `${duplicatePath} （3 行）`;
  click(candidate);
  expect(readLocation).toHaveBeenCalledExactlyOnceWith({
    session: billingWorkspaceId,
    ...archiveLocation,
  });
  prepend(prefix);
  await act(async () => pending.resolve({ content: archiveJava }));
  expectCurrentFile(xmlPath, draft);
  expect(screen.getByText("未保存")).toBeTruthy();
  expect(screen.queryByRole("region", { name: title })).toBeNull();
  expect(invoke.mock.calls.some(([operation]) => operation === "write")).toBe(
    false,
  );

  click(title);
  click("作業ツリーを検索");
  fireEvent.click(await screen.findByRole("button", { name: candidate }));
  expect((await declarationPanel().findByRole("alert")).textContent).toBe(
    "編集中のファイルを保存してから、もう一度検索してください。",
  );
  expect(readLocation).toHaveBeenCalledTimes(1);
  expectCurrentFile(xmlPath, draft);

  click("保存");
  await screen.findByText("保存済み");
  expect(invoke).toHaveBeenCalledWith(
    "write",
    billingWorkspaceId,
    xmlPath,
    xml,
    draft,
  );
  click("作業ツリーを検索");
  expect(invoke).toHaveBeenCalledWith(
    "searchJpaDeclarations",
    billingWorkspaceId,
    expect.any(String),
    {
      path: xmlPath,
      source: draft,
      directory: undefined,
    },
  );
  fireEvent.click(await screen.findByRole("button", { name: candidate }));
  await waitFor(() => expectCurrentFile(duplicatePath, archiveJava));
  expectPosition(3, 1);
});

it("Java を解析できない場合も、検索範囲を修正して XML の宣言を絞り込める", async () => {
  const path = "README.md";
  const source = "# Order\n";
  const search = vi
    .fn()
    .mockResolvedValueOnce({ kind: "projectMissingDirectory" })
    .mockResolvedValueOnce(
      projectResult({ candidates: [], javaUnavailable: true, skipped: 1 }),
    );
  const invoke = await openFile(path, source, async (operation, ...args) => {
    if (operation === "searchJpaDeclarations") return search(...args);
    if (
      operation === "readWorktreeLocation" &&
      (args[0] as { path: string }).path === xmlPath
    )
      return { content: xml };
    throw Error(operation);
  });
  click(title);
  expect(
    declarationPanel().queryByRole("button", { name: "このファイル" }),
  ).toBeNull();
  const directory = declarationPanel().getByRole("textbox", {
    name: "対象ディレクトリ（任意）",
  });
  fireEvent.change(directory, { target: { value: "missing" } });
  click("作業ツリーを検索");
  await screen.findByText("作業ツリー内に対象ディレクトリが見つかりません。");
  expectCurrentFile(path, source);

  fireEvent.change(directory, { target: { value: "active///" } });
  click("作業ツリーを検索");
  await screen.findByText(/Java を解析できませんでした。/);
  expect(
    declarationPanel().getByText(/1 ファイルをスキップしました。/),
  ).toBeTruthy();
  expect(search.mock.calls).toEqual([
    [
      billingWorkspaceId,
      expect.any(String),
      { path, directory: "missing", source: undefined },
    ],
    [
      billingWorkspaceId,
      expect.any(String),
      { path, directory: "active", source: undefined },
    ],
  ]);
  const filter = declarationPanel().getByRole("textbox", {
    name: "宣言を絞り込む",
  });
  fireEvent.change(filter, { target: { value: "archived" } });
  expect(
    declarationPanel().getByText("該当する JPA の宣言がありません。"),
  ).toBeTruthy();
  expect(
    declarationPanel().queryByRole("button", { name: /store\.Order/ }),
  ).toBeNull();

  fireEvent.change(filter, { target: { value: "  RESOURCES/orm.xml " } });
  click(/store\.Order.*orm\.xml/);
  await waitFor(() => expectCurrentFile(xmlPath, xml));
  expect(invoke).toHaveBeenCalledWith("readWorktreeLocation", {
    session: billingWorkspaceId,
    path: xmlPath,
    line: 2,
    version: version(xml),
  });
  expectPosition(2, 1);
});

it.each([
  ["syntax", "構文エラーを修正して開き直してください。"],
  ["tooMany", "JPA の宣言が上限の 512 件を超えています。"],
  ["busy", "JPA の解析が混み合っています。もう一度試してください。"],
  ["cancelled", "JPA の解析を取り消しました。"],
])(
  "Java の解析が %s で止まった理由を示し、再試行時には現在の宣言を表示する",
  async (kind, message) => {
    const inspect = vi
      .fn()
      .mockResolvedValueOnce({ kind })
      .mockResolvedValueOnce({
        kind: "declarations",
        declarations: [
          {
            kind: "Entity",
            line: 2,
            owner: "store.Order",
            member: "",
            name: "",
          },
        ],
      });
    await openFile(javaPath, java, async (operation) => {
      if (operation === "jpaDeclarations") return inspect();
      throw Error(operation);
    });
    click(title);
    await screen.findByText(message);
    expectCurrentFile(javaPath, java);

    click("このファイル");
    fireEvent.click(
      await screen.findByRole("button", {
        name: "@Entity · store.Order · （2 行）",
      }),
    );
    expect(declarationPanel().queryByText(message)).toBeNull();
    expectPosition(2, 3);
  },
);

it.each([
  ["projectTooLarge", "対象ファイルが 1,024 件か合計 16 MiB を超えています。"],
  ["projectTooMany", "JPA の宣言または Java ソース候補が上限を超えています。"],
])(
  "作業ツリー検索の %s から、範囲を絞って宣言を開ける",
  async (kind, message) => {
    const path = "README.md";
    const source = "# Order\n";
    const search = vi
      .fn()
      .mockResolvedValueOnce({ kind })
      .mockResolvedValueOnce(projectResult({ candidates: [] }));
    const invoke = await openFile(path, source, async (operation, ...args) => {
      if (operation === "searchJpaDeclarations") return search(...args);
      if (operation === "readWorktreeLocation") return { content: xml };
      throw Error(operation);
    });
    click(title);
    click("作業ツリーを検索");
    await screen.findByText(message + "対象ディレクトリを指定してください。");
    expectCurrentFile(path, source);

    fireEvent.change(
      declarationPanel().getByRole("textbox", {
        name: "対象ディレクトリ（任意）",
      }),
      { target: { value: "active" } },
    );
    click("作業ツリーを検索");
    expect(invoke).toHaveBeenCalledWith(
      "searchJpaDeclarations",
      billingWorkspaceId,
      expect.any(String),
      { path, source: undefined, directory: "active" },
    );
    fireEvent.click(
      await screen.findByRole("button", { name: /store\.Order.*orm\.xml/ }),
    );
    await waitFor(() => expectCurrentFile(xmlPath, xml));
    expectPosition(2, 1);
  },
);

it("大きすぎる現在の本文を解析に送らず、別ファイルの宣言は検索できる", async () => {
  const source = java + ("// " + "x".repeat(128) + "\n").repeat(4_096);
  const invoke = await openFile(javaPath, source, async (operation) => {
    if (operation === "searchJpaDeclarations")
      return projectResult({ candidates: [], skipped: 1 });
    if (operation === "readWorktreeLocation") return { content: xml };
    throw Error(operation);
  });
  click(title);
  await screen.findByText("512 KiB を超えるファイルは解析できません。");
  expect(
    invoke.mock.calls.some(([operation]) => operation === "jpaDeclarations"),
  ).toBe(false);
  expectCurrentFile(javaPath, source);

  click("作業ツリーを検索");
  expect(invoke).toHaveBeenCalledWith(
    "searchJpaDeclarations",
    billingWorkspaceId,
    expect.any(String),
    { path: javaPath, source: undefined, directory: undefined },
  );
  fireEvent.click(
    await screen.findByRole("button", { name: /store\.Order.*orm\.xml/ }),
  );
  await waitFor(() => expectCurrentFile(xmlPath, xml));
});

it.each([
  [
    { kind: "jakartaFindOutsideRoot" },
    "モジュールの src/main/java にある Jakarta Data リポジトリーを開いてください。",
  ],
  [
    { kind: "unresolved" },
    "Java の型や宣言を一意に特定できませんでした。同名の型や構文を確認して再検索してください。",
  ],
  [
    { kind: "jakartaFindTooLarge" },
    "同じモジュールの Java ファイルが 1,024 件、または合計 16 MiB を超えています。",
  ],
  [
    { kind: "jakartaFindTooMany" },
    "Jakarta Data の @Find から開ける候補が上限の 512 件を超えています。",
  ],
  [
    { kind: "jakartaFindIncomplete" },
    "同じモジュールに解析できない Java ファイルがあります。構文やファイルサイズを確認して再検索してください。",
  ],
  [
    { kind: "jakartaFind", matches: [] },
    "Java フィールドを特定できる Jakarta Data の @Find 引数がありません。",
  ],
])(
  "@Find の候補を開けない状態 %o では理由を表示し、開いている本文を保つ",
  async (result, message) => {
    await openFile(javaPath, java, async (operation) => {
      if (operation === "jpaDeclarations")
        return { kind: "declarations", declarations: [] };
      if (operation === "searchJakartaFindFields") return result;
      throw Error(operation);
    });
    click(title);
    click("Jakarta Data の @Find 引数を調べる");
    await screen.findByText(message);
    expectCurrentFile(javaPath, java);
    fireEvent.keyDown(screen.getByRole("region", { name: title }), {
      key: "Escape",
    });
    expect(screen.queryByRole("region", { name: title })).toBeNull();
  },
);

it("編集中の @Find の結果を閉じ、再検索では引数名で照合した候補を表示する", async () => {
  const path = "billing/src/main/java/InvoiceRepository.java";
  const fieldPath = "billing/src/main/java/Invoice.java";
  const source =
    "@jakarta.data.repository.Repository interface InvoiceRepository {}\n";
  const fieldSource = "class Invoice {\n  String invoiceNumber;\n}\n";
  const snapshot = {
    path,
    directory: "billing/src/main/java",
    purpose: "jakartaFind",
    version: version("module-snapshot"),
  } as const;
  const findMatches = {
    kind: "jakartaFind",
    snapshot,
    matches: [
      {
        method: "lookup",
        methodLine: 1,
        parameter: "invoiceNumber",
        mappedBy: "parameterName",
        field: "invoiceNumber",
        line: 2,
        path: fieldPath,
        version: version(fieldSource),
      },
    ],
  } as const;
  const delayed = deferred<typeof findMatches>();
  let requestCount = 0;
  const invoke = await openFile(path, source, async (operation) => {
    if (operation === "jpaDeclarations")
      return { kind: "declarations", declarations: [] };
    if (operation === "searchJakartaFindFields") {
      if (requestCount++ === 0) return delayed.promise;
      return findMatches;
    }
    if (operation === "cancelJpaInspection") return undefined;
    throw Error(operation);
  });
  click(title);
  click("Jakarta Data の @Find 引数を調べる");
  const pendingRequest = invoke.mock.calls.find(
    ([operation]) => operation === "searchJakartaFindFields",
  );
  expect(pendingRequest).toEqual([
    "searchJakartaFindFields",
    billingWorkspaceId,
    expect.any(String),
    { path, source },
  ]);
  prepend("// draft\n");
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: title })).toBeNull(),
  );
  expect(invoke).toHaveBeenCalledWith(
    "cancelJpaInspection",
    pendingRequest?.[2],
  );
  await act(async () => delayed.resolve(findMatches));
  expect(screen.queryByRole("region", { name: title })).toBeNull();

  click(title);
  click("Jakarta Data の @Find 引数を調べる");
  const candidate = await screen.findByRole("button", {
    name: /invoiceNumber → invoiceNumber.*Invoice\.java.*2 行.*Java ソース候補/u,
  });
  expect(invoke).toHaveBeenCalledWith(
    "searchJakartaFindFields",
    billingWorkspaceId,
    expect.any(String),
    { path, source: "// draft\n" + source },
  );
  await screen.findByText(/javac -parameters/u);
  fireEvent.click(candidate);
  expect((await declarationPanel().findByRole("alert")).textContent).toBe(
    "編集中のファイルを保存してから、もう一度検索してください。",
  );
  expect(
    invoke.mock.calls.some(
      ([operation]) => operation === "readWorktreeLocation",
    ),
  ).toBe(false);
  expectCurrentFile(path, "// draft\n" + source);
});

it("@By の候補を開く時点で別の Java ファイルが変わったら、検索し直してから移動する", async () => {
  const declareFind = "Jakarta Data の @Find 引数を調べる";
  const candidateName = /number → invoiceNumber.*Order\.java.*2 行.*@By/u;
  const snapshot = {
    path: javaPath,
    directory: "active/src/main/java",
    purpose: "jakartaFind",
    version: version("latest scope"),
  };
  let refresh = false;
  const invoke = await openFile(javaPath, java, async (operation) => {
    if (operation === "jpaDeclarations")
      return { kind: "declarations", declarations: [] };
    if (operation === "searchJakartaFindFields")
      return {
        kind: "jakartaFind",
        snapshot,
        matches: [
          {
            method: "lookup",
            methodLine: 2,
            parameter: "number",
            mappedBy: "by",
            field: "invoiceNumber",
            line: 2,
            path: duplicatePath,
            version: version(java),
          },
        ],
      };
    if (operation === "readWorktreeLocation")
      return refresh ? { content: java } : undefined;
    throw Error(operation);
  });
  click(title);
  click(declareFind);
  fireEvent.click(await screen.findByRole("button", { name: candidateName }));
  expect((await declarationPanel().findByRole("alert")).textContent).toBe(
    "検索後に Java ファイルが変わりました。Jakarta Data の @Find 引数を調べ直してください。開いているリポジトリーを外部で変更した場合は、先に「変更を再読み込み」を押してください。",
  );
  expectCurrentFile(javaPath, java);
  expect(invoke).toHaveBeenCalledWith("readWorktreeLocation", {
    session: billingWorkspaceId,
    line: 2,
    path: duplicatePath,
    version: version(java),
    javaSnapshot: snapshot,
  });
  refresh = true;
  click(declareFind);
  fireEvent.click(await screen.findByRole("button", { name: candidateName }));
  await waitFor(() => expectCurrentFile(duplicatePath, java));
  expectPosition(2, 1);
});

it("名前付き HQL の移動先を表示し、本文への入力で古いパネルを閉じる", async () => {
  const path = "catalog/src/main/java/BookQueries.java";
  const fieldPath = "catalog/src/main/java/Book.java";
  const source =
    '@org.hibernate.annotations.NamedQuery(name="Book.search", query="from Book b where b.title like :q")\nclass BookQueries {}\n';
  const snapshot = {
    path,
    directory: "catalog/src/main/java",
    version: version("HQL scope"),
    purpose: "hql",
  };
  const invoke = await openFile(path, source, async (operation) => {
    if (operation === "jpaDeclarations")
      return { kind: "declarations", declarations: [] };
    if (operation === "searchHqlDeclarations")
      return {
        kind: "hql",
        snapshot,
        queries: [
          {
            name: "Book.search",
            line: 1,
            entity: {
              name: "Book",
              path: fieldPath,
              line: 1,
              version: version(java),
            },
            attributes: [
              {
                name: "title",
                path: fieldPath,
                line: 2,
                version: version(java),
              },
            ],
          },
        ],
      };
    if (operation === "readWorktreeLocation") return undefined;
    throw Error(operation);
  });
  click(title);
  click("名前付き HQL の宣言先を調べる");
  await declarationPanel().findByText(/Book\.search.*1 行/u);
  expect(invoke).toHaveBeenCalledWith(
    "searchHqlDeclarations",
    billingWorkspaceId,
    expect.any(String),
    { path, source },
  );
  click(/title.*Book\.java.*2 行/u);
  expect((await declarationPanel().findByRole("alert")).textContent).toContain(
    "名前付き HQL の宣言先を調べ直してください。",
  );
  expect(invoke).toHaveBeenCalledWith("readWorktreeLocation", {
    session: billingWorkspaceId,
    path: fieldPath,
    line: 2,
    version: version(java),
    javaSnapshot: snapshot,
  });
  prepend("// draft\n");
  expect(screen.queryByRole("region", { name: title })).toBeNull();
  expectCurrentFile(path, "// draft\n" + source);
});

it("名前付き HQL の宣言先が見つからない場合に候補の範囲と検索結果を表示する", async () => {
  const path = "catalog/src/main/java/BookQueries.java";
  await openFile(path, java, async (operation) => {
    if (operation === "jpaDeclarations")
      return { kind: "declarations", declarations: [] };
    if (operation === "searchHqlDeclarations")
      return {
        kind: "hql",
        queries: [],
        snapshot: {
          path,
          directory: "catalog/src/main/java",
          version: version(java),
          purpose: "hql",
        },
      };
    throw Error(operation);
  });
  click(title);
  click("名前付き HQL の宣言先を調べる");
  await declarationPanel().findByText(
    "Java の宣言先を特定できる名前付き HQL がありません。",
  );
  expect(
    declarationPanel().getByText(/依存 JAR や XML/u).textContent,
  ).toContain("依存 JAR や XML のマッピングは確認していません。");
  expectCurrentFile(path, java);
});

it("エンティティ名が未解決なら宣言候補を出さず名前の定義場所を案内する", async () => {
  const path = "catalog/src/main/java/BookQueries.java";
  await openFile(path, java, async (operation) => {
    if (operation === "jpaDeclarations")
      return { kind: "declarations", declarations: [] };
    if (operation === "searchHqlDeclarations")
      return { kind: "hqlUnknownEntityName" };
    throw Error(operation);
  });
  click(title);
  click("名前付き HQL の宣言先を調べる");
  expect(
    (await declarationPanel().findByText(/@Entity の name を確認できません/u))
      .textContent,
  ).toContain("src/main/java");
  expectCurrentFile(path, java);
});
