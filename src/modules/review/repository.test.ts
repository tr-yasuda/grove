import { errorWithMessage } from "../../../test/errorWithMessage.ts";
import { afterEach, beforeEach, expect, it } from "vitest";
import { ZodError } from "zod";
import { Store, type Comment } from "../../store.ts";

const reviewSession = "review";
const comment: Comment = {
  path: "main.ts",
  oldPath: "main.ts",
  base: "initial",
  target: "snapshot",
  side: "new",
  start: 1,
  end: 1,
  code: "let count = 0",
  text: "Use const",
};
let store: Store;
beforeEach(() => {
  store = new Store(":memory:");
  store.add({
    id: reviewSession,
    name: "Review",
    cwd: "tree",
    repo: "repo",
    base: "initial",
    state: "running",
    archived: 0,
  });
  store.note(reviewSession, comment);
});
afterEach(() => store.db.close());

it("レビューの送信状態と識別情報にはSQLiteの専用列だけを使う", () => {
  const original = store.notes(reviewSession);
  store.db.prepare("UPDATE notes SET body=?").run(
    JSON.stringify({
      ...comment,
      id: "forged",
      sid: "other",
      delivery: "sent",
      sent: 100,
      retryToken: "forged",
    }),
  );
  expect(store.notes(reviewSession)).toEqual(original);
});

it("保存されたコメントの対象位置が不正ならエージェントへの転送を拒否する", () => {
  store.db
    .prepare("UPDATE notes SET body=?")
    .run(JSON.stringify({ ...comment, side: "unknown" }));
  expect(() => store.notes(reviewSession)).toThrow(ZodError);
  expect(store.events(reviewSession)).toEqual([]);
});

it("依頼文の保存に失敗したらコメントとチェックポイントをまとめて元に戻す", () => {
  store.db.exec(
    "CREATE TRIGGER reject_prompt BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT,'disk full'); END",
  );
  const original = store.notes(reviewSession);
  expect(() =>
    store.beginReview(reviewSession, original, [], comment.target, "apply"),
  ).toThrow(errorWithMessage("disk full"));
  expect(store.notes(reviewSession)).toEqual(original);
  expect(store.points(reviewSession)).toEqual([]);
  expect(store.events(reviewSession)).toEqual([]);
  store.db.exec("DROP TRIGGER reject_prompt");
  store.beginReview(reviewSession, original, [], comment.target, "retry");
  expect(store.notes(reviewSession)[0].delivery).toBe("sending");
  expect(store.points(reviewSession)).toHaveLength(1);
  expect(store.events(reviewSession).map((event) => event.text)).toEqual([
    "retry",
  ]);
});

it("履歴のページ取得と検索の両方で不正なイベント時刻を拒否する", () => {
  store.log(reviewSession, "user", "prompt");
  store.db.exec("UPDATE events SET time='not a timestamp'");
  expect(() => store.events(reviewSession)).toThrow(ZodError);
  expect(() => store.history()).toThrow(ZodError);
});

it("別の送信が先に下書きを確保したら古い選択から重複送信しない", () => {
  const [selected] = store.notes(reviewSession);
  store.beginReview(reviewSession, [selected], [], comment.target, "first");
  expect(() =>
    store.beginReview(
      reviewSession,
      [selected],
      [],
      comment.target,
      "duplicate",
    ),
  ).toThrow(
    errorWithMessage("レビューは更新済みです。もう一度確認してください。"),
  );
  expect(store.notes(reviewSession)).toMatchObject([
    { id: selected.id, delivery: "sending" },
  ]);
  expect(store.points(reviewSession)).toHaveLength(1);
  expect(store.events(reviewSession).map((event) => event.text)).toEqual([
    "first",
  ]);
});

it("送信結果が分からない2件の指摘は、両方の再送確認が揃うまで履歴や送信状態を変えない", () => {
  store.note(reviewSession, { ...comment, text: "Keep the original rule" });
  const initial = store.notes(reviewSession);
  store.beginReview(
    reviewSession,
    initial,
    [],
    comment.target,
    "first attempt",
  );
  store.finish(
    reviewSession,
    "failed",
    initial.map(({ id }) => id),
  );

  const uncertain = store.notes(reviewSession);
  const tokens = uncertain.map(({ retryToken }) => retryToken);
  expect(uncertain.map(({ delivery }) => delivery)).toEqual([
    "uncertain",
    "uncertain",
  ]);
  expect(new Set(tokens).size).toBe(2);
  expect(tokens.every(Boolean)).toBe(true);
  const history = store.events(reviewSession);
  const points = store.points(reviewSession);
  for (const incomplete of [[], [tokens[0], tokens[0]]]) {
    expect(() =>
      store.beginReview(
        reviewSession,
        uncertain,
        incomplete,
        comment.target,
        "unsafe retry",
      ),
    ).toThrow(
      errorWithMessage(
        "前回の送信結果が不明です。履歴を確認し、再送を明示してください。",
      ),
    );
    expect(store.notes(reviewSession)).toEqual(uncertain);
    expect(store.events(reviewSession)).toEqual(history);
    expect(store.points(reviewSession)).toEqual(points);
  }
  store.state(reviewSession, "running");
  store.beginReview(
    reviewSession,
    uncertain,
    [tokens[1], tokens[0]],
    comment.target,
    "confirmed retry",
  );
  store.finish(
    reviewSession,
    "completed",
    uncertain.map(({ id }) => id),
  );
  expect(
    store
      .notes(reviewSession)
      .map(({ id, delivery, retryToken }) => ({ id, delivery, retryToken })),
  ).toEqual(
    initial.map(({ id }) => ({ id, delivery: "sent", retryToken: "" })),
  );
  expect(
    store
      .events(reviewSession)
      .filter(({ kind }) => kind === "user")
      .map(({ text }) => text),
  ).toEqual(["first attempt", "confirmed retry"]);
});
