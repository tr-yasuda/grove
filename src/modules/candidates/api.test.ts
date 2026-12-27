import { errorWithMessage } from "../../../test/errorWithMessage.ts";
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { Store } from "../../store.ts";
import { candidateApi } from "./api.ts";

it("開始版や作業先を確認できない候補作成は、まとめと実行を作らない", async ({
  onTestFinished,
}) => {
  const store = new Store(":memory:");
  onTestFinished(() => store.db.close());
  const source = randomUUID();
  const tree = "a".repeat(40);
  store.add({
    id: source,
    cwd: "worktree",
    repo: "repo",
    name: "調査",
    base: "b".repeat(40),
    state: "ready",
    archived: 0,
  });
  const fork = vi.fn();
  const run = vi.fn();
  const api = candidateApi(store, {
    fork,
    run,
    blocked: () => false,
    notify: vi.fn(),
  });
  await expect(
    api.createCandidates(source, tree, "案を作る", 2),
  ).rejects.toThrow(errorWithMessage("開始版"));
  store.point(source, tree, "Snapshot");
  store.archive(source, true);
  await expect(
    api.createCandidates(source, tree, "案を作る", 2),
  ).rejects.toThrow(errorWithMessage("アーカイブ"));
  expect(api.candidateIndex(source).groups).toEqual([]);
  expect(fork).not.toHaveBeenCalled();
  expect(run).not.toHaveBeenCalled();
});

it("独立レビューの作業先を準備中に候補の版が進むと、古い版を送信も記録もしない", async ({
  onTestFinished,
}) => {
  const store = new Store(":memory:");
  onTestFinished(() => store.db.close());
  const tree = "a".repeat(40);
  const updated = "b".repeat(40);
  function addSession(name: string) {
    const id = randomUUID();
    store.add({
      id,
      cwd: id,
      repo: "repo",
      name,
      base: "c".repeat(40),
      state: "ready",
      archived: 0,
    });
    store.point(id, tree, "Snapshot");
    return store.get(id);
  }
  const source = addSession("調査");
  const first = addSession("先の候補");
  const second = addSession("別の候補");
  const entered = deferred<void>();
  const finishFork = deferred<void>();
  const fork = vi
    .fn()
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce(second)
    .mockImplementationOnce(async () => {
      entered.resolve();
      await finishFork.promise;
      return addSession("レビュー");
    });
  const run = vi.fn();
  const api = candidateApi(store, {
    fork,
    run,
    blocked: () => false,
    notify: vi.fn(),
  });
  const batch = await api.createCandidates(source.id, tree, "案を作る", 2);
  const pending = api.reviewCandidate(batch, first.id, tree);
  const outcome = pending.catch((error: unknown) => error);
  try {
    await entered.promise;
    expect(
      (await api.candidateBoard(batch)).candidates.map(
        ({ current, canReview }) => [current, canReview],
      ),
    ).toEqual([
      [tree, false],
      [tree, true],
    ]);
    store.point(first.id, updated, "Snapshot");
  } finally {
    finishFork.resolve();
  }
  expect(await outcome).toMatchObject({
    message: expect.stringContaining("再取得"),
  });
  expect(run.mock.calls).toEqual([
    [first.id, "案を作る", tree],
    [second.id, "案を作る", tree],
  ]);
  const board = await api.candidateBoard(batch);
  expect(board.candidates[0]).toMatchObject({
    current: updated,
    reviewer: undefined,
    reviewed: null,
    canReview: true,
  });
});

it("候補の作業先を準備する途中で失敗しても、その前に開始した候補を確認できる", async ({
  onTestFinished,
}) => {
  const store = new Store(":memory:");
  onTestFinished(() => store.db.close());
  const source = randomUUID();
  const candidate = randomUUID();
  const tree = "a".repeat(40);
  store.add({
    id: source,
    cwd: "source",
    repo: "repo",
    name: "調査",
    base: "b".repeat(40),
    state: "ready",
    archived: 0,
  });
  store.point(source, tree, "Snapshot");
  const run = vi.fn();
  const fork = vi
    .fn()
    .mockImplementationOnce(async () => {
      store.add({
        id: candidate,
        cwd: "candidate",
        repo: "repo",
        name: "候補一件目",
        base: "b".repeat(40),
        state: "ready",
        archived: 0,
      });
      return store.get(candidate);
    })
    .mockRejectedValueOnce(new Error("候補の作業先を作成できません。"));
  const api = candidateApi(store, {
    fork,
    run,
    blocked: () => false,
    notify: vi.fn(),
  });
  await expect(
    api.createCandidates(source, tree, "別案を調べる", 3),
  ).rejects.toThrow(errorWithMessage("作業先を作成"));
  expect(run).toHaveBeenCalledExactlyOnceWith(candidate, "別案を調べる", tree);
  expect(fork).toHaveBeenCalledTimes(2);
  const { groups } = api.candidateIndex(source);
  expect(groups).toEqual([
    { id: expect.any(String), label: "別案を調べる", tree },
  ]);
  const board = await api.candidateBoard(groups[0].id);
  expect(board.candidates).toEqual([
    {
      session: store.get(candidate),
      current: undefined,
      reviewer: undefined,
      reviewed: null,
      job: undefined,
      canReview: false,
      changedFiles: undefined,
    },
  ]);
  await expect(
    api.reviewCandidate(groups[0].id, candidate, tree),
  ).rejects.toThrow(errorWithMessage("再取得"));
  expect(fork).toHaveBeenCalledTimes(2);
});
