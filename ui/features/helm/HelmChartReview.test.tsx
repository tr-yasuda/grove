// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import type { HelmReviewResult } from "../../../src/modules/helm/contract.ts";
import HelmChartReview from "./HelmChartReview.tsx";

const chart = "deploy/Chart.yaml";
const session = "session";

function open(invoke: Window["grove"]["invoke"]) {
  const user = userEvent.setup();
  const handler = vi.fn(invoke);
  vi.stubGlobal("grove", { invoke: handler });
  const close = vi.fn();
  const view = render(
    <HelmChartReview
      chart={chart}
      session={session}
      blocked={false}
      close={close}
    />,
  );
  return { user, handler, close, view };
}

function compareButton() {
  return screen.getByRole("button", { name: /^比較する$/ });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("値ファイルの順を保って結果を表示し、入力を変えると古い結果を隠す", async () => {
  const { user, handler, close } = open(async () => ({
    kind: "compared",
    resources: [
      {
        change: "changed",
        group: "apps",
        kind: "Deployment",
        namespace: null,
        name: "orders",
      },
    ],
  }));
  const release = screen.getByRole("textbox", { name: "リリース名" });
  expect(document.activeElement).toBe(release);
  await user.clear(release);
  await user.type(release, "orders");
  const namespace = screen.getByRole("textbox", { name: "名前空間" });
  await user.clear(namespace);
  await user.type(namespace, "test");
  await user.type(
    screen.getByRole("textbox", { name: /値ファイル/ }),
    "one.yaml{enter}{enter}two.yaml",
  );
  await user.click(compareButton());
  expect(handler).toHaveBeenCalledExactlyOnceWith(
    "compareHelmChart",
    session,
    expect.any(String),
    {
      chart,
      release: "orders",
      namespace: "test",
      values: ["one.yaml", "two.yaml"],
    },
  );
  expect(
    within(await screen.findByRole("row", { name: /orders/ }))
      .getAllByRole("cell")
      .map((cell) => cell.textContent),
  ).toEqual(["変更", "apps / Deployment", "—", "orders"]);
  expect(screen.getByRole("status").textContent).toContain(
    "変更のあるリソースは 1 件です。",
  );
  await user.type(release, "-local");
  expect(screen.queryByRole("table")).toBeNull();
  await user.click(screen.getByRole("button", { name: "閉じる" }));
  expect(close).toHaveBeenCalledOnce();
});

it("中止を待つ間は再実行を止め、遅れて返った比較結果を表示しない", async () => {
  const pending = deferred<HelmReviewResult>();
  const stopping = deferred<void>();
  const { user, handler } = open(async (method) => {
    if (method === "compareHelmChart") return pending.promise;
    if (method === "cancelHelmChartComparison") return stopping.promise;
  });
  await user.click(compareButton());
  await screen.findByText("比較中…");
  await user.click(screen.getByRole("button", { name: /^中止$/ }));
  expect(handler.mock.calls[1]).toEqual([
    "cancelHelmChartComparison",
    session,
    handler.mock.calls[0][2],
  ]);
  expect((compareButton() as HTMLButtonElement).disabled).toBe(true);
  await act(async () => pending.resolve({ kind: "compared", resources: [] }));
  expect(screen.queryByText("リソースに差分がありません。")).toBeNull();
  await act(async () => stopping.resolve());
  await screen.findByText("比較を中止しました。");
  expect((compareButton() as HTMLButtonElement).disabled).toBe(false);
});

it.each([
  { kind: "unstable", side: "base", text: "セッション開始時" },
  {
    kind: "duplicateResource",
    side: "workspace",
    text: "保存済みの作業ツリー",
  },
  { kind: "limited", text: "比較の処理時間または入力・出力の上限" },
] as const)(
  "比較できない理由を表示する ($kind)",
  async ({ text, ...reply }) => {
    const { user } = open(async () => reply);
    await user.click(compareButton());
    expect((await screen.findByRole("alert")).textContent).toContain(text);
  },
);

it("未保存になった時点で処理を止め、保存後の比較だけを表示する", async () => {
  const comparison = deferred<HelmReviewResult>();
  let started = 0;
  const { user, handler, close, view } = open(async (method) => {
    if (method === "compareHelmChart") {
      if (++started === 1) return comparison.promise;
      return { kind: "compared", resources: [] };
    }
  });
  await user.click(compareButton());
  view.rerender(
    <HelmChartReview chart={chart} session={session} blocked close={close} />,
  );
  expect(handler.mock.calls[1]).toEqual([
    "cancelHelmChartComparison",
    session,
    handler.mock.calls[0][2],
  ]);
  expect((compareButton() as HTMLButtonElement).disabled).toBe(true);
  await act(async () =>
    comparison.resolve({ kind: "compared", resources: [] }),
  );
  expect(screen.queryByText("リソースに差分がありません。")).toBeNull();
  view.rerender(
    <HelmChartReview
      chart={chart}
      session={session}
      blocked={false}
      close={close}
    />,
  );
  await user.click(compareButton());
  await screen.findByText("リソースに差分がありません。");
});

it("画面を閉じたときに進行中の比較だけを取り消す", async () => {
  const pending = deferred<HelmReviewResult>();
  const { user, handler, view } = open(async (method) => {
    if (method === "compareHelmChart") return pending.promise;
  });
  await user.click(compareButton());
  view.unmount();
  expect(handler.mock.calls[1]).toEqual([
    "cancelHelmChartComparison",
    session,
    handler.mock.calls[0][2],
  ]);
  await act(async () => pending.resolve({ kind: "compared", resources: [] }));
  expect(screen.queryByText("リソースに差分がありません。")).toBeNull();
});

it("比較要求が拒否された場合に生のエラーメッセージを表示しない", async () => {
  const { user } = open(async () => {
    throw Error("private-fixture-message");
  });
  await user.click(compareButton());
  expect((await screen.findByRole("alert")).textContent).toBe(
    "リリース名、名前空間、値ファイルの相対パスを確認してください。",
  );
  expect(screen.queryByText("private-fixture-message")).toBeNull();
});

it("未保存の状態が変わった後に古い中止応答で新しい比較結果を上書きしない", async () => {
  const initial = deferred<HelmReviewResult>();
  const stopping = deferred<void>();
  let started = 0;
  const { user, close, view } = open(async (method) => {
    if (method === "compareHelmChart") {
      return ++started === 1
        ? initial.promise
        : { kind: "compared", resources: [] };
    }
    if (method === "cancelHelmChartComparison") return stopping.promise;
  });
  await user.click(compareButton());
  await user.click(screen.getByRole("button", { name: /^中止$/ }));
  view.rerender(
    <HelmChartReview chart={chart} session={session} blocked close={close} />,
  );
  view.rerender(
    <HelmChartReview
      chart={chart}
      session={session}
      blocked={false}
      close={close}
    />,
  );
  await user.click(compareButton());
  await screen.findByText("リソースに差分がありません。");
  await act(async () => stopping.resolve());
  expect(screen.queryByText("比較を中止しました。")).toBeNull();
  expect(screen.getByText("リソースに差分がありません。")).toBeDefined();
  await act(async () => initial.resolve({ kind: "cancelled" }));
});

it("中止要求が失敗した場合は診断本文を表示せず再試行できる", async () => {
  const pending = deferred<HelmReviewResult>();
  const { user } = open(async (method) => {
    if (method === "compareHelmChart") return pending.promise;
    throw Error("private-fixture-cancellation");
  });
  await user.click(compareButton());
  await user.click(screen.getByRole("button", { name: /^中止$/ }));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "隔離環境を起動できませんでした",
  );
  expect(screen.queryByText("private-fixture-cancellation")).toBeNull();
  expect((compareButton() as HTMLButtonElement).disabled).toBe(false);
  await act(async () => pending.resolve({ kind: "cancelled" }));
});
