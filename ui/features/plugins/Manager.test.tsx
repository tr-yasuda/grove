// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { Manager } from "./Manager.tsx";
import { usePlugins } from "./registry.ts";
import { checkStartup } from "./runtime.ts";
import type { Plugin } from "./sdk/manifest.ts";

vi.mock("./runtime.ts", () => ({ checkStartup: vi.fn() }));

const report = {
  api: 1,
  id: "example.report",
  version: "1.0.0",
  name: "帳票",
  description: "作業結果を集計します",
  permissions: ["session"],
  settings: [{ id: "prefix", title: "見出し", initial: "初期値" }],
  commands: [{ id: "report", title: "集計する" }],
  preview: [],
  source: "function activate(input) { return input.settings.prefix }",
} satisfies Plugin;
const reportAction = "帳票 · 集計する (example.report)";

function installedRegistry() {
  return JSON.stringify([
    {
      plugin: report,
      enabled: true,
      projects: {},
      settings: { prefix: "保存済み" },
    },
  ]);
}

// IndexedDB controls when a staged write completes or aborts. The manager
// still opens, reads, validates and writes through Grove's storage functions.
function database(saved?: unknown) {
  let nextWrite: Promise<DOMException | undefined> | undefined;
  vi.stubGlobal("indexedDB", {
    open() {
      const request: { result: typeof connection; onsuccess?: () => void } = {
        result: connection,
      };
      queueMicrotask(() => request.onsuccess?.());
      return request;
    },
  });
  const connection = {
    close() {},
    transaction() {
      let aborted = false;
      let candidate: string | undefined;
      const transaction: {
        error: DOMException | null;
        onabort?: () => void;
        oncomplete?: () => void;
        objectStore: () => typeof store;
        abort: () => void;
      } = {
        error: null,
        objectStore: () => store,
        abort() {
          aborted = true;
          queueMicrotask(() => transaction.onabort?.());
        },
      };
      const store = {
        get() {
          const request: { result: unknown; onsuccess?: () => void } = {
            result: saved,
          };
          queueMicrotask(async () => {
            request.onsuccess?.();
            if (aborted || candidate === undefined) return;
            const pending = nextWrite;
            nextWrite = undefined;
            const error = await pending;
            if (error) {
              transaction.error = error;
              transaction.abort();
            } else {
              saved = candidate;
              transaction.oncomplete?.();
            }
          });
          return request;
        },
        put(value: string) {
          candidate = value;
        },
      };
      return transaction;
    },
  };
  return {
    holdNextWrite() {
      const result = deferred<DOMException | undefined>();
      nextWrite = result.promise;
      return result;
    },
  };
}

function Plugins({ repo = "東" }: { repo?: string }) {
  const plugins = usePlugins(repo);
  return (
    <>
      <Manager {...plugins} repo={repo} />
      <ul aria-label="使用可能なプラグインコマンド">
        {plugins.actions.map(({ id, label }) => (
          <li key={id}>{label}</li>
        ))}
      </ul>
    </>
  );
}

const button = (name: string) => screen.getByRole("button", { name });
const heading = (name: string | RegExp) =>
  screen.findByRole("heading", { name });
const actions = () =>
  within(screen.getByRole("list", { name: "使用可能なプラグインコマンド" }));
const installed = (panel: Pick<typeof screen, "getByRole"> = screen) =>
  within(
    panel.getByRole("heading", { name: /^帳票 · \d/ }).closest("article")!,
  );

async function selectPackage(
  user: ReturnType<typeof userEvent.setup>,
  plugin: Plugin,
) {
  await user.upload(
    screen.getByLabelText("ディスクからインストール"),
    new File([JSON.stringify(plugin)], "report.grove.json"),
  );
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  delete (window as Partial<Window>).grove;
});

it("確認したパッケージを導入し、プロジェクトごとの無効化と設定を次回起動へ引き継ぐ", async () => {
  database();
  const user = userEvent.setup();
  const view = render(<Plugins />);
  await heading(/Markdown Preview/);
  expect(actions().queryByText(reportAction)).toBeNull();

  await selectPackage(user, report);
  await heading("帳票 · 1.0.0");
  expect(screen.getByText("report.grove.json")).toBeDefined();
  expect(screen.getByText(/セッション名と状態/)).toBeDefined();
  expect(actions().queryByText(reportAction)).toBeNull();
  expect(checkStartup).not.toHaveBeenCalled();
  await user.click(button("インストール"));
  await actions().findByText(reportAction);
  const original = installed();
  await user.clear(original.getByRole("textbox", { name: "見出し" }));
  await user.type(
    original.getByRole("textbox", { name: "見出し" }),
    "今週の集計",
  );
  await user.click(original.getByRole("button", { name: "設定を保存" }));
  await user.click(
    await original.findByRole("button", { name: "このプロジェクトで無効化" }),
  );
  await original.findByRole("button", { name: "このプロジェクトで有効化" });
  expect(actions().queryByText(reportAction)).toBeNull();
  view.rerender(<Plugins repo="西" />);
  expect(actions().getByText(reportAction)).toBeDefined();
  view.unmount();

  render(<Plugins />);
  await heading("帳票 · 1.0.0");
  expect(
    installed().getByRole<HTMLInputElement>("textbox", { name: "見出し" })
      .value,
  ).toBe("今週の集計");
  expect(actions().queryByText(reportAction)).toBeNull();
  await user.click(installed().getByRole("button", { name: "全体で無効化" }));
  await installed().findByRole("button", { name: "全体で有効化" });
  await user.click(installed().getByRole("button", { name: "全体で有効化" }));
  await actions().findByText(reportAction);
});

it("更新に失敗しても現行版のコマンドと設定を保ち、修復後に更新や切り戻しができる", async () => {
  const store = database(installedRegistry());
  const user = userEvent.setup();
  const view = render(<Plugins />);
  await heading("帳票 · 1.0.0");
  const replacement: Plugin = {
    ...report,
    version: "2.0.0",
    commands: [{ id: "detail", title: "明細を出す" }],
    settings: [{ id: "unit", title: "集計単位", initial: "件" }],
    permissions: ["session", "changes"],
  };
  await selectPackage(user, replacement);
  await heading("帳票 · 1.0.0 → 2.0.0");
  expect(screen.getByText(/追加 変更ファイル名と状態/)).toBeDefined();
  vi.mocked(checkStartup).mockRejectedValueOnce(new Error("起動確認失敗"));
  await user.click(button("更新"));
  expect((await screen.findByRole("alert")).textContent).toMatch(
    /起動を確認できません/,
  );
  expect(actions().getByText(reportAction)).toBeDefined();

  const write = store.holdNextWrite();
  await user.click(button("更新"));
  expect(await screen.findByText("保存中…")).toBeDefined();
  expect(actions().getByText(reportAction)).toBeDefined();
  expect(button("更新").hasAttribute("disabled")).toBe(true);
  await act(() =>
    write.resolve(new DOMException("容量不足", "QuotaExceededError")),
  );
  expect((await screen.findByRole("alert")).textContent).toMatch(
    /変更前の設定を保持/,
  );
  expect(actions().getByText(reportAction)).toBeDefined();
  view.unmount();

  render(<Plugins />);
  await heading("帳票 · 1.0.0");
  expect(
    installed().getByRole<HTMLInputElement>("textbox", { name: "見出し" })
      .value,
  ).toBe("保存済み");
  await selectPackage(user, replacement);
  await user.click(await screen.findByRole("button", { name: "更新" }));
  await actions().findByText("帳票 · 明細を出す (example.report)");
  expect(actions().queryByText(reportAction)).toBeNull();
  const rollback = installed().getByRole("button", { name: "1.0.0 に戻す" });
  await user.click(rollback);
  await user.click(button("キャンセル"));
  expect(document.activeElement).toBe(rollback);
  await user.click(rollback);
  await user.click(button("切り戻す"));
  await actions().findByText(reportAction);
  expect(
    installed().getByRole<HTMLInputElement>("textbox", { name: "見出し" })
      .value,
  ).toBe("保存済み");
});

it("旧設定を移行できない間は元の設定を残し、次回起動で移行してから拡張を有効にする", async () => {
  const store = database();
  const legacy = installedRegistry();
  localStorage.setItem("grove.plugins", legacy);
  const flushDraftStorage = vi.fn(async () => {
    expect(localStorage.getItem("grove.plugins")).toBeNull();
  });
  window.grove = { flushDraftStorage, invoke: vi.fn(), on: () => () => {} };
  const write = store.holdNextWrite();
  const view = render(<Plugins />);
  expect(screen.getByText("読み込み中…")).toBeDefined();
  expect(actions().queryByText(reportAction)).toBeNull();
  await act(() =>
    write.resolve(new DOMException("容量不足", "QuotaExceededError")),
  );
  expect((await screen.findByRole("alert")).textContent).toMatch(/拡張を停止/);
  expect(screen.queryByRole("button", { name: "Marketplace" })).toBeNull();
  expect(localStorage.getItem("grove.plugins")).toBe(legacy);
  expect(flushDraftStorage).not.toHaveBeenCalled();
  view.unmount();

  const reopened = render(<Plugins />);
  await actions().findByText(reportAction);
  expect(flushDraftStorage).toHaveBeenCalledTimes(1);
  expect(
    installed().getByRole<HTMLInputElement>("textbox", { name: "見出し" })
      .value,
  ).toBe("保存済み");
  reopened.unmount();
  render(<Plugins />);
  await actions().findByText(reportAction);
  expect(flushDraftStorage).toHaveBeenCalledTimes(1);
});

it("利用者が取得した配布元と権限を確認してから導入し、明示的に承認したときだけ削除する", async () => {
  database();
  const fetched = deferred<string>();
  const invoke = vi.fn().mockReturnValueOnce(fetched.promise);
  window.grove = { invoke, on: () => () => {} };
  const user = userEvent.setup();
  const view = render(<Plugins />);
  await user.click(await screen.findByRole("button", { name: "Marketplace" }));
  await user.click(screen.getByText("配布元を変更"));
  const source = "https://author.example/catalog.json";
  await user.type(
    screen.getByRole("textbox", { name: "カタログ URL" }),
    source,
  );
  expect(invoke).not.toHaveBeenCalled();
  await user.click(button("取得"));
  expect(invoke).toHaveBeenCalledExactlyOnceWith("pluginCatalog", source);
  expect(screen.getByText("取得中…")).toBeDefined();
  expect(button("取得").hasAttribute("disabled")).toBe(true);
  await act(() => fetched.resolve(JSON.stringify([report])));
  await heading("帳票 · 1.0.0");
  const search = screen.getByRole("searchbox", { name: "プラグインを検索" });
  await user.type(search, "存在しない操作");
  expect(screen.getByText("一致するプラグインはありません。")).toBeDefined();
  await user.clear(search);
  await user.type(search, "集計する");
  expect(invoke).toHaveBeenCalledTimes(1);

  invoke.mockResolvedValueOnce(JSON.stringify([{ ...report, api: 2 }]));
  await user.click(button("取得"));
  expect((await screen.findByRole("alert")).textContent).toMatch(/取得に失敗/);
  const details = button("詳細");
  await user.click(details);
  const confirmation = within(screen.getByRole("article"));
  expect(confirmation.getByText(source)).toBeDefined();
  expect(confirmation.getByText(/セッション名と状態/)).toBeDefined();
  expect(actions().queryByText(reportAction)).toBeNull();
  await user.click(button("キャンセル"));
  expect(document.activeElement).toBe(details);
  await user.click(details);
  await user.click(button("インストール"));
  await actions().findByText(reportAction);

  const confirmRemoval = vi
    .fn()
    .mockReturnValueOnce(false)
    .mockReturnValueOnce(true);
  vi.stubGlobal("confirm", confirmRemoval);
  await user.click(
    installed().getByRole("button", { name: "アンインストール" }),
  );
  expect(actions().getByText(reportAction)).toBeDefined();
  await user.click(
    installed().getByRole("button", { name: "アンインストール" }),
  );
  await screen.findByRole("heading", { name: /Markdown Preview/ });
  expect(actions().queryByText(reportAction)).toBeNull();
  view.unmount();

  render(<Plugins />);
  await heading(/Markdown Preview/);
  expect(screen.queryByRole("heading", { name: "帳票 · 1.0.0" })).toBeNull();
  expect(actions().queryByText(reportAction)).toBeNull();
});

it("保存したカタログをファイルから読み、追加ページを読み込まなくても全件から検索できる", async () => {
  database();
  const invoke = vi.fn<Window["grove"]["invoke"]>();
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(<Plugins />);
  await user.click(await screen.findByRole("button", { name: "Marketplace" }));
  await user.click(screen.getByText("配布元を変更"));
  const file = screen.getByLabelText("カタログを開く");
  const available = Array.from({ length: 61 }, (_, index) => ({
    ...report,
    id: "example.report-" + (index + 1),
    name: "帳票 " + (index + 1),
  }));
  await user.upload(
    file,
    new File([JSON.stringify(available)], "offline.json"),
  );
  await heading("帳票 1 · 1.0.0");
  expect(screen.getAllByRole("button", { name: "詳細" })).toHaveLength(60);
  const search = screen.getByRole("searchbox", { name: "プラグインを検索" });
  await user.type(search, "example.report-61");
  expect(screen.getAllByRole("button", { name: "詳細" })).toHaveLength(1);
  expect(await heading("帳票 61 · 1.0.0")).toBeDefined();
  await user.clear(search);
  await user.click(button("さらに表示"));
  expect(screen.getAllByRole("button", { name: "詳細" })).toHaveLength(61);
  expect(screen.queryByRole("button", { name: "さらに表示" })).toBeNull();
  await user.upload(
    file,
    new File([" ".repeat(4 * 1024 * 1024 + 1)], "oversize.json"),
  );
  expect((await screen.findByRole("alert")).textContent).toContain(
    "全体 4 MiB",
  );
  expect(screen.getByText("offline.json")).toBeDefined();
  expect(screen.getAllByRole("button", { name: "詳細" })).toHaveLength(61);
  expect(invoke).not.toHaveBeenCalled();
});

it("別の画面が保存した設定を、古い画面の無効化操作で上書きしない", async () => {
  database(installedRegistry());
  const user = userEvent.setup();
  const view = render(
    <>
      <section aria-label="最初に開いた設定">
        <Plugins />
      </section>
      <section aria-label="別の設定画面">
        <Plugins />
      </section>
    </>,
  );
  const first = within(
    screen.getByRole("region", { name: "最初に開いた設定" }),
  );
  const other = within(screen.getByRole("region", { name: "別の設定画面" }));
  const field = await first.findByRole("textbox", { name: "見出し" });
  await other.findByRole("heading", { name: "帳票 · 1.0.0" });
  await user.clear(field);
  await user.type(field, "別画面より先に保存");
  const saved = first.getByRole("button", { name: "設定を保存" });
  await user.click(saved);
  await user.click(
    installed(other).getByRole("button", { name: "このプロジェクトで無効化" }),
  );
  expect((await other.findByRole("alert")).textContent).toMatch(
    /変更前の設定を保持/,
  );
  expect(other.getByText(reportAction)).toBeDefined();
  view.unmount();

  render(<Plugins />);
  await actions().findByText(reportAction);
  expect(
    installed().getByRole<HTMLInputElement>("textbox", { name: "見出し" })
      .value,
  ).toBe("別画面より先に保存");
});
