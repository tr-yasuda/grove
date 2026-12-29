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
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { getDraft, putDraft } from "./drafts.ts";
import { FileEditor, type OpenEditorLocation } from "./FileEditor.tsx";
import { SnippetLibrary } from "./SnippetLibrary.tsx";

vi.mock("./drafts.ts", () => ({ getDraft: vi.fn(), putDraft: vi.fn() }));

const session = "cdi-session";
const path = "app/src/main/java/Consumer.java";
const source = "class Consumer { @jakarta.inject.Inject Runnable job; }\n";
const title = "CDI の注入先";
const version = "b".repeat(64);
const javaSnapshot = {
  path,
  directory: "app/src/main/java",
  version,
  purpose: "cdi",
};
const candidate = {
  path: "app/src/main/java/Factory.java",
  kind: "field",
  reason: "discovery-activation",
  name: "test.Factory#job",
  line: 9,
  column: 3,
  version,
};
const matches = {
  kind: "matches",
  name: "job",
  type: "java.lang.Runnable",
  qualifiers: [
    { type: "jakarta.enterprise.inject.Default" },
    { type: "a.Location" },
  ],
  partial: [],
  candidates: [
    candidate,
    {
      ...candidate,
      kind: "bean",
      reason: "standard",
      name: "test.LocalJob",
      line: 4,
    },
    {
      ...candidate,
      kind: "bean",
      reason: "activation",
      name: "test.BackupJob",
      line: 5,
    },
    {
      ...candidate,
      kind: "method",
      reason: "discovery",
      name: "test.Factory#makeJob",
      line: 12,
    },
  ],
  javaSnapshot,
};

function file(
  openLocation: OpenEditorLocation,
  currentSession = session,
  after = source,
) {
  return (
    <SnippetLibrary>
      <FileEditor
        session={currentSession}
        path={path}
        after={after}
        onSave={async () => {}}
        openLocation={openLocation}
        structureTreeOpen={false}
        setStructureTreeOpen={() => {}}
      />
    </SnippetLibrary>
  );
}

function bridge(search: (...args: unknown[]) => unknown, cancel = vi.fn()) {
  vi.stubGlobal("grove", {
    invoke: async (operation: string, ...args: unknown[]) => {
      if (operation === "searchCdiInjection") return search(...args);
      if (operation === "cancelCdiInjection") cancel(...args);
    },
    on: () => () => {},
  });
  return cancel;
}

async function inspect() {
  await screen.findByText("保存済み");
  const opener = screen.getByRole("button", { name: title });
  fireEvent.click(opener);
  const panel = screen.getByRole("region", { name: title });
  return { opener, panel, controls: within(panel) };
}

beforeEach(() => {
  vi.mocked(getDraft).mockResolvedValue(undefined);
  vi.mocked(putDraft).mockResolvedValue(false);
  stubMonacoEnvironment();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("カーソルの UTF-16 位置を使い、候補の発見条件と検索した版を渡して移動する", async () => {
  const search = vi.fn().mockResolvedValue(matches);
  bridge(search);
  const openLocation = vi.fn<OpenEditorLocation>().mockResolvedValue(true);
  render(file(openLocation));
  await screen.findByText("保存済み");
  act(() => editor.getEditors()[0]?.setPosition({ lineNumber: 1, column: 44 }));
  const { controls, opener, panel } = await inspect();
  expect(await controls.findByText("@Default")).toBeTruthy();
  expect(controls.getByText("@a.Location")).toBeTruthy();
  expect(
    controls.getByRole("button", { name: /test\.LocalJob.*Bean クラス/ }),
  ).toBeTruthy();
  expect(
    controls.getByRole("button", {
      name: /test\.BackupJob.*Alternative の有効化に依存/,
    }),
  ).toBeTruthy();
  expect(
    controls.getByRole("button", {
      name: /test\.Factory#makeJob.*producer メソッド.*Bean の発見方式に依存/,
    }),
  ).toBeTruthy();
  const target = await controls.findByRole("button", {
    name: /test\.Factory#job.*producer フィールド.*発見と Alternative の有効化に依存/,
  });
  expect(search).toHaveBeenCalledWith(
    session,
    path,
    expect.any(String),
    source,
    43,
  );

  fireEvent.keyDown(panel, { key: "Escape", isComposing: true });
  expect(panel.isConnected).toBe(true);
  fireEvent.keyDown(panel, { key: "Escape" });
  expect(document.activeElement).toBe(opener);

  fireEvent.click(opener);
  const reopened = within(screen.getByRole("region", { name: title }));
  fireEvent.click(
    await reopened.findByRole("button", { name: target.textContent ?? "" }),
  );
  expect(openLocation).toHaveBeenCalledWith(
    {
      session,
      path: candidate.path,
      line: candidate.line,
      column: candidate.column,
      version,
      javaSnapshot,
    },
    undefined,
    expect.any(AbortSignal),
    expect.any(Function),
  );
  await act(async () => {});
  expect(screen.queryByRole("region", { name: title })).toBeNull();
});

it("検索元が変わったときは保留中の応答を使わず、編集中の本文は送らない", async () => {
  const pending = deferred<typeof matches>();
  const search = vi.fn().mockReturnValue(pending.promise);
  const cancel = bridge(
    search,
    vi.fn(() => {
      throw Error("古いレンダラーの要求を閉じられません。");
    }),
  );
  const openLocation = vi.fn<OpenEditorLocation>();
  render(file(openLocation));
  const { opener } = await inspect();
  act(() =>
    editor
      .getEditors()[0]
      ?.getModel()
      ?.setValue("class Consumer { int draft; }"),
  );
  expect(cancel).toHaveBeenCalledWith(session, search.mock.calls[0][2]);
  await act(async () => pending.resolve(matches));
  expect(screen.queryByRole("region", { name: title })).toBeNull();
  fireEvent.click(opener);
  expect(
    await screen.findByText("変更を保存してから再検索してください。"),
  ).toBeTruthy();
  expect(search).toHaveBeenCalledTimes(1);
  expect(openLocation).not.toHaveBeenCalled();
});

it("同じパスを別セッションで開いたとき、保留中の古い移動を取り消す", async () => {
  bridge(vi.fn().mockResolvedValue(matches));
  const pending = deferred<boolean>();
  const openLocation = vi
    .fn<OpenEditorLocation>()
    .mockReturnValue(pending.promise);
  const rendered = render(file(openLocation));
  const { controls } = await inspect();
  const target = await controls.findByRole("button", {
    name: /test\.Factory#job/,
  });
  fireEvent.click(target);
  expect(target).toHaveProperty("disabled", true);
  const [, , signal, report] = openLocation.mock.calls[0];
  rendered.rerender(file(openLocation, "another-session"));
  expect(signal.aborted).toBe(true);
  await act(async () => {
    report?.("古い移動の結果");
    pending.resolve(false);
  });
  expect(screen.queryByText("古い移動の結果")).toBeNull();
  expect(screen.queryByRole("region", { name: title })).toBeNull();
});

it("候補なし、照合範囲外、未解決、ファイルの変更を区別して再検索できる", async () => {
  const cases = [
    [{ ...matches, candidates: [] }, /一致する候補がありません/],
    [
      { ...matches, candidates: [], partial: ["unsupported", "unresolved"] },
      /型または qualifier を確認できない宣言/,
    ],
    [{ kind: "no-injection" }, /カーソルを置いてください/],
    [{ kind: "unresolved" }, /検索範囲から確認できません/],
    [{ kind: "unsupported" }, /照合の範囲外/],
    [{ kind: "outsideRoot" }, /src\/main\/java/],
    [{ kind: "syntax" }, /構文エラー/],
    [{ kind: "jdk" }, /JDK 17 以降/],
    [{ kind: "too-many" }, /表示上限/],
    [{ kind: "sourceChanged" }, /保存済みのファイルが変わりました/],
    [{ kind: "incomplete" }, /Java ソースを読み取れません/],
    [{ kind: "projectMissingDirectory" }, /Java ソースを読み取れません/],
    [{ kind: "tooLarge" }, /検索の上限/],
    [{ kind: "projectTooLarge" }, /検索の上限/],
    [{ kind: "busy" }, /別の CDI 検索が実行中/],
    [{ kind: "cancelled" }, /検索を取り消しました/],
  ] as const;
  const search = vi.fn();
  for (const [result] of cases) search.mockResolvedValueOnce(result);
  search.mockRejectedValueOnce(Error("cannot read checkout"));
  bridge(search);
  render(file(vi.fn<OpenEditorLocation>()));
  const { controls } = await inspect();
  for (const [result, message] of cases) {
    expect(await controls.findByText(message)).toBeTruthy();
    const incomplete = "partial" in result && result.partial.length > 0;
    expect(controls.queryByText(/一致する候補がありません/) !== null).toBe(
      result.kind === "matches" && !incomplete,
    );
    expect(
      controls.queryByText(/照合できない型や qualifier を持つ宣言/) !== null,
    ).toBe(incomplete);
    fireEvent.click(controls.getByRole("button", { name: "再検索" }));
  }
  expect(
    await controls.findByText(/作業ツリーのファイルを開けること/),
  ).toBeTruthy();
  fireEvent.click(controls.getByRole("button", { name: "閉じる" }));
  expect(screen.queryByRole("region", { name: title })).toBeNull();
});

it("移動できなかった理由を表示し、候補を選び直せる", async () => {
  bridge(vi.fn().mockResolvedValue(matches));
  const openLocation = vi
    .fn<OpenEditorLocation>()
    .mockImplementationOnce(async (_location, _excerpt, _signal, report) => {
      report?.("検索範囲の Java ファイルが変わりました");
      return false;
    })
    .mockRejectedValueOnce(Error("cannot open"));
  render(file(openLocation));
  const { controls } = await inspect();
  const target = await controls.findByRole("button", {
    name: /test\.Factory#job/,
  });
  fireEvent.click(target);
  expect((await controls.findByRole("alert")).textContent).toMatch(
    /Java ファイルが変わりました/,
  );
  await act(async () => fireEvent.click(target));
  expect((await controls.findByRole("alert")).textContent).toMatch(
    /宣言を開けませんでした/,
  );
});
