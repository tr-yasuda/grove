import { errorWithMessage } from "../test/errorWithMessage.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { Store } from "./store.ts";

test("既存プロファイルのセッションを保持してコミット復旧記録のテーブルを追加する", ({
  onTestFinished,
}) => {
  const directory = mkdtempSync(
    join(tmpdir(), "grove-commit-recovery-profile-"),
  );
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "grove.sqlite");
  const previous = new Store(path);
  const session = {
    id: "existing",
    repo: "/repo",
    cwd: "/worktree",
    name: "注文",
    state: "ready",
    base: "base",
    provider: "codex",
    archived: 0,
  } as const;
  try {
    previous.add(session);
    previous.db.exec("DROP TABLE staged_commit_recovery");
  } finally {
    previous.db.close();
  }

  const reopened = new Store(path);
  try {
    expect(reopened.get(session.id)).toMatchObject(session);
    expect(
      reopened.db.prepare("SELECT sid FROM staged_commit_recovery").all(),
    ).toEqual([]);
  } finally {
    reopened.db.close();
  }
});

test("未対応の新しいプロファイルを移行せず、会話データとスキーマ版を保持する", ({
  onTestFinished,
}) => {
  const directory = mkdtempSync(join(tmpdir(), "grove-newer-profile-"));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "grove.sqlite");
  const previous = new Store(path);
  try {
    previous.add({
      id: "conversation",
      repo: "/repo",
      cwd: "/worktree",
      name: "請求書",
      state: "waiting",
      base: "base",
      provider: "claude",
      thread: "thread-to-resume",
      archived: 0,
    });
    previous.db.exec("PRAGMA user_version=5");
  } finally {
    previous.db.close();
  }

  expect(() => new Store(path)).toThrow(
    errorWithMessage("このデータベースのバージョンには対応していません。"),
  );
  using newer = new DatabaseSync(path);
  expect(newer.prepare("PRAGMA user_version").get()).toEqual({
    user_version: 5,
  });
  expect(
    newer.prepare("SELECT id, state, provider, thread FROM sessions").all(),
  ).toEqual([
    {
      id: "conversation",
      state: "waiting",
      provider: "claude",
      thread: "thread-to-resume",
    },
  ]);
});

test("存在しないセッションへの遷移では別の会話の状態や履歴を変えない", () => {
  const store = new Store(":memory:");
  try {
    store.add({
      id: "existing",
      repo: "/repo",
      cwd: "/worktree",
      name: "注文",
      state: "ready",
      base: "base",
      provider: "codex",
      archived: 0,
    });
    expect(() => store.transition("missing", "start")).toThrow(
      errorWithMessage("セッションが見つかりません。"),
    );
    expect(store.get("existing").state).toBe("ready");
    expect(store.events("existing")).toEqual([]);
  } finally {
    store.db.close();
  }
});
