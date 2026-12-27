// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { editor, Selection } from "monaco-editor/editor/editor.api.js";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { SpringConfiguration } from "../../../src/modules/editor/springMetadata.ts";
import { deferred } from "../../../test/deferred.ts";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { SpringProperties } from "./SpringProperties.tsx";

const session = "orders";
const path = "worker/src/main/resources/application-dev.properties";
const title = "Spring Boot 設定候補";
const closeSuggestions = () =>
  fireEvent(
    screen.getByRole("dialog", { name: title }),
    new Event("cancel", { cancelable: true }),
  );
const configuration = {
  kind: "ready",
  properties: [
    {
      name: "demo.mode",
      type: "java.lang.String",
      description: "注文の確認方法",
      values: [{ value: "confirmed", description: "確認完了まで待つ" }],
    },
  ],
} satisfies SpringConfiguration;

const editors: { host: HTMLDivElement; pane: editor.IStandaloneCodeEditor }[] =
  [];

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  stubMonacoEnvironment();
});

afterEach(() => {
  cleanup();
  for (const { pane, host } of editors.splice(0)) {
    pane.dispose();
    host.remove();
  }
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function openEditor(contents: string, column: number) {
  const host = document.createElement("div");
  document.body.append(host);
  const pane = editor.create(host, {
    value: contents,
    language: "properties",
    minimap: { enabled: false },
    overviewRulerLanes: 0,
    dimension: { width: 640, height: 240 },
  });
  editors.push({ host, pane });
  pane.setPosition({ lineNumber: 1, column });
  render(
    <SpringProperties
      session={session}
      path={path}
      editorRef={{ current: pane }}
    />,
  );
  return pane;
}

test.each([
  {
    title: "値があるキーの区切りを保つ",
    original: "demo.mo : fast\ndemo.timeout=120\n",
    inserted: "demo.mode : fast\ndemo.timeout=120\n",
  },
  {
    title: "区切りがないキーには等号を補う",
    original: "demo.mo\ndemo.timeout=120\n",
    inserted: "demo.mode=\ndemo.timeout=120\n",
  },
])(
  "候補を選ぶと$title、元に戻すと元のファイルに戻る",
  async ({ original, inserted }) => {
    const invoke = vi
      .fn<Window["grove"]["invoke"]>()
      .mockResolvedValue(configuration);
    vi.stubGlobal("grove", { invoke });
    const pane = openEditor(original, 8);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: title }));
    const dialog = within(screen.getByRole("dialog", { name: title }));
    expect(dialog.getByText("注文の確認方法")).toBeDefined();
    await user.click(dialog.getByRole("button", { name: "demo.mode" }));
    expect(screen.queryByRole("dialog", { name: title })).toBeNull();
    expect(pane.getValue()).toBe(inserted);
    expect(pane.hasTextFocus()).toBe(true);
    expect(invoke.mock.calls).toEqual([
      ["readSpringConfiguration", session, path],
      ["readSpringConfiguration", session, path],
    ]);
    await act(() => pane.getModel()?.undo());
    expect(pane.getValue()).toBe(original);
  },
);

test("値の候補を確認中に変更した本文を保ち、開き直した候補で値だけを置き換える", async () => {
  const validation = deferred<SpringConfiguration>();
  const invoke = vi
    .fn<Window["grove"]["invoke"]>()
    .mockResolvedValueOnce(configuration)
    .mockReturnValueOnce(validation.promise)
    .mockResolvedValue(configuration);
  vi.stubGlobal("grove", { invoke });
  const pane = openEditor("demo.mode=fast\ndemo.timeout=120\n", 15);
  const user = userEvent.setup();
  const open = () => user.click(screen.getByRole("button", { name: title }));
  await open();
  await user.click(await screen.findByRole("button", { name: "confirmed" }));
  expect(screen.getByRole("status").textContent).toMatch(/現在の候補を確認中/);
  act(() => pane.trigger("keyboard", "type", { text: "-manual" }));
  await act(() => validation.resolve(configuration));
  expect(screen.getByRole("status").textContent).toMatch(
    /エディターが変わりました/,
  );
  expect(screen.queryByRole("button", { name: "confirmed" })).toBeNull();
  expect(pane.getValue()).toBe("demo.mode=fast-manual\ndemo.timeout=120\n");

  closeSuggestions();
  await open();
  await user.click(await screen.findByRole("button", { name: "confirmed" }));
  expect(pane.getValue()).toBe("demo.mode=confirmed\ndemo.timeout=120\n");
  await act(() => pane.getModel()?.undo());
  expect(pane.getValue()).toBe("demo.mode=fast-manual\ndemo.timeout=120\n");
});

test("候補を閉じて開き直すと先に要求したメタデータが後から届いても現在の候補を保つ", async () => {
  const stale = deferred<SpringConfiguration>();
  const invoke = vi
    .fn<Window["grove"]["invoke"]>()
    .mockReturnValueOnce(stale.promise)
    .mockResolvedValue(configuration);
  vi.stubGlobal("grove", { invoke });
  const pane = openEditor("demo.mo\n", 8);
  const user = userEvent.setup();
  const open = () => user.click(screen.getByRole("button", { name: title }));
  await open();
  expect(screen.getByRole("status").textContent).toMatch(
    /メタデータを読み込み中/,
  );
  closeSuggestions();
  await open();
  expect(
    await screen.findByRole("button", { name: "demo.mode" }),
  ).toBeDefined();
  await act(() =>
    stale.resolve({ kind: "ready", properties: [{ name: "demo.mode-old" }] }),
  );
  expect(screen.queryByRole("button", { name: "demo.mode-old" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "demo.mode" }));
  expect(pane.getValue()).toBe("demo.mode=\n");
});

test("コメントや複数カーソルからは候補を取得せず、キーの位置へ戻ると挿入できる", async () => {
  const invoke = vi
    .fn<Window["grove"]["invoke"]>()
    .mockResolvedValue(configuration);
  vi.stubGlobal("grove", { invoke });
  const contents = "# demo.mo\ndemo.mo\n";
  const pane = openEditor(contents, 10);
  const user = userEvent.setup();
  const open = () => user.click(screen.getByRole("button", { name: title }));

  await open();
  expect(screen.getByRole("status").textContent).toContain(
    "キーか値にカーソルを1つ置くと候補を開けます。",
  );
  expect(invoke.mock.calls).toEqual([]);
  closeSuggestions();

  act(() =>
    pane.setSelections([
      new Selection(1, 10, 1, 10),
      new Selection(2, 8, 2, 8),
    ]),
  );
  await open();
  expect(screen.getByRole("status").textContent).toContain("カーソルを1つ");
  expect(invoke.mock.calls).toEqual([]);
  expect(pane.getValue()).toBe(contents);
  closeSuggestions();

  act(() => pane.setPosition({ lineNumber: 2, column: 8 }));
  await open();
  await user.click(screen.getByRole("button", { name: "demo.mode" }));
  expect(pane.getValue()).toBe("# demo.mo\ndemo.mode=\n");
});

test("メタデータを読み込めない場合に原因を案内し、本文を保ったまま再取得できる", async () => {
  const invoke = vi
    .fn<Window["grove"]["invoke"]>()
    .mockRejectedValueOnce(Error("IPC disconnected"))
    .mockResolvedValue(configuration);
  vi.stubGlobal("grove", { invoke });
  const pane = openEditor("demo.mo\n", 8);
  const user = userEvent.setup();
  const open = () => user.click(screen.getByRole("button", { name: title }));

  await open();
  expect(screen.getByRole("status").textContent).toContain(
    "設定メタデータを読み込めません。",
  );
  expect(screen.queryByRole("button", { name: "demo.mode" })).toBeNull();
  expect(pane.getValue()).toBe("demo.mo\n");
  closeSuggestions();

  await open();
  expect(screen.getByRole("button", { name: "demo.mode" })).toBeTruthy();
  expect(invoke.mock.calls).toEqual([
    ["readSpringConfiguration", session, path],
    ["readSpringConfiguration", session, path],
  ]);
});

test.each(["取得中", "候補の表示後"])(
  "%s にカーソルが別のキーへ移ると、古い候補で編集中の本文を置き換えない",
  async (movement) => {
    const pending = deferred<SpringConfiguration>();
    const invoke = vi
      .fn<Window["grove"]["invoke"]>()
      .mockReturnValueOnce(pending.promise);
    vi.stubGlobal("grove", { invoke });
    const contents = "demo.mo\ndemo.timeout=120\n";
    const pane = openEditor(contents, 8);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: title }));
    expect(screen.getByRole("status").textContent).toContain(
      "設定メタデータを読み込み中",
    );

    const move = () =>
      act(() => pane.setPosition({ lineNumber: 2, column: 5 }));
    if (movement === "取得中") move();
    await act(() => pending.resolve(configuration));
    if (movement === "候補の表示後") {
      const stale = screen.getByRole("button", { name: "demo.mode" });
      move();
      await user.click(stale);
    }

    expect(screen.getByRole("status").textContent).toContain(
      "メタデータまたはエディターが変わりました。",
    );
    expect(screen.queryByRole("button", { name: "demo.mode" })).toBeNull();
    expect(invoke.mock.calls).toEqual([
      ["readSpringConfiguration", session, path],
    ]);
    expect(pane.getValue()).toBe(contents);
    expect(pane.getPosition()).toMatchObject({ lineNumber: 2, column: 5 });
  },
);

test("候補の確定を待つ間にダイアログを閉じると、後から確認が取れても本文を編集しない", async () => {
  const recheck = deferred<SpringConfiguration>();
  const invoke = vi
    .fn<Window["grove"]["invoke"]>()
    .mockResolvedValueOnce(configuration)
    .mockReturnValueOnce(recheck.promise);
  vi.stubGlobal("grove", { invoke });
  const pane = openEditor("demo.mo\n", 8);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: title }));
  await user.click(screen.getByRole("button", { name: "demo.mode" }));
  expect(screen.getByRole("status").textContent).toContain(
    "現在の候補を確認中",
  );
  expect(invoke.mock.calls).toEqual([
    ["readSpringConfiguration", session, path],
    ["readSpringConfiguration", session, path],
  ]);

  closeSuggestions();
  await act(() => recheck.resolve(configuration));
  expect(screen.queryByRole("dialog", { name: title })).toBeNull();
  expect(pane.getValue()).toBe("demo.mo\n");
});

test("候補表示後にメタデータから削除されたキーは挿入せず、開き直すと有効なキーを選べる", async () => {
  const current = {
    kind: "ready",
    properties: [{ name: "demo.motion", description: "再計算の方法" }],
  } satisfies SpringConfiguration;
  const invoke = vi
    .fn<Window["grove"]["invoke"]>()
    .mockResolvedValueOnce(configuration)
    .mockResolvedValue(current);
  vi.stubGlobal("grove", { invoke });
  const pane = openEditor("demo.mo\ndemo.timeout=120\n", 8);
  const user = userEvent.setup();
  const open = () => user.click(screen.getByRole("button", { name: title }));
  await open();
  await user.click(screen.getByRole("button", { name: "demo.mode" }));
  expect(screen.getByRole("status").textContent).toContain(
    "閉じて候補を開き直してください。",
  );
  expect(pane.getValue()).toBe("demo.mo\ndemo.timeout=120\n");

  closeSuggestions();
  await open();
  expect(screen.queryByRole("button", { name: "demo.mode" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "demo.motion" }));
  expect(pane.getValue()).toBe("demo.motion=\ndemo.timeout=120\n");
});
