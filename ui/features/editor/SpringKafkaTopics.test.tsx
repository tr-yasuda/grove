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
import { deferred } from "../../../test/deferred.ts";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getDraft, putDraft } from "./drafts.ts";
import { FileEditor, type OpenEditorLocation } from "./FileEditor.tsx";
import { SnippetLibrary } from "./SnippetLibrary.tsx";

vi.mock("./drafts.ts", () => ({ getDraft: vi.fn(), putDraft: vi.fn() }));

const session = "kafka-session";
const path = "app/src/main/java/Producer.java";
const listenerPath = "app/src/main/java/Listener.java";
const source = "class Producer {}\n";
const title = "Kafka トピック";
const version = "a".repeat(64);
const candidate = {
  path: listenerPath,
  direction: "receive",
  topic: "order",
  line: 5,
  column: 27,
  version,
};
const javaSnapshot = {
  path,
  directory: "app/src/main/java",
  version,
  purpose: "kafkaTopics",
};
const topics = {
  kind: "topics",
  origins: [
    { path, direction: "send", topic: "order", line: 1, column: 12, version },
    {
      path,
      direction: "send",
      topic: "unmatched",
      line: 1,
      column: 16,
      version,
    },
    { path, direction: "receive", line: 4, column: 4, version },
  ],
  candidates: [candidate],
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

function bridge(lookup: (...args: unknown[]) => unknown, cancel = vi.fn()) {
  vi.stubGlobal("grove", {
    invoke: async (operation: string, ...args: unknown[]) => {
      if (operation === "springKafkaTopics") return lookup(...args);
      if (operation === "cancelSpringKafkaTopics") cancel(...args);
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

it("候補を選び、検索した版を照合してから受信位置を開く", async () => {
  const search = vi.fn().mockResolvedValue(topics);
  bridge(search);
  const openLocation = vi.fn<OpenEditorLocation>().mockResolvedValue(true);
  render(file(openLocation));
  const { controls, opener, panel } = await inspect();
  const target = await controls.findByRole("button", {
    name: `受信 · ${listenerPath}（5 行 27 列）`,
  });
  const origin = controls.getByRole("combobox", {
    name: "このファイルの送受信",
  });
  fireEvent.change(origin, { target: { value: "1" } });
  expect(controls.getByText(/相手側の候補が見つかりません/)).toBeTruthy();
  fireEvent.change(origin, { target: { value: "2" } });
  expect(
    controls.getByText(/トピック名をコードから確定できません/),
  ).toBeTruthy();
  fireEvent.change(origin, { target: { value: "0" } });

  fireEvent.keyDown(panel, { key: "Escape", isComposing: true });
  expect(panel.isConnected).toBe(true);
  fireEvent.keyDown(panel, { key: "Escape" });
  expect(document.activeElement).toBe(opener);

  fireEvent.click(opener);
  const reopened = within(screen.getByRole("region", { name: title }));
  const link = await reopened.findByRole("button", {
    name: target.textContent ?? "",
  });
  await act(async () => fireEvent.click(link));
  expect(search).toHaveBeenCalledWith(
    session,
    path,
    expect.any(String),
    source,
  );
  expect(openLocation).toHaveBeenCalledWith(
    { session, path: listenerPath, line: 5, column: 27, version, javaSnapshot },
    undefined,
    expect.any(AbortSignal),
    expect.any(Function),
  );
  expect(screen.queryByRole("region", { name: title })).toBeNull();
});

it("同じ行のトピックはカーソルに近い列から調べる", async () => {
  bridge(vi.fn().mockResolvedValue(topics));
  render(file(vi.fn<OpenEditorLocation>().mockResolvedValue(false)));
  await screen.findByText("保存済み");
  act(() => editor.getEditors()[0]?.setPosition({ lineNumber: 1, column: 16 }));
  const { controls } = await inspect();
  const origin = await controls.findByRole<HTMLSelectElement>("combobox");
  expect(origin.selectedOptions[0].textContent).toMatch(/unmatched.*16 列/);
  expect(controls.getByText(/相手側の候補が見つかりません/)).toBeTruthy();
});

it("同名の Java ファイルが別セッションで開かれたら、旧セッションの応答と移動を取り消す", async () => {
  const firstSearch = deferred<typeof topics>();
  const search = vi
    .fn()
    .mockReturnValueOnce(firstSearch.promise)
    .mockResolvedValue(topics);
  const cancel = bridge(search);
  const opening = deferred<boolean>();
  const openLocation = vi
    .fn<OpenEditorLocation>()
    .mockReturnValue(opening.promise);
  const rendered = render(file(openLocation));
  const { controls } = await inspect();
  expect(
    controls.getByRole<HTMLButtonElement>("button", { name: "再検索" })
      .disabled,
  ).toBe(true);
  rendered.rerender(file(openLocation, "second-session"));
  expect(cancel).toHaveBeenCalledWith(session, search.mock.calls[0][2]);
  await act(async () => firstSearch.resolve(topics));
  expect(screen.queryByRole("region", { name: title })).toBeNull();

  const second = await inspect();
  const target = await second.controls.findByRole("button", {
    name: /Listener.java/,
  });
  fireEvent.click(target);
  fireEvent.click(target);
  expect(target.getAttribute("aria-disabled")).toBe("true");
  expect(openLocation).toHaveBeenCalledTimes(1);
  const [, , signal, report] = openLocation.mock.calls[0];
  rendered.rerender(file(openLocation, "third-session"));
  expect(signal.aborted).toBe(true);
  await act(async () => {
    report?.("古い候補");
    opening.resolve(false);
  });
  expect(screen.queryByText("古い候補")).toBeNull();

  const third = await inspect();
  fireEvent.click(
    await third.controls.findByRole("button", { name: /Listener.java/ }),
  );
  expect(openLocation.mock.calls[1][0].session).toBe("third-session");
});

it("編集中に届いた候補を消し、未保存の本文は送らない", async () => {
  const pending = deferred<typeof topics>();
  const search = vi.fn().mockReturnValue(pending.promise);
  const cancel = bridge(search);
  const openLocation = vi.fn<OpenEditorLocation>().mockResolvedValue(false);
  render(file(openLocation));
  const { opener } = await inspect();
  act(() =>
    editor
      .getEditors()[0]
      ?.getModel()
      ?.setValue("class Producer { int draft; }"),
  );
  expect(cancel).toHaveBeenCalledWith(session, search.mock.calls[0][2]);
  await act(async () => pending.resolve(topics));
  expect(screen.queryByRole("region", { name: title })).toBeNull();
  fireEvent.click(opener);
  expect(
    await screen.findByText("このファイルを保存してから検索してください。"),
  ).toBeTruthy();
  expect(search).toHaveBeenCalledTimes(1);
  expect(openLocation).not.toHaveBeenCalled();
});

it("移動に失敗したら理由を表示し、再検索で候補を取り直せる", async () => {
  bridge(vi.fn().mockResolvedValue(topics));
  const openLocation = vi
    .fn<OpenEditorLocation>()
    .mockImplementationOnce(async (_location, _excerpt, _signal, report) => {
      report?.("検索後に Java ファイルが変わりました。");
      return false;
    })
    .mockRejectedValueOnce(Error("cannot open"));
  render(file(openLocation));
  const { controls } = await inspect();
  const target = await controls.findByRole("button", { name: /Listener.java/ });
  fireEvent.click(target);
  expect((await controls.findByRole("alert")).textContent).toMatch(
    /Java ファイルが変わりました/,
  );
  fireEvent.click(controls.getByRole("button", { name: "再検索" }));
  fireEvent.click(
    await controls.findByRole("button", { name: /Listener.java/ }),
  );
  expect((await controls.findByRole("alert")).textContent).toMatch(
    /開けませんでした/,
  );
  fireEvent.click(controls.getByRole("button", { name: "閉じる" }));
  expect(screen.queryByRole("region", { name: title })).toBeNull();
});

it("再検索に必要な情報を失敗の理由ごとに表示する", async () => {
  const cases = [
    [
      { kind: "topics", origins: [], candidates: [], javaSnapshot },
      /このファイルに確認できる/,
    ],
    [{ kind: "sourceChanged" }, /保存版が変わりました/],
    [{ kind: "outsideJavaRoots" }, /src\/main\/java または src\/test\/java/],
    [{ kind: "tooLarge" }, /512 KiB/],
    [{ kind: "projectTooLarge" }, /1,024 ファイル/],
    [{ kind: "projectMissingDirectory" }, /Java ファイルを読み込めません/],
    [{ kind: "incomplete" }, /Java ファイルを読み込めません/],
    [{ kind: "syntax" }, /構文エラー/],
    [{ kind: "tooMany" }, /2,048 件/],
    [{ kind: "busy" }, /混み合っています/],
    [{ kind: "cancelled" }, /取り消しました/],
  ] as const;
  const search = vi.fn();
  for (const [result] of cases) search.mockResolvedValueOnce(result);
  search.mockRejectedValueOnce(Error("JDK not found"));
  bridge(search);
  render(file(vi.fn<OpenEditorLocation>().mockResolvedValue(false)));
  const { controls } = await inspect();
  for (const [, message] of cases) {
    expect(await controls.findByText(message)).toBeTruthy();
    fireEvent.click(controls.getByRole("button", { name: "再検索" }));
  }
  expect(await controls.findByText(/JDK 17 以降/)).toBeTruthy();
});
