// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import type { Session } from "../../../src/store.ts";
import { goToFile, shortcuts } from "../settings/keyboard.ts";

import type { Result } from "./search.ts";
import { createSearchIndex, type SearchRequest } from "./searchIndex.ts";

const transport = vi.hoisted(() => ({
  current: undefined as undefined | SearchPeer,
}));
class SearchPeer {
  last?: SearchRequest;
  private readonly search = createSearchIndex();
  private response?: ReturnType<ReturnType<typeof createSearchIndex>>;
  onmessage?: (event: {
    data: { id: number; query: string; results: Result[] };
  }) => void;
  onerror?: () => void;
  constructor() {
    transport.current = this;
  }
  postMessage(request: SearchRequest) {
    this.last = request;
    this.response = this.search(request);
  }
  deliver(...labels: string[]) {
    const request = this.last;
    if (!request) throw Error("No search request");
    this.onmessage?.({
      data: {
        ...request,
        results: labels.map((label) => ({ type: "File", label })),
      },
    });
  }
  complete() {
    if (!this.response) throw Error("検索応答がありません");
    this.onmessage?.({ data: this.response });
  }
  terminate() {}
}
vi.mock("./search.worker.ts?worker", () => ({ default: SearchPeer }));
const { Palette } = await import("./Palette.tsx");
function activePeer() {
  const peer = transport.current;
  if (!peer) throw Error("検索Workerがありません");
  return peer;
}
const setup = () => {
  const select = vi.fn();
  const view = render(
    <Palette
      bindings={shortcuts}
      sessions={[]}
      mode="Search everywhere"
      select={select}
    />,
  );
  const peer = activePeer();
  act(() => peer.deliver("alpha", "bravo"));
  return { peer, select, field: screen.getByRole("combobox"), view };
};
beforeEach(() => {
  vi.useFakeTimers();
  window.grove = { on: () => () => {}, invoke: async () => [] };
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  transport.current?.onerror?.();
  transport.current = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("次の検索が失敗したらマウスでもキーボードでも古い結果を開けない", () => {
  const { peer, select, field } = setup();
  fireEvent.change(field, { target: { value: "updated" } });
  act(() => peer.onerror?.());
  const obsolete = screen.queryAllByRole("option")[0];
  if (obsolete) fireEvent.click(obsolete);
  fireEvent.keyDown(field, { key: "Enter" });
  expect(select).not.toHaveBeenCalled();
  expect(screen.queryAllByRole("option")).toHaveLength(0);
  expect(screen.getByRole("alert")).toBeTruthy();
});
it("遅れて届いた更新で候補の順番が変わっても選択したファイルを維持する", () => {
  const { peer, select, field, view } = setup();
  fireEvent.keyDown(field, { key: "ArrowDown" });
  view.rerender(
    <Palette
      bindings={shortcuts}
      sessions={[]}
      mode="Search everywhere"
      select={select}
      meta={{
        rev: "latest",
        head: "head",
        branch: "main",
        branches: ["main"],
        trees: [],
        files: ["bravo", "alpha"],
        stagedChangesDiffer: false,
      }}
    />,
  );
  act(() => peer.deliver("bravo", "alpha"));
  fireEvent.keyDown(field, { key: "Enter" });
  expect(select).toHaveBeenCalledWith({ type: "File", label: "bravo" });
});
it("次の描画を待たずに連続入力をまとめ、古い検索結果とIMEの確定操作を無視する", () => {
  const { peer, select, field } = setup();
  const post = vi.spyOn(peer, "postMessage");
  fireEvent.change(field, { target: { value: "a" } });
  fireEvent.change(field, { target: { value: "ab" } });
  act(() => vi.advanceTimersByTime(0));
  expect(post).toHaveBeenCalledTimes(1);
  expect(peer.last?.query).toBe("ab");
  act(() => vi.advanceTimersByTime(32));
  expect(post).toHaveBeenCalledTimes(1);
  fireEvent.change(field, { target: { value: "abc" } });
  act(() => peer.deliver("ab"));
  fireEvent.keyDown(field, { key: "Enter" });
  expect(select).not.toHaveBeenCalled();
  act(() => vi.advanceTimersByTime(32));
  expect(peer.last?.query).toBe("abc");
  act(() => peer.deliver("abc"));
  fireEvent.keyDown(field, { key: "Enter", keyCode: 229 });
  expect(select).not.toHaveBeenCalled();
  fireEvent.keyDown(field, { key: "Enter" });
  expect(select).toHaveBeenCalledWith({ type: "File", label: "abc" });
});
it("スクロール前でも末尾の候補へ移動でき、次の検索中は候補を開けない", () => {
  const { peer, field, select } = setup();
  fireEvent.change(field, { target: { value: "sample" } });
  act(() => vi.advanceTimersByTime(32));
  act(() =>
    peer.deliver(
      ...Array.from({ length: 60 }, (_, position) => `sample-${position}`),
    ),
  );
  fireEvent.keyDown(field, { key: "End", ctrlKey: true });
  const last = screen.getByRole("option", { selected: true });
  expect(last.textContent).toContain("sample-59");
  expect(last.getAttribute("aria-setsize")).toBe("60");
  fireEvent.keyDown(field, { key: "ArrowDown" });
  expect(screen.getByRole("option", { selected: true }).textContent).toContain(
    "sample-0",
  );
  fireEvent.keyDown(field, { key: "ArrowUp" });
  fireEvent.keyDown(field, { key: "ArrowUp" });
  expect(screen.getByRole("option", { selected: true }).textContent).toContain(
    "sample-58",
  );
  fireEvent.change(field, { target: { value: "next" } });
  fireEvent.click(last);
  expect(select).not.toHaveBeenCalled();
});
it("スクロールして表示した末尾のファイルを開ける", () => {
  const { peer, field, select } = setup();
  fireEvent.change(field, { target: { value: "path" } });
  act(() => vi.advanceTimersByTime(32));
  act(() =>
    peer.deliver(
      ...Array.from({ length: 60 }, (_, position) => `path-${position}`),
    ),
  );
  expect(screen.queryByRole("option", { name: /path-59/ })).toBeNull();
  fireEvent.scroll(screen.getByRole("listbox"));
  fireEvent.click(screen.getByRole("option", { name: /path-59/ }));
  expect(select).toHaveBeenCalledWith({ type: "File", label: "path-59" });
});
it("新しい検索で先頭候補の位置が変わらなくても画面内に表示する", () => {
  const { peer, field } = setup();
  fireEvent.scroll(screen.getByRole("listbox"));
  const scroll = vi.mocked(Element.prototype.scrollIntoView);
  scroll.mockClear();
  fireEvent.change(field, { target: { value: "new" } });
  act(() => vi.advanceTimersByTime(32));
  act(() => peer.deliver("new.ts", "new.txt"));
  expect(scroll.mock.instances).toContain(
    screen.getByRole("option", { selected: true }),
  );
});

it("要対応検索は履歴の応答に影響されず、解決した要求とアーカイブを除く", () => {
  const { peer, select, field, view } = setup();
  const session = {
    id: "1",
    name: "API",
    base: "base",
    repo: "/repo",
    cwd: "/cwd",
    state: "waiting" as const,
    archived: 0,
  };
  function refresh(state: "waiting" | "running") {
    view.rerender(
      <Palette
        bindings={shortcuts}
        sessions={[
          { ...session, state },
          { ...session, id: "2", archived: 1 },
        ]}
        mode="Search everywhere"
        select={select}
      />,
    );
  }
  refresh("waiting");
  fireEvent.change(field, { target: { value: "@inbox api" } });
  act(() => peer.deliver("obsolete"));
  expect(screen.getAllByRole("option")).toHaveLength(1);
  fireEvent.keyDown(field, { key: "Enter" });
  expect(select).toHaveBeenCalledWith(
    expect.objectContaining({ id: "1", type: "Session" }),
  );
  refresh("running");
  expect(screen.queryByRole("option")).toBeNull();
  fireEvent.change(field, { target: { value: "@running" } });
  expect(screen.getByRole("option").textContent).toContain("API");
  fireEvent.change(field, { target: { value: "alpha" } });
  act(() => vi.runOnlyPendingTimers());
  act(() => peer.deliver("alpha"));
  expect(screen.getByRole("option").textContent).toContain("alpha");
});

it("先頭の待機が解消しても選択中のセッションを維持する", () => {
  const { select, field, view } = setup();
  function show(ids: string[]) {
    const sessions = ids.map((id) => ({
      id,
      name: id,
      base: "base",
      repo: "/repo",
      cwd: "/" + id,
      state: "waiting" as const,
      archived: 0,
    }));
    view.rerender(
      <Palette
        bindings={shortcuts}
        sessions={sessions}
        mode="Search everywhere"
        select={select}
      />,
    );
  }
  show(["A", "B", "C"]);
  fireEvent.change(field, { target: { value: "@waiting" } });
  fireEvent.keyDown(field, { key: "ArrowDown" });
  fireEvent.scroll(screen.getByRole("listbox"));
  const scroll = vi.mocked(Element.prototype.scrollIntoView);
  scroll.mockClear();
  show(["B", "C"]);
  expect(scroll.mock.instances).toContain(
    screen.getByRole("option", { selected: true }),
  );
  scroll.mockClear();
  show(["B", "C"]);
  expect(scroll).not.toHaveBeenCalled();
  show([...Array.from({ length: 40 }, (_, i) => String(i)), "B", "C"]);
  expect(scroll.mock.instances).toContain(
    screen.getByRole("option", { selected: true }),
  );
  fireEvent.wheel(screen.getByRole("listbox"));
  scroll.mockClear();
  show(["B", "C"]);
  expect(scroll).not.toHaveBeenCalled();
  fireEvent.keyDown(field, { key: "Enter" });
  expect(select).toHaveBeenCalledWith(expect.objectContaining({ id: "B" }));
});

it("手動スクロールでは先頭に戻らず、先頭への追加後も初期選択が変わらない", () => {
  const { select, field, view } = setup();
  function show(ids: string[]) {
    const sessions = ids.map((id) => ({
      id,
      name: id,
      base: "base",
      repo: "/repo",
      cwd: "/" + id,
      state: "waiting" as const,
      archived: 0,
    }));
    view.rerender(
      <Palette
        bindings={shortcuts}
        sessions={sessions}
        mode="Search everywhere"
        select={select}
      />,
    );
  }
  show(["B", "C"]);
  fireEvent.change(field, { target: { value: "@waiting" } });
  vi.mocked(Element.prototype.scrollIntoView).mockClear();
  fireEvent.scroll(screen.getByRole("listbox"));
  show(["B", "C"]);
  expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
  show(["A", "B", "C"]);
  expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
  fireEvent.keyDown(field, { key: "Enter" });
  expect(select).toHaveBeenCalledWith(expect.objectContaining({ id: "B" }));
});

it("パレットを開いた後に読み込んだプラグインも入力中の検索に反映する", () => {
  const props = {
    bindings: shortcuts,
    sessions: [],
    mode: "Commands" as const,
    select: vi.fn(),
  };
  const { rerender } = render(<Palette {...props} plugins={[]} />);
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "Echo" } });
  const plugin = { type: "Plugin", id: "team.test.echo", label: "Echo" };
  rerender(
    <Palette
      {...props}
      plugins={[plugin]}
      pluginTitle={() => "team.test.echo"}
    />,
  );
  expect(screen.getByRole("option", { name: /Echo/ }).title).toBe(
    "team.test.echo",
  );
  fireEvent.click(screen.getByRole("option", { name: /Echo/ }));
  expect(props.select).toHaveBeenCalledWith(plugin);
});

const monthly: Session = {
  id: "monthly-invoices",
  name: "monthly invoices",
  base: "base",
  repo: "/repo",
  cwd: "/worktrees/monthly",
  state: "ready",
  archived: 0,
};
const workspace = {
  rev: "latest",
  head: "head",
  branch: "main",
  branches: ["main"],
  trees: ["/worktrees/monthly"],
  files: ["monthly-log.txt"],
  stagedChangesDiffer: false,
};

function openPalette() {
  const select = vi.fn();
  const view = render(
    <Palette
      bindings={shortcuts}
      mode="Search everywhere"
      sessions={[monthly]}
      meta={workspace}
      select={select}
    />,
  );
  return {
    view,
    select,
    field: screen.getByRole("combobox"),
    peer: activePeer(),
  };
}

type HistoryRow = { seq: number; sid: string; text: string };

function searchFor(field: HTMLElement, peer: SearchPeer, query: string) {
  fireEvent.change(field, { target: { value: query } });
  act(() => vi.runOnlyPendingTimers());
  act(() => peer.complete());
}

it("検索中に追加履歴が届いたら同じ検索語で照合し直し、空白の履歴を除いて元の会話を開く", async () => {
  const reply = deferred<HistoryRow[]>();
  window.grove.invoke = vi.fn().mockReturnValue(reply.promise);
  const { peer, field, select } = openPalette();
  act(() => peer.complete());
  searchFor(field, peer, "monthly");
  expect(
    screen.getByRole("option", { name: /セッション.*monthly invoices/ }),
  ).toBeTruthy();
  expect(
    screen.getByRole("option", { name: /作業ツリー.*\/worktrees\/monthly/ }),
  ).toBeTruthy();
  const existing = screen.getByRole("option", { name: /monthly-log.txt/ });

  fireEvent.change(field, { target: { value: "monthly rules" } });
  act(() => vi.runOnlyPendingTimers());
  await act(async () =>
    reply.resolve([
      { seq: 42, sid: monthly.id, text: "monthly rules reviewed" },
      { seq: 41, sid: monthly.id, text: "  \t\n" },
    ]),
  );
  act(() => peer.complete());
  expect(screen.getByRole("listbox").getAttribute("aria-busy")).toBe("true");
  expect(
    screen.queryByRole("option", { name: /monthly rules reviewed/ }),
  ).toBeNull();
  fireEvent.click(existing);
  fireEvent.keyDown(field, { key: "Enter" });
  expect(select).not.toHaveBeenCalled();

  act(() => peer.complete());
  const history = screen.getByRole("option", {
    name: /会話履歴.*monthly rules reviewed.*monthly invoices/,
  });
  expect(screen.getAllByRole("option", { name: /会話履歴/ })).toHaveLength(1);
  expect(screen.getByRole("listbox").getAttribute("aria-busy")).toBe("false");
  fireEvent.click(history);
  expect(select).toHaveBeenCalledExactlyOnceWith({
    type: "History",
    id: monthly.id,
    seq: 42,
    label: "monthly rules reviewed",
  });

  searchFor(field, peer, "");
  fireEvent.scroll(screen.getByRole("listbox"));
  expect(screen.getAllByRole("option", { name: /会話履歴/ })).toHaveLength(1);
});

it("履歴の取得に失敗してもファイルを開け、再びパレットを開くと履歴を検索できる", async () => {
  window.grove.invoke = vi
    .fn()
    .mockRejectedValueOnce(new Error("History unavailable"))
    .mockResolvedValueOnce([
      { seq: 18, sid: monthly.id, text: "monthly reminder" },
    ]);
  const first = openPalette();
  await act(async () => first.peer.complete());
  expect(screen.getByRole("alert").textContent).toBe(
    "会話履歴を取得できませんでした。",
  );
  searchFor(first.field, first.peer, "monthly");
  fireEvent.click(screen.getByRole("option", { name: /monthly-log.txt/ }));
  expect(first.select).toHaveBeenCalledExactlyOnceWith({
    type: "File",
    label: "monthly-log.txt",
  });
  first.view.unmount();

  const next = openPalette();
  await act(async () => next.peer.complete());
  act(() => next.peer.complete());
  searchFor(next.field, next.peer, "monthly");
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.click(screen.getByRole("option", { name: /monthly reminder/ }));
  expect(next.select).toHaveBeenCalledExactlyOnceWith({
    type: "History",
    label: "monthly reminder",
    id: monthly.id,
    seq: 18,
  });
});

it("閉じたパレットの履歴読込が失敗しても、開き直した検索に警告を出さない", async () => {
  const release = deferred<void>();
  window.grove.invoke = vi
    .fn()
    .mockReturnValueOnce(
      release.promise.then(() => {
        throw new Error("Previous palette closed");
      }),
    )
    .mockResolvedValueOnce([
      { seq: 19, sid: monthly.id, text: "monthly updated" },
    ]);
  const first = openPalette();
  first.view.unmount();
  const { field, peer, select } = openPalette();
  await act(async () => peer.complete());
  act(() => peer.complete());
  await act(async () => release.resolve());
  searchFor(field, peer, "monthly");
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.click(screen.getByRole("option", { name: /monthly updated/ }));
  expect(select).toHaveBeenCalledExactlyOnceWith({
    type: "History",
    label: "monthly updated",
    id: monthly.id,
    seq: 19,
  });
});

it("検索Workerへの履歴送信に失敗したら古い候補を閉じ、開き直しで未反映の履歴を再取得する", async () => {
  const newest = { seq: 24, sid: monthly.id, text: "monthly close verified" };
  const indexed = { seq: 23, sid: monthly.id, text: "monthly close requested" };
  const history = [newest, indexed];
  const firstReply = deferred<HistoryRow[]>();
  window.grove.invoke = vi
    .fn<Window["grove"]["invoke"]>()
    .mockResolvedValueOnce([indexed])
    .mockReturnValueOnce(firstReply.promise)
    .mockImplementation(async (_method, after) =>
      history.filter(({ seq }) => seq > Number(after)),
    );
  const indexedPalette = openPalette();
  await act(async () => indexedPalette.peer.complete());
  act(() => indexedPalette.peer.complete());
  searchFor(indexedPalette.field, indexedPalette.peer, "monthly close");
  expect(
    screen.getByRole("option", { name: /monthly close requested/ }),
  ).toBeTruthy();
  indexedPalette.view.unmount();

  const first = openPalette();
  act(() => first.peer.complete());
  vi.spyOn(first.peer, "postMessage").mockImplementationOnce(() => {
    throw new DOMException("Worker messaging unavailable", "DataCloneError");
  });
  await act(async () => firstReply.resolve([newest]));
  expect(screen.getByRole("alert").textContent).toBe(
    "検索に失敗しました。もう一度開いてください。",
  );
  expect(screen.queryByRole("option")).toBeNull();
  fireEvent.change(first.field, { target: { value: "monthly" } });
  expect(screen.getByRole("listbox").getAttribute("aria-busy")).toBe("false");
  fireEvent.keyDown(first.field, { key: "Enter" });
  expect(first.select).not.toHaveBeenCalled();
  first.view.unmount();

  const next = openPalette();
  expect(next.peer).not.toBe(first.peer);
  await act(async () => next.peer.complete());
  act(() => next.peer.complete());
  searchFor(next.field, next.peer, "monthly");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(
    screen.getByRole("option", { name: /monthly close requested/ }),
  ).toBeTruthy();
  fireEvent.click(
    screen.getByRole("option", { name: /monthly close verified/ }),
  );
  expect(next.select).toHaveBeenCalledExactlyOnceWith({
    type: "History",
    label: "monthly close verified",
    id: monthly.id,
    seq: 24,
  });
});

it("ポインター操作の間も検索欄にフォーカスを残し、押した結果を開く", async () => {
  vi.useRealTimers();
  const { field, select } = setup();
  field.focus();
  const result = screen.getByRole("option", { name: /bravo/ });
  const pointerState = await userEvent.pointer({
    keys: "[MouseLeft>]",
    target: result,
  });
  expect(document.activeElement).toBe(field);
  expect(select).not.toHaveBeenCalled();
  await userEvent.pointer(
    { keys: "[/MouseLeft]", target: result },
    { pointerState },
  );
  expect(select).toHaveBeenCalledExactlyOnceWith({
    type: "File",
    label: "bravo",
  });
});

it("要対応の絞り込み中に届いた会話履歴を、通常の検索に戻るまで保持する", async () => {
  const history = deferred<HistoryRow[]>();
  window.grove.invoke = vi.fn().mockReturnValue(history.promise);
  const select = vi.fn();
  render(
    <Palette
      bindings={shortcuts}
      mode="Search everywhere"
      sessions={[{ ...monthly, state: "waiting" }]}
      meta={workspace}
      select={select}
    />,
  );
  const field = screen.getByRole("combobox");
  const peer = activePeer();
  fireEvent.change(field, { target: { value: "@waiting monthly" } });
  await act(async () =>
    history.resolve([{ seq: 31, sid: monthly.id, text: "monthly history" }]),
  );
  act(() => peer.complete());
  expect(screen.getAllByRole("option")).toHaveLength(1);
  const waiting = screen.getByRole("option", {
    name: /セッション.*monthly invoices/,
  });
  expect(waiting.getAttribute("aria-selected")).toBe("true");
  searchFor(field, peer, "monthly history");
  fireEvent.keyDown(field, { key: "Enter" });
  expect(select).toHaveBeenCalledExactlyOnceWith({
    type: "History",
    label: "monthly history",
    id: monthly.id,
    seq: 31,
  });
});

it("横断検索から作業ツリーの本文検索とTODO・FIXME検索を選べる", () => {
  const openWorktreeSearch = vi.fn();
  const openTodos = vi.fn();
  render(
    <Palette
      mode="Search everywhere"
      sessions={[monthly]}
      select={vi.fn()}
      bindings={shortcuts}
      openWorktreeSearch={openWorktreeSearch}
      openTodos={openTodos}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "作業ツリー内を検索" }));
  expect(openWorktreeSearch).toHaveBeenCalledOnce();
  expect(openTodos).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "TODO・FIXME" }));
  expect(openTodos).toHaveBeenCalledOnce();
  expect(openWorktreeSearch).toHaveBeenCalledOnce();
});

it("ウィンドウの寸法を変えた後に末尾の検索結果を開ける", () => {
  const { field, peer, select } = setup();
  fireEvent.change(field, { target: { value: "path" } });
  act(() => vi.runOnlyPendingTimers());
  act(() =>
    peer.deliver(...Array.from({ length: 60 }, (_, index) => `path-${index}`)),
  );
  fireEvent(window, new Event("resize"));
  fireEvent.click(screen.getByRole("option", { name: /path-59/ }));
  expect(select).toHaveBeenCalledExactlyOnceWith({
    type: "File",
    label: "path-59",
  });
});

it("プラグインが無効になったら再検索中の旧候補を実行せず、更新後の候補から取り除く", () => {
  const select = vi.fn();
  const plugin = {
    type: "Plugin",
    id: "team.test.report",
    label: "monthly report",
  };
  const base = {
    mode: "Search everywhere" as const,
    sessions: [monthly],
    select,
    meta: workspace,
    bindings: shortcuts,
  };
  const view = render(
    <Palette
      {...base}
      plugins={[plugin]}
      pluginTitle={() => "Team · monthly report"}
    />,
  );
  const peer = activePeer();
  act(() => peer.complete());
  searchFor(screen.getByRole("combobox"), peer, "monthly report");
  expect(screen.getByRole("option", { name: /monthly report/ }).title).toBe(
    "Team · monthly report",
  );
  view.rerender(
    <Palette {...base} plugins={[]} pluginTitle={() => undefined} />,
  );
  const oldResult = screen.getByRole("option", { name: /monthly report/ });
  expect(oldResult.title).toBe("monthly report");
  fireEvent.click(oldResult);
  expect(select).not.toHaveBeenCalled();
  act(() => peer.complete());
  expect(screen.queryByRole("option", { name: /monthly report/ })).toBeNull();
});

it("ファイル限定では履歴を取得せず、作業ツリーの一覧が更新されたら古い候補を開けない", () => {
  const invoke = vi.fn().mockResolvedValue([]);
  window.grove.invoke = invoke;
  const select = vi.fn();
  const props = {
    bindings: shortcuts,
    mode: goToFile,
    sessions: [monthly],
    select,
  } satisfies Parameters<typeof Palette>[0];
  const { rerender } = render(
    <Palette {...props} meta={{ ...workspace, files: ["old/@inbox.txt"] }} />,
  );
  const peer = activePeer();
  const field = screen.getByRole("combobox", { name: "ファイルを探して開く" });
  act(() => peer.complete());
  searchFor(field, peer, "@inbox");
  const obsolete = screen.getByRole("option", { name: /old\/@inbox.txt/ });

  fireEvent.change(field, { target: { value: "@inbox.txt" } });
  act(() => vi.runOnlyPendingTimers());
  const oldRequest = peer.last;
  if (!oldRequest) throw Error("検索要求がありません");
  fireEvent.click(obsolete);
  fireEvent.keyDown(field, { key: "Enter" });
  expect(select).not.toHaveBeenCalled();

  rerender(
    <Palette {...props} meta={{ ...workspace, files: ["new/@inbox.txt"] }} />,
  );
  act(() =>
    peer.onmessage?.({
      data: {
        id: oldRequest.id,
        query: oldRequest.query,
        results: [{ type: "File", label: "old/@inbox.txt" }],
      },
    }),
  );
  fireEvent.click(obsolete);
  fireEvent.keyDown(field, { key: "Enter" });
  expect(select).not.toHaveBeenCalled();

  act(() => peer.complete());
  expect(screen.queryByRole("option", { name: /old\/@inbox.txt/ })).toBeNull();
  fireEvent.keyDown(field, { key: "Enter" });
  expect(select).toHaveBeenCalledExactlyOnceWith({
    type: "File",
    label: "new/@inbox.txt",
  });
  expect(invoke).not.toHaveBeenCalled();

  const lastSearch = peer.last;
  rerender(<Palette {...props} />);
  expect(peer.last).toBe(lastSearch);
  expect(screen.queryByRole("option")).toBeNull();
  expect(screen.getByRole("listbox").getAttribute("aria-busy")).toBe("true");
  fireEvent.keyDown(field, { key: "Enter" });
  expect(select).toHaveBeenCalledTimes(1);

  rerender(<Palette {...props} fileListFailed />);
  expect(screen.queryByRole("option")).toBeNull();
  expect(screen.getByRole("listbox").getAttribute("aria-busy")).toBe("false");
  expect(screen.getByRole("alert").textContent).toContain(
    "ファイル一覧を取得できませんでした",
  );
});

it("横断検索からファイル検索を開き直したら同名のセッションを混ぜず、@inbox もファイル名として探す", () => {
  const select = vi.fn();
  const props = {
    sessions: [monthly],
    bindings: shortcuts,
    meta: { ...workspace, files: ["monthly invoices", "@inbox notes"] },
    select,
  };
  const all = render(<Palette {...props} mode="Search everywhere" />);
  const peer = activePeer();
  act(() => peer.complete());
  searchFor(screen.getByRole("combobox"), peer, "monthly");
  expect(
    screen.getAllByRole("option", { name: /monthly invoices/ }),
  ).toHaveLength(2);
  all.unmount();

  render(<Palette {...props} mode={goToFile} />);
  const field = screen.getByRole("combobox");
  const files = activePeer();
  act(() => files.complete());
  searchFor(field, files, "monthly");
  expect(screen.getAllByRole("option")).toHaveLength(1);
  searchFor(field, files, "@inbox");
  fireEvent.keyDown(field, { key: "Enter" });
  expect(select).toHaveBeenCalledExactlyOnceWith({
    type: "File",
    label: "@inbox notes",
  });
});
