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

const session = "spring-session";
const path = "orders/src/main/java/Consumer.java";
const target = "orders/src/main/java/Ports.java";
const source = "\ufeffclass Consumer {\r\n  Port audit;\r\n}\r\n";
const title = "Spring Bean の候補";
const version = "a".repeat(64);
const declaration = { path: target, line: 10, column: 5, version };
const javaSnapshot = {
  path,
  directory: "orders/src/main/java",
  purpose: "springBeans",
  version,
};
const results = {
  kind: "matches",
  type: "Port",
  name: "audit",
  qualifiers: ["history"],
  javaSnapshot,
  candidates: [
    {
      ...declaration,
      kind: "bean",
      name: "auditPort",
      aliases: ["history"],
      profiles: ["staging"],
      primary: true,
      conditional: true,
      fallback: true,
      matchedBy: "alias",
    },
  ],
};

function file(
  openLocation: OpenEditorLocation,
  currentSession = session,
  content = source,
) {
  return (
    <SnippetLibrary>
      <FileEditor
        session={currentSession}
        path={path}
        after={content}
        onSave={async () => {}}
        openLocation={openLocation}
        structureTreeOpen={false}
        setStructureTreeOpen={() => {}}
      />
    </SnippetLibrary>
  );
}

function bridge(search: (...args: unknown[]) => unknown) {
  const cancel = vi.fn();
  vi.stubGlobal("grove", {
    invoke: async (operation: string, ...args: unknown[]) => {
      if (operation === "springBeanCandidates") return search(...args);
      if (operation === "cancelSpringBeanCandidates") return cancel(...args);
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

it("カーソルの位置と保存版を送り、一件の候補でも選ぶまでは移動しない", async () => {
  const search = vi.fn().mockResolvedValue(results);
  bridge(search);
  const openLocation = vi.fn<OpenEditorLocation>().mockResolvedValue(true);
  render(file(openLocation));
  await screen.findByText("保存済み");
  act(() => editor.getEditors()[0]?.setPosition({ lineNumber: 2, column: 8 }));
  const { controls, opener, panel } = await inspect();
  const target = await controls.findByRole("button", { name: /^auditPort/ });
  expect(search).toHaveBeenCalledWith(
    session,
    path,
    expect.any(String),
    source,
    source.indexOf("audit"),
  );
  expect(target.textContent).toContain('@Profile("staging")');
  expect(target.textContent).toContain("別名が一致");
  expect(openLocation).not.toHaveBeenCalled();
  fireEvent.keyDown(panel, { key: "Escape", isComposing: true });
  expect(panel.isConnected).toBe(true);
  fireEvent.keyDown(panel, { key: "Escape" });
  expect(document.activeElement).toBe(opener);
  const reopened = await inspect();
  const selected = await reopened.controls.findByRole("button", {
    name: /^auditPort/,
  });
  await act(async () => fireEvent.click(selected));
  expect(openLocation).toHaveBeenCalledWith(
    { session, ...declaration, javaSnapshot },
    undefined,
    expect.any(AbortSignal),
    expect.any(Function),
  );
  expect(screen.queryByRole("region", { name: title })).toBeNull();
});

it("編集を続けると古い Java の候補を破棄し、保存を求める", async () => {
  const pending = deferred<typeof results>();
  const search = vi.fn().mockReturnValue(pending.promise);
  const cancel = bridge(search);
  const openLocation = vi.fn<OpenEditorLocation>();
  render(file(openLocation));
  const { opener } = await inspect();
  act(() =>
    editor
      .getEditors()[0]
      ?.getModel()
      ?.setValue("class Consumer { Port draft; }"),
  );
  expect(cancel).toHaveBeenCalledWith(session, search.mock.calls[0][2]);
  await act(async () => pending.resolve(results));
  expect(screen.queryByRole("region", { name: title })).toBeNull();
  fireEvent.click(opener);
  expect(
    await screen.findByText("ファイルを保存してから検索してください。"),
  ).toBeTruthy();
  expect(search).toHaveBeenCalledTimes(1);
  expect(openLocation).not.toHaveBeenCalled();
});

it("SpEL の候補を開く途中でセッションを替えると古い移動を取り消す", async () => {
  bridge(
    vi.fn().mockResolvedValue({
      kind: "matches",
      reference: "orders.audit",
      candidates: results.candidates,
      javaSnapshot,
    }),
  );
  const pending = deferred<boolean>();
  const openLocation = vi
    .fn<OpenEditorLocation>()
    .mockReturnValue(pending.promise);
  const rendered = render(file(openLocation));
  const { controls } = await inspect();
  expect(await controls.findByText("SpEL · orders.audit")).toBeTruthy();
  expect(
    controls.getByText(
      "実行時に参照する Bean は Spring の設定によって変わります。",
    ),
  ).toBeTruthy();
  const target = await controls.findByRole("button", { name: /^auditPort/ });
  fireEvent.click(target);
  fireEvent.click(target);
  expect(openLocation).toHaveBeenCalledTimes(1);
  expect(target.getAttribute("aria-disabled")).toBe("true");
  const [, , signal, report] = openLocation.mock.calls[0];
  rendered.rerender(file(openLocation, "other-session"));
  expect(signal?.aborted).toBe(true);
  await act(async () => {
    report?.("前のセッションのエラー");
    pending.resolve(false);
  });
  expect(screen.queryByRole("region", { name: title })).toBeNull();
  expect(screen.queryByText("前のセッションのエラー")).toBeNull();
});

it("移動が拒否された候補は再検索まで選べない", async () => {
  const search = vi.fn().mockResolvedValue(results);
  bridge(search);
  const openLocation = vi
    .fn<OpenEditorLocation>()
    .mockImplementationOnce(async (_location, _desktop, _signal, report) => {
      report?.("検索後に Java ファイルが変わりました。");
      return false;
    })
    .mockRejectedValueOnce(Error("unreadable"));
  render(file(openLocation));
  const { controls } = await inspect();
  const target = await controls.findByRole("button", { name: /^auditPort/ });
  await act(async () => fireEvent.click(target));
  expect(controls.getByRole("alert").textContent).toContain(
    "検索後に Java ファイルが変わりました",
  );
  fireEvent.click(target);
  expect(openLocation).toHaveBeenCalledTimes(1);
  fireEvent.click(controls.getByRole("button", { name: "再検索" }));
  const refreshed = await controls.findByRole("button", { name: /^auditPort/ });
  await act(async () => fireEvent.click(refreshed));
  expect(controls.getByRole("alert").textContent).toContain(
    "宣言を開けませんでした",
  );
  expect(search).toHaveBeenCalledTimes(2);
});

const searchResults = [
  [{ kind: "no-injection" }, /カーソルを置いて再検索/],
  [
    { kind: "unresolved" },
    /検索範囲の Java ソースから型や注釈を確定できません/,
  ],
  [{ kind: "unsupported" }, /型または注釈指定には対応していません/],
  [{ kind: "syntax" }, /構文エラーがあります/],
  [{ kind: "sourceChanged" }, /変更を再読み込み/],
  [{ kind: "projectMissingDirectory" }, /src\/main\/java を確認できません/],
  [{ kind: "outsideRoot" }, /src\/main\/java を確認できません/],
  [{ kind: "incomplete" }, /Java をすべて読み取れません/],
  [{ kind: "tooLarge" }, /512 KiB を超えています/],
  [{ kind: "projectTooLarge" }, /1,024 ファイルまたは 16 MiB を超えています/],
  [{ kind: "too-many" }, /候補が 512 件を超えています/],
  [{ kind: "busy" }, /完了後に再検索/],
  [{ kind: "cancelled" }, /検索を取り消しました/],
  [
    { ...results, candidates: [] },
    /同じモジュールの Java ソースに候補がありません/,
  ],
] as const;

it.each(
  searchResults.map(([result, expected]) => ({
    kind: result.kind,
    result,
    expected,
  })),
)(
  "検索結果が $kind のときは復帰に必要な情報を表示する",
  async ({ result, expected }) => {
    bridge(vi.fn().mockResolvedValue(result));
    const openLocation = vi.fn<OpenEditorLocation>();
    render(file(openLocation));
    const { controls } = await inspect();
    expect(await controls.findByText(expected)).toBeTruthy();
    expect(openLocation).not.toHaveBeenCalled();
  },
);

it("JDK を起動できなかった場合は完了と表示しない", async () => {
  bridge(vi.fn().mockRejectedValue(Error("missing java")));
  const openLocation = vi.fn<OpenEditorLocation>();
  render(file(openLocation));
  const { controls } = await inspect();
  expect(
    await controls.findByText(/JDK 17 以降が使えることを確認/),
  ).toBeTruthy();
  expect(openLocation).not.toHaveBeenCalled();
});

it("修飾子で一致したコンポーネントと Bean 名で一致したメソッドを区別する", async () => {
  const [audit] = results.candidates;
  bridge(
    vi.fn().mockResolvedValue({
      ...results,
      candidates: [
        {
          ...audit,
          name: "labeledPort",
          kind: "component",
          matchedBy: "qualifier",
          aliases: [],
          profiles: [],
          primary: false,
          fallback: false,
          conditional: false,
        },
        {
          ...audit,
          name: "history",
          line: 17,
          matchedBy: "name",
          aliases: [],
          profiles: [],
          primary: false,
          fallback: false,
          conditional: false,
        },
      ],
    }),
  );
  const openLocation = vi.fn<OpenEditorLocation>();
  render(file(openLocation, session, "class Consumer { Port audit; }"));
  const { panel, controls, opener } = await inspect();
  const component = await controls.findByRole("button", {
    name: /^labeledPort.*コンポーネント/,
  });
  expect(component.textContent).toContain("宣言の修飾子が一致");
  expect(
    controls.getByRole("button", { name: /^history.*@Bean/ }).textContent,
  ).toContain("Bean 名が一致");
  fireEvent.click(controls.getByRole("button", { name: "閉じる" }));
  expect(panel.isConnected).toBe(false);
  expect(document.activeElement).toBe(opener);
  await inspect();
  fireEvent.click(opener);
  expect(screen.queryByRole("region", { name: title })).toBeNull();
  expect(openLocation).not.toHaveBeenCalled();
});

it("保存の完了後、表示中の本文と検索元がまだ一致しない間は候補を取得しない", async () => {
  const search = vi.fn().mockResolvedValue(results);
  bridge(search);
  const openLocation = vi.fn<OpenEditorLocation>();
  const view = render(file(openLocation));
  await screen.findByText("保存済み");
  const edited = "class Consumer { Port changed; }";
  act(() => editor.getEditors()[0]?.getModel()?.setValue(edited));
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  const { controls } = await inspect();
  expect(controls.getByText(/表示中の本文と保存版が一致しません/)).toBeTruthy();
  expect(search).not.toHaveBeenCalled();
  view.rerender(file(openLocation, session, edited));
  const refreshed = await inspect();
  expect(
    await refreshed.controls.findByRole("button", { name: /^auditPort/ }),
  ).toBeTruthy();
  expect(search).toHaveBeenCalledTimes(1);
  expect(search.mock.calls[0][3]).toBe(edited);
});

it("検索元が ASCII 512 KiB ちょうどなら保存版を送る", async () => {
  const search = vi.fn().mockResolvedValue(results);
  bridge(search);
  const content = "class Consumer { Port audit; }".padEnd(512 * 1024);
  render(file(vi.fn<OpenEditorLocation>(), session, content));
  const { controls } = await inspect();
  expect(
    await controls.findByRole("button", { name: /^auditPort/ }),
  ).toBeTruthy();
  expect(search.mock.calls[0][3]).toBe(content);
});

it("検索元が ASCII 512 KiB を1バイト超えたら送信せず理由を表示する", async () => {
  const search = vi.fn().mockResolvedValue(results);
  bridge(search);
  const content = "class Consumer { Port audit; }".padEnd(512 * 1024 + 1);
  render(file(vi.fn<OpenEditorLocation>(), session, content));
  const { controls } = await inspect();
  expect(controls.getByText(/512 KiB を超えています/)).toBeTruthy();
  expect(search).not.toHaveBeenCalled();
});

it("モデル切替後に中止の通知が失敗しても遅れた候補に移動させない", async () => {
  const pending = deferred<typeof results>();
  const search = vi.fn().mockReturnValue(pending.promise);
  const cancel = bridge(search).mockRejectedValue(Error("disconnected"));
  const openLocation = vi.fn<OpenEditorLocation>();
  render(file(openLocation));
  await inspect();
  const pane = editor.getEditors()[0];
  const model = pane.getModel();
  try {
    act(() => pane.setModel(null));
    expect(cancel).toHaveBeenCalledWith(session, search.mock.calls[0][2]);
    await act(async () => pending.resolve(results));
    expect(screen.queryByRole("region", { name: title })).toBeNull();
    expect(openLocation).not.toHaveBeenCalled();
  } finally {
    act(() => pane.setModel(model));
  }
});
