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
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { SnippetLibrary } from "../editor/SnippetLibrary.tsx";
import * as drafts from "../editor/drafts.ts";
import { it, expect, afterEach, beforeEach, beforeAll, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { createHash, webcrypto } from "node:crypto";
import type { JfrResult } from "../../../src/modules/jfr/profile.ts";
import type {
  BundleReport,
  BundleValue,
} from "../../../src/modules/resourceBundles/contracts.ts";
import { RECENT_FILES_KEY } from "../../shared/reviewStorage.ts";
import { EditorCanvas } from "./EditorCanvas.tsx";
import { useWorkspace } from "./useWorkspace.ts";

beforeAll(async () => {
  await import("monaco-editor/nls/lang/ja.js");
  await import("./Code.tsx");
});
beforeEach(stubMonacoEnvironment);

const dialog = HTMLDialogElement.prototype;
const showModal = Object.getOwnPropertyDescriptor(dialog, "showModal");
const closeDialog = Object.getOwnPropertyDescriptor(dialog, "close");
function stubDialog() {
  Object.assign(dialog, {
    showModal(this: HTMLDialogElement) {
      this.open = true;
    },
    close(this: HTMLDialogElement) {
      this.open = false;
    },
  });
}
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (showModal) Object.defineProperty(dialog, "showModal", showModal);
  else Reflect.deleteProperty(dialog, "showModal");
  if (closeDialog) Object.defineProperty(dialog, "close", closeDialog);
  else Reflect.deleteProperty(dialog, "close");
});

function Harness() {
  const { canvas, openView } = useWorkspace();
  return (
    <>
      <button type="button" onClick={() => openView(true, "legacy.txt")}>
        Open legacy text
      </button>
      <button type="button" onClick={() => openView(true, "icon.png")}>
        Open image
      </button>
      <button type="button" onClick={() => openView(true, "first.jfr")}>
        Open first JFR
      </button>
      <button type="button" onClick={() => openView(true, "second.jfr")}>
        Open second JFR
      </button>
      <button type="button" onClick={() => openView(true, "sample.class")}>
        Open class
      </button>
      <button type="button" onClick={() => openView(true, "library.jar")}>
        Open JAR
      </button>
      <SnippetLibrary>
        <EditorCanvas canvas={canvas} split />
      </SnippetLibrary>
    </>
  );
}

const checkout = { rev: "tip", files: ["icon.png"], branches: [], trees: [] };

function renderWorkspace(
  inspection: Promise<typeof checkout> | typeof checkout,
  readImage?: () => Promise<string>,
  extension?: Window["grove"]["invoke"],
) {
  localStorage.setItem("current", JSON.stringify("alpha"));
  window.grove = {
    on: () => () => {},
    invoke: async (method, ...args) => {
      switch (method) {
        case "list":
          return [{ id: "alpha", base: "head", state: "completed" }];
        case "detail":
          return { events: [], asks: [], notes: [], points: [] };
        case "inspect":
          return inspection;
        case "changes":
          return [];
        case "javaRunState":
        case "nodeRunState":
          return undefined;
        case "image":
          if (!readImage) throw new Error(method);
          return readImage();
        default:
          if (extension) return extension(method, ...args);
          throw new Error(method);
      }
    },
  };
  return within(render(<Harness />).container);
}

async function expectLegacyText(text: string) {
  await waitFor(() => {
    const editors = editor.getEditors();
    expect(editors).toHaveLength(1);
    const [active] = editors;
    expect(active.getDomNode()?.isConnected).toBe(true);
    expect(active.getModel()?.uri.path).toBe("/legacy.txt");
    expect(active.getValue()).toBe(text);
  });
}

it("通常の読み込みに失敗した本文を Shift_JIS で読み取り専用表示する", async () => {
  const invoke = vi.fn<Window["grove"]["invoke"]>(async (method) => {
    if (method === "readEditorText") return undefined;
    if (method === "readWithEncoding") return "髙島";
  });
  renderWorkspace(checkout, undefined, invoke);
  fireEvent.click(screen.getByRole("button", { name: "Open legacy text" }));
  await screen.findByRole("alert");
  fireEvent.click(
    screen.getByRole("button", { name: "Shift_JIS (Windows-31J)" }),
  );
  await expectLegacyText("髙島");
  expect(screen.getByText("読み取り専用")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^保存$/ })).toBeNull();
  expect(invoke).toHaveBeenCalledWith(
    "readWithEncoding",
    "alpha",
    "legacy.txt",
    "shift_jis",
  );
});

it("指定した文字コードで開いた後、ディスクの UTF-8 本文で開き直せる", async () => {
  let updated = false;
  const invoke = vi.fn<Window["grove"]["invoke"]>(async (method) => {
    if (method === "readEditorText")
      return updated ? "UTF-8 updated" : undefined;
    if (method === "readWithEncoding") return "日本";
  });
  renderWorkspace(checkout, undefined, invoke);
  fireEvent.click(screen.getByRole("button", { name: "Open legacy text" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "UTF-16（BOM 付き）" }),
  );
  await expectLegacyText("日本");
  updated = true;
  fireEvent.click(screen.getByRole("button", { name: "UTF-8 で開く" }));
  await expectLegacyText("UTF-8 updated");
  expect(await screen.findByRole("button", { name: /^保存$/ })).toBeTruthy();
  expect(
    invoke.mock.calls.filter(([method]) => method === "readEditorText"),
  ).toHaveLength(2);
});

it("UTF-8 として開ける Windows-31J を通常のエディターから読み直せる", async () => {
  vi.spyOn(drafts, "getDraft").mockResolvedValue(undefined);
  const invoke = vi.fn<Window["grove"]["invoke"]>(async (method) => {
    if (method === "readEditorText") return "©";
    if (method === "readWithEncoding") return "ﾂｩ";
  });
  renderWorkspace(checkout, undefined, invoke);
  fireEvent.click(screen.getByRole("button", { name: "Open legacy text" }));
  await expectLegacyText("©");
  await screen.findByText("保存済み");
  fireEvent.change(screen.getByRole("combobox", { name: "文字コード" }), {
    target: { value: "shift_jis" },
  });
  await expectLegacyText("ﾂｩ");
  expect(screen.getByText("読み取り専用")).toBeTruthy();
});

it("保存済みの下書きを確認中と復元待ちの間は文字コードを切り替えない", async () => {
  const pendingDraft = deferred<drafts.Draft>();
  vi.spyOn(drafts, "getDraft").mockReturnValue(pendingDraft.promise);
  const invoke = vi.fn<Window["grove"]["invoke"]>(async (method) => {
    if (method === "readEditorText") return "original";
  });
  renderWorkspace(checkout, undefined, invoke);
  fireEvent.click(screen.getByRole("button", { name: "Open legacy text" }));
  const choice = await screen.findByRole<HTMLSelectElement>("combobox", {
    name: "文字コード",
  });
  expect(choice.disabled).toBe(true);
  await act(async () =>
    pendingDraft.resolve({
      key: JSON.stringify(["alpha", "legacy.txt"]),
      base: "original",
      text: "draft",
      time: 1,
    }),
  );
  await screen.findByRole("button", { name: "下書きを復元" });
  expect(choice.disabled).toBe(true);
  expect(
    invoke.mock.calls.some(([method]) => method === "readWithEncoding"),
  ).toBe(false);
});

it("指定した文字コードで開くファイルが消えたら復元を案内し、同じ文字コードで再試行できる", async () => {
  let missing = true;
  const invoke = vi.fn<Window["grove"]["invoke"]>(async (method) => {
    if (method === "readEditorText") return undefined;
    if (method === "readWithEncoding")
      return missing ? { kind: "missing" } : "日本";
  });
  renderWorkspace(checkout, undefined, invoke);
  fireEvent.click(screen.getByRole("button", { name: "Open legacy text" }));
  const choice = await screen.findByRole("button", {
    name: "Shift_JIS (Windows-31J)",
  });
  choice.focus();
  fireEvent.click(choice);
  await screen.findByText(
    "ファイルが見つかりません。元の場所に戻してから再試行してください。",
  );
  const retry = screen.getByRole("button", { name: "再試行" });
  expect(document.activeElement).toBe(retry);
  expect(
    screen.queryByRole("button", { name: "Shift_JIS (Windows-31J)" }),
  ).toBeNull();

  missing = false;
  fireEvent.click(retry);
  await expectLegacyText("日本");
  expect(screen.getByText("読み取り専用")).toBeTruthy();
  expect(
    invoke.mock.calls.filter(([method]) => method === "readWithEncoding"),
  ).toEqual([
    ["readWithEncoding", "alpha", "legacy.txt", "shift_jis"],
    ["readWithEncoding", "alpha", "legacy.txt", "shift_jis"],
  ]);
});

it("画像のデコードを再試行するたびに読み直し、読み込み中は古い画像を表示しない", async () => {
  const nextImage = deferred<string>();
  const readImage = vi
    .fn(() => nextImage.promise)
    .mockResolvedValueOnce("data:image/png;base64,broken");
  const workspace = renderWorkspace(checkout, readImage);
  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: "Open image" })),
  );
  const first = screen.getByRole("img", { name: "icon.png" });
  fireEvent.error(first);
  expect(workspace.getByRole("alert").textContent).toContain("読み込めません");
  fireEvent.click(screen.getByRole("button", { name: "再試行" }));
  expect(screen.queryByRole("img")).toBeNull();
  expect(screen.getByRole("status").textContent).toContain("読み込み中");
  await act(async () => nextImage.resolve("data:image/png;base64,fresh"));
  expect(screen.getByRole("img").getAttribute("src")).toBe(
    "data:image/png;base64,fresh",
  );
  expect(readImage).toHaveBeenCalledTimes(2);
});

it("起動直後は検査が終わるまで差分なしと表示しない", async () => {
  const inspection = deferred<typeof checkout>();
  renderWorkspace(inspection.promise);
  await screen.findByText("読み込み中…");
  expect(screen.queryByText("選択した2つの版に差分はありません")).toBeNull();
  await act(async () => inspection.resolve(checkout));
  expect(screen.getByText("選択した2つの版に差分はありません")).toBeTruthy();
});

it("JFR の分析は明示操作で始まり、別の記録を開くと古い要求を中断する", async () => {
  const pending = deferred<JfrResult>();
  const report = (name: string) =>
    ({
      kind: "analyzed",
      recordingName: name,
      profile: {
        samples: 0,
        missingStacks: 0,
        truncatedStacks: 0,
        dataLossEvents: 0,
        methodCount: 0,
        pathCount: 0,
        threadCount: 0,
        methods: [],
        paths: [],
        threads: [],
      },
    }) satisfies JfrResult;
  const invoke = vi.fn<Window["grove"]["invoke"]>((method, _session, path) => {
    if (method === "analyzeJfr")
      return path === "first.jfr"
        ? pending.promise
        : Promise.resolve(report("second.jfr"));
    return Promise.resolve(undefined);
  });
  const workspace = renderWorkspace(checkout, undefined, invoke);
  await screen.findByText("選択した2つの版に差分はありません");
  fireEvent.click(screen.getByRole("button", { name: "Open first JFR" }));
  const analyze = await screen.findByRole("button", { name: "分析する" });
  expect(invoke).not.toHaveBeenCalled();
  fireEvent.click(analyze);
  const [request] = invoke.mock.calls;
  expect(request).toEqual([
    "analyzeJfr",
    "alpha",
    "first.jfr",
    expect.any(String),
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Open second JFR" }));
  expect(invoke).toHaveBeenCalledWith("cancelJfrAnalysis", "alpha", request[3]);
  await act(async () => pending.resolve(report("first.jfr")));
  expect(workspace.queryByRole("alert")).toBeNull();
  expect(screen.queryByText("first.jfr")).toBeNull();
  expect(localStorage.getItem(RECENT_FILES_KEY)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "分析する" }));
  await screen.findByRole("button", { name: "再分析する" });
  expect(screen.getByText("second.jfr")).toBeTruthy();
  expect(invoke).toHaveBeenLastCalledWith(
    "analyzeJfr",
    "alpha",
    "second.jfr",
    expect.any(String),
  );
  await waitFor(() =>
    expect(JSON.parse(localStorage.getItem(RECENT_FILES_KEY)!)).toEqual([
      { sessionId: "alpha", paths: ["second.jfr"], locations: [] },
    ]),
  );
});

it("翻訳差分から記録の版を照合して定義行へ移動し、失敗時は一覧を保つ", async () => {
  stubDialog();
  localStorage.setItem("current", JSON.stringify("alpha"));
  localStorage.setItem("selected", JSON.stringify("messages.properties"));
  localStorage.setItem("editing", "true");
  const translation = "Hello=こんにちは\n";
  const version = createHash("sha256").update(translation).digest("hex");
  const localeFile = "messages_ja.properties";
  const compare = vi.fn((): BundleReport => {
    const definition: BundleValue = {
      file: {
        path: localeFile,
        version,
        encoding: "utf-8",
        editorCompatible: true,
      },
      value: "こんにちは",
      definitions: [
        { line: 1, value: "こんにちは", sourceText: "Hello=こんにちは" },
      ],
    };
    return {
      root: "messages.properties",
      roots: ["messages.properties"],
      locales: ["ja"],
      locale: "ja",
      rootPresent: true,
      localePresent: true,
      rows: [
        {
          key: "Hello",
          explicit: definition,
          otherDuplicates: [],
        },
      ],
    };
  });
  const readLocation = vi
    .fn()
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce({ content: translation });
  window.grove = {
    on: () => () => {},
    invoke: async (method, ...args) => {
      switch (method) {
        case "list":
          return [{ id: "alpha", base: "head", state: "completed" }];
        case "detail":
          return { events: [], asks: [], notes: [], points: [] };
        case "inspect":
          return { ...checkout, files: ["messages.properties", localeFile] };
        case "changes":
          return [];
        case "readEditorText":
          return "hello=Hello\n";
        case "resourceBundle":
          return Reflect.apply(compare, undefined, args);
        case "readWorktreeLocation":
          return readLocation(...args);
        default:
          throw new Error(method);
      }
    },
  };
  render(<Harness />);
  fireEvent.click(await screen.findByRole("button", { name: "翻訳差分" }));
  const comparison = within(
    await screen.findByRole("dialog", { name: "翻訳差分" }),
  );
  expect(compare).toHaveBeenCalledExactlyOnceWith("alpha", {
    path: "messages.properties",
  });
  const openDefinition = await comparison.findByRole("button", {
    name: `${localeFile} · 1 行`,
  });
  fireEvent.click(openDefinition);
  expect((await comparison.findByRole("alert")).textContent).toContain(
    "翻訳差分を再読み込みしてください",
  );
  expect(localStorage.getItem("selected")).toBe(
    JSON.stringify("messages.properties"),
  );
  fireEvent.click(openDefinition);
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "翻訳差分" })).toBeNull(),
  );
  const destination = { session: "alpha", path: localeFile, line: 1, version };
  expect(readLocation.mock.calls).toEqual([[destination], [destination]]);
  expect(localStorage.getItem("selected")).toBe(JSON.stringify(localeFile));
  expect(JSON.parse(localStorage.getItem(RECENT_FILES_KEY)!)).toEqual([
    {
      sessionId: "alpha",
      paths: [localeFile, "messages.properties"],
      locations: [
        { path: localeFile, line: 1, column: 1, version, kind: "viewed" },
      ],
    },
  ]);
});

it.each([
  {
    name: "Node.js",
    path: "run.mjs",
    source: `const total = 5;\nconsole.log(total);\n`,
    prepareMethod: "prepareNodeRun",
    startMethod: "startNodeRun",
    stateMethod: "nodeRunState",
    command: "/toolchain/node",
    approval: {
      kind: "ready",
      token: "confirmed-run",
      pauseOnExceptions: "none",
    },
    started: { kind: "started", id: "run-42" },
    output: "Node output",
    locationButton: "選択位置を開く",
  },
  {
    name: "Java",
    path: "Main.java",
    source:
      "class Main { public static void main(String[] args) {\n  System.out.println(5);\n} }\n",
    prepareMethod: "prepareJavaRun",
    startMethod: "startJavaRun",
    stateMethod: "javaRunState",
    command: "/toolchain/java",
    approval: { approval: "confirmed-run", exceptionStop: "off", jdk: "21" },
    started: true,
    output: "Java output",
    locationButton: "2 行へ移動",
  },
])(
  "$name を保存版から確認して起動し、停止したフレームから行を開く",
  async (run) => {
    stubDialog();
    vi.stubGlobal("crypto", webcrypto);
    vi.spyOn(drafts, "getDraft").mockResolvedValue(undefined);
    localStorage.setItem("current", JSON.stringify("alpha"));
    localStorage.setItem("selected", JSON.stringify(run.path));
    localStorage.setItem("editing", "true");
    const version = createHash("sha256").update(run.source).digest("hex");
    const prepare = vi.fn();
    const start = vi.fn();
    const open = vi.fn();
    const location = { session: "alpha", path: run.path, line: 2, version };
    vi.stubGlobal("grove", {
      on: () => () => {},
      invoke: async (method: string, ...args: unknown[]) => {
        if (method === run.prepareMethod) {
          prepare(...args);
          return {
            ...run.approval,
            path: run.path,
            cwd: "/worktrees/alpha",
            executable: run.command,
            mode: "debug",
            version,
            args: [],
            breakpoints: [2],
          };
        }
        if (method === run.startMethod) {
          start(...args);
          return run.started;
        }
        if (method === run.stateMethod && start.mock.calls.length)
          return {
            id: "run-42",
            path: run.path,
            mode: "debug",
            phase: "paused",
            clipped: false,
            stdout: run.output,
            stderr: "",
            breakpoints: [{ line: 2, bound: true }],
            pause: {
              id: "pause-42",
              frames: [
                {
                  functionName: "main",
                  method: "Main.main",
                  index: 0,
                  variables: [],
                  label: run.path,
                  source: run.path,
                  line: 2,
                  location,
                },
              ],
            },
          };
        switch (method) {
          case "list":
            return [{ id: "alpha", base: "head", state: "completed" }];
          case "inspect":
            return { ...checkout, files: [run.path] };
          case "detail":
            return { events: [], asks: [], notes: [], points: [] };
          case "changes":
            return [];
          case "readEditorText":
            return run.source;
          case "readWorktreeLocation":
            open(...args);
            return { content: run.source };
          case "inspectNodeFrame":
            return [];
          default:
            return;
        }
      },
    });
    render(<Harness />);
    const title = `${run.name} を実行またはデバッグ`;
    const launch = await screen.findByRole<HTMLButtonElement>("button", {
      name: title,
    });
    await waitFor(() => expect(launch.disabled).toBe(false));
    fireEvent.click(launch);
    const confirmation = within(screen.getByRole("dialog", { name: title }));
    fireEvent.change(confirmation.getByRole("combobox", { name: "モード" }), {
      target: { value: "debug" },
    });
    fireEvent.change(
      confirmation.getByRole("textbox", { name: /停止点の行番号/ }),
      { target: { value: "2" } },
    );
    fireEvent.click(
      confirmation.getByRole("button", { name: "実行内容を確認" }),
    );
    expect(await confirmation.findByText(run.command)).toBeTruthy();
    expect(prepare).toHaveBeenCalledExactlyOnceWith(
      "alpha",
      run.path,
      expect.objectContaining({ version, mode: "debug", breakpoints: [2] }),
    );
    expect(start).not.toHaveBeenCalled();
    fireEvent.click(
      confirmation.getByRole("button", { name: /^(実行|デバッグ)を開始$/ }),
    );
    const panel = within(
      await screen.findByRole("region", { name: `${run.name} の実行` }),
    );
    expect(await panel.findByText(run.output)).toBeTruthy();
    expect(panel.getByText(run.path)).toBeTruthy();
    expect(start).toHaveBeenCalledExactlyOnceWith("alpha", "confirmed-run");
    expect(screen.queryByRole("dialog", { name: title })).toBeNull();
    fireEvent.click(
      await panel.findByRole("button", { name: run.locationButton }),
    );
    await waitFor(() =>
      expect(JSON.parse(localStorage.getItem(RECENT_FILES_KEY)!)).toEqual([
        {
          sessionId: "alpha",
          paths: [run.path],
          locations: [
            { path: run.path, line: 2, column: 1, version, kind: "viewed" },
          ],
        },
      ]),
    );
    expect(open).toHaveBeenCalledExactlyOnceWith(location);
  },
);

it("改名後のパスでレビューコメントを保存すると変更前のパスと比較版も記録する", async () => {
  const note = vi.fn();
  const readDiff = vi.fn();
  vi.stubGlobal("grove", {
    on: () => () => {},
    invoke: async (method: string, ...args: unknown[]) => {
      switch (method) {
        case "list":
          return [{ id: "alpha", base: "head", state: "completed" }];
        case "detail":
          return { events: [], asks: [], notes: [], points: [] };
        case "inspect":
          return { ...checkout, files: ["new.txt"] };
        case "changes":
          return [{ status: "R", path: "new.txt", oldPath: "old.txt" }];
        case "diff":
          readDiff(...args);
          return { before: "古い本文", after: "新しい本文" };
        case "note":
          note(...args);
          return;
        case "javaRunState":
        case "nodeRunState":
          return;
        default:
          throw new Error(method);
      }
    },
  });
  localStorage.setItem("current", JSON.stringify("alpha"));
  render(<Harness />);
  const comment = await screen.findByRole("button", {
    name: /^コメント Alt C$/,
  });
  fireEvent.click(comment);
  const field = screen.getByRole("textbox", { name: /変更後 · L1 新しい本文/ });
  fireEvent.change(field, { target: { value: "この変更を確認しました" } });
  fireEvent.click(screen.getByRole("button", { name: "コメントを追加" }));
  await waitFor(() =>
    expect(note).toHaveBeenCalledExactlyOnceWith("alpha", {
      path: "new.txt",
      oldPath: "old.txt",
      side: "new",
      start: 1,
      end: 1,
      code: "新しい本文",
      text: "この変更を確認しました",
      base: "head",
      target: "tip",
    }),
  );
  expect(readDiff).toHaveBeenCalledExactlyOnceWith(
    "alpha",
    "head",
    "tip",
    "new.txt",
    "old.txt",
  );
  await waitFor(() =>
    expect(
      screen.queryByRole("textbox", { name: /変更後 · L1 新しい本文/ }),
    ).toBeNull(),
  );
});

it("レビュー対象が壊れたUTF-8パスだけなら差分なしと表示しない", async () => {
  localStorage.setItem("current", JSON.stringify("alpha"));
  const readDiff = vi.fn();
  vi.stubGlobal("grove", {
    on: () => () => {},
    invoke: async (method: string, ...args: unknown[]) => {
      switch (method) {
        case "list":
          return [{ id: "alpha", base: "head", state: "completed" }];
        case "detail":
          return { events: [], asks: [], notes: [], points: [] };
        case "inspect":
          return { ...checkout, files: [] };
        case "changes":
          return [
            {
              status: "A",
              path: "escaped",
              oldPath: "escaped",
              unsupportedLabel: "bad-\\xff",
            },
          ];
        case "diff":
          readDiff(...args);
          throw new Error("Unsupported path cannot be read");
        default:
          return;
      }
    },
  });
  render(<Harness />);
  expect(
    await screen.findByText("変更されたパスを UTF-8 で読めません。"),
  ).toBeTruthy();
  expect(screen.queryByText("選択した2つの版に差分はありません")).toBeNull();
  expect(readDiff).not.toHaveBeenCalled();
});

it("Java を明示的に開き、ファイルを移動すると古い逆コンパイル結果が表示されない", async () => {
  const pending = deferred<{
    mode: "source";
    text: string;
    partial: boolean;
  }>();
  const invoke = vi.fn<Window["grove"]["invoke"]>(
    (method, _session, _path, request) => {
      if (
        method === "javaBinaryView" &&
        request &&
        typeof request === "object" &&
        "mode" in request
      ) {
        if (request.mode === "source") return pending.promise;
        if (request.mode === "bytecode")
          return Promise.resolve({
            mode: "bytecode",
            text: "Compiled from Sample",
            binaryVersion: "b".repeat(64),
          });
        if (request.mode === "entries")
          return Promise.resolve({
            mode: "entries",
            entries: [{ path: "Sample.class", release: null }],
            archiveVersion: "f".repeat(64),
          });
      }
      if (method === "cancelJavaBinaryView") return Promise.resolve(undefined);
      throw new Error(method);
    },
  );
  renderWorkspace(
    { ...checkout, files: ["sample.class", "library.jar"] },
    undefined,
    invoke,
  );
  fireEvent.click(screen.getByRole("button", { name: "Open class" }));
  const view = await screen.findByRole("region", { name: "Java クラスの表示" });
  await within(view).findByText("Compiled from Sample");
  expect(
    invoke.mock.calls.filter(([method]) => method === "javaBinaryView"),
  ).toEqual([
    [
      "javaBinaryView",
      "alpha",
      "sample.class",
      { mode: "bytecode" },
      expect.any(String),
    ],
  ]);
  fireEvent.click(within(view).getByRole("button", { name: "Java を表示" }));
  expect(invoke).toHaveBeenCalledWith(
    "javaBinaryView",
    "alpha",
    "sample.class",
    { mode: "source", classVersion: "b".repeat(64) },
    expect.any(String),
  );
  const sourceRequest = invoke.mock.calls.at(-1)?.[4];
  fireEvent.click(screen.getByRole("button", { name: "Open JAR" }));
  expect(invoke).toHaveBeenCalledWith(
    "cancelJavaBinaryView",
    "alpha",
    sourceRequest,
  );
  await screen.findByRole("combobox", { name: "クラスのエントリー" });
  await act(async () => {
    pending.resolve({
      mode: "source",
      text: "stale source from class",
      partial: false,
    });
    await pending.promise;
  });
  expect(screen.queryByText("stale source from class")).toBeNull();
});

it("復元できなかったメソッドを示し、失敗後も同じ版のバイトコードを読める", async () => {
  const decompile = vi
    .fn()
    .mockResolvedValueOnce({
      mode: "source",
      text: "Partial Java fixture",
      partial: true,
    })
    .mockRejectedValueOnce(new Error("The class changed"));
  const invoke: Window["grove"]["invoke"] = async (
    method,
    _session,
    _path,
    request,
  ) => {
    if (
      method !== "javaBinaryView" ||
      !request ||
      typeof request !== "object" ||
      !("mode" in request)
    )
      throw new Error(method);
    if (request.mode === "bytecode")
      return {
        mode: "bytecode",
        text: "Cached bytecode fixture",
        binaryVersion: "b".repeat(64),
      };
    return decompile();
  };
  renderWorkspace({ ...checkout, files: ["sample.class"] }, undefined, invoke);
  fireEvent.click(screen.getByRole("button", { name: "Open class" }));
  await screen.findByText("Cached bytecode fixture");
  const showJava = screen.getByRole("button", { name: "Java を表示" });
  fireEvent.click(showJava);
  await screen.findByText("Partial Java fixture");
  expect(screen.getByText("復元できなかったメソッドを含みます。")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "バイトコードを表示" }));
  await screen.findByText("Cached bytecode fixture");
  fireEvent.click(showJava);
  const preview = screen.getByRole("region", { name: "Java クラスの表示" });
  await within(preview).findByRole("alert");
  expect(screen.getByText("Cached bytecode fixture")).toBeTruthy();
  expect(screen.queryByText("Partial Java fixture")).toBeNull();
});

it.each([
  {
    button: "Open class",
    file: "sample.class",
    result: {
      mode: "bytecode",
      text: "Compiled from Sample",
      binaryVersion: "e".repeat(64),
    },
  },
  {
    button: "Open JAR",
    file: "library.jar",
    result: { mode: "entries", entries: [], archiveVersion: "f".repeat(64) },
  },
])(
  "$file を読み込めない間に繰り返し選んでも最近開いた一覧には入らない",
  async ({ button, file, result }) => {
    const pending = deferred<void>();
    const failure = pending.promise.then(() => {
      throw new Error("Cannot open the file");
    });
    const read = vi
      .fn()
      .mockReturnValueOnce(failure)
      .mockReturnValueOnce(failure)
      .mockResolvedValueOnce(result);
    renderWorkspace(
      { ...checkout, files: [file] },
      undefined,
      async (method) => {
        if (method === "javaBinaryView") return read();
        if (method === "cancelJavaBinaryView") return;
        throw new Error(method);
      },
    );
    const open = screen.getByRole("button", { name: button });
    fireEvent.click(open);
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    fireEvent.click(open);
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(localStorage.getItem(RECENT_FILES_KEY)).toBeNull();
    await act(async () => pending.resolve());
    const preview = screen.getByRole("region", { name: "Java クラスの表示" });
    await within(preview).findByRole("alert");
    expect(localStorage.getItem(RECENT_FILES_KEY)).toBeNull();
    fireEvent.click(open);
    await waitFor(() =>
      expect(
        JSON.parse(localStorage.getItem(RECENT_FILES_KEY) ?? "null"),
      ).toEqual([{ sessionId: "alpha", paths: [file], locations: [] }]),
    );
  },
);
