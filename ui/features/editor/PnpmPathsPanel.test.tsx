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
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { getDraft, putDraft } from "./drafts.ts";
import { FileEditor } from "./FileEditor.tsx";
import type { PnpmPathsReply } from "./pnpmPathsProtocol.ts";
import { SnippetLibrary } from "./SnippetLibrary.tsx";

vi.mock("./drafts.ts", () => ({ getDraft: vi.fn(), putDraft: vi.fn() }));

// jsdom にはロックファイルの構文を別途調べる Web Worker がない。
vi.mock("./validate.worker.ts?worker", () => ({
  default: class {
    postMessage() {}
    terminate() {}
  },
}));

const { workers, AnalysisWorker } = vi.hoisted(() => {
  const workers: AnalysisWorker[] = [];
  class AnalysisWorker {
    onmessage?: (event: MessageEvent<PnpmPathsReply>) => void;
    constructor() {
      workers.push(this);
    }
    postMessage() {}
    terminate() {}
    deliver(reply: PnpmPathsReply) {
      this.onmessage?.(new MessageEvent("message", { data: reply }));
    }
  }
  return { workers, AnalysisWorker };
});
vi.mock("./pnpmPaths.worker.ts?worker", () => ({ default: AnalysisWorker }));

const lockfile = `lockfileVersion: '9.0'
importers:
  .: {}
`;

beforeEach(() => {
  vi.mocked(getDraft).mockResolvedValue(undefined);
  vi.mocked(putDraft).mockResolvedValue(false);
  vi.stubGlobal("grove", {
    invoke: async (command: string) => {
      if (command === "indentation") return { tabSize: 2, insertSpaces: true };
    },
    on: () => () => {},
  });
  stubMonacoEnvironment();
});

afterEach(() => {
  cleanup();
  workers.length = 0;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function openLockfile() {
  const save = vi.fn().mockResolvedValue(undefined);
  render(
    <SnippetLibrary>
      <FileEditor
        session="orders"
        path="pnpm-lock.yaml"
        after={lockfile}
        onSave={save}
        openLocation={async () => false}
        structureTreeOpen={false}
        setStructureTreeOpen={() => {}}
      />
    </SnippetLibrary>,
  );
  await screen.findByText("保存済み");
  const [pane] = editor.getEditors();
  const model = pane?.getModel();
  if (!pane || !model) throw Error("エディターを開けませんでした。");
  return { pane, model, save };
}

function deliverProjects() {
  const worker = workers.at(-1);
  if (!worker) throw Error("依存経路の解析が始まりませんでした。");
  act(() => worker.deliver({ type: "projects", projects: ["."] }));
}

test("未保存のロックファイルが読み込み上限を超えると理由を表示し、編集を戻すと読み直せる", async () => {
  const { pane, model, save } = await openLockfile();
  const padding = ("# " + "x".repeat(2045) + "\n").repeat(1024);
  act(() => {
    pane.setPosition({ lineNumber: 1, column: 1 });
    pane.trigger("keyboard", "paste", { text: padding });
  });
  fireEvent.click(screen.getByRole("button", { name: "依存経路" }));
  const panel = within(screen.getByRole("region", { name: "依存経路" }));
  expect((await panel.findByRole("alert")).textContent).toBe(
    "ロックファイルが大きすぎます。",
  );
  expect(model.getValueLength()).toBe(padding.length + lockfile.length);
  const find = panel.getByRole<HTMLButtonElement>("button", { name: "検索" });
  fireEvent.change(panel.getByRole("textbox", { name: "パッケージ名" }), {
    target: { value: "target" },
  });
  expect(find.disabled).toBe(true);

  await act(async () => {
    await model.undo();
  });
  fireEvent.click(panel.getByRole("button", { name: "読み直す" }));
  deliverProjects();
  expect(panel.queryByRole("alert")).toBeNull();
  expect(panel.getByRole("option", { name: "." })).toBeDefined();
  expect(find.disabled).toBe(false);
  expect(model.getValue()).toBe(lockfile);
  expect(save).not.toHaveBeenCalled();
});

test("時間切れの通知より先に締め切り後の応答が届いても、読み直すまで検索を許可しない", async () => {
  await openLockfile();
  vi.useFakeTimers({ toFake: ["performance"] });
  fireEvent.click(screen.getByRole("button", { name: "依存経路" }));
  const panel = within(screen.getByRole("region", { name: "依存経路" }));
  vi.advanceTimersByTime(5_001);
  deliverProjects();
  expect(panel.getByRole("alert").textContent).toBe(
    "依存関係の解析が時間切れになりました。",
  );
  expect(panel.queryByRole("option", { name: "." })).toBeNull();

  const find = panel.getByRole<HTMLButtonElement>("button", { name: "検索" });
  fireEvent.change(panel.getByRole("textbox", { name: "パッケージ名" }), {
    target: { value: "target" },
  });
  expect(find.disabled).toBe(true);
  fireEvent.click(panel.getByRole("button", { name: "読み直す" }));
  deliverProjects();
  expect(panel.queryByRole("alert")).toBeNull();
  expect(panel.getByRole("option", { name: "." })).toBeDefined();
  expect(find.disabled).toBe(false);
});
