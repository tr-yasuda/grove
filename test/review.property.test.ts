import assert from "node:assert/strict";
import { propertySettings } from "./properties/settings.ts";
import { fc, test } from "@fast-check/vitest";
import { migrateAndRecover } from "../src/persistence/migrations.ts";
import { Store, type Note } from "../src/store.ts";

// Cover single-note claims and batches in arbitrary order without turning
// each shrink step into a stress test of the database.
const MAX_DRAFTS = 8;
const MAX_UNCONFIRMED_ATTEMPTS = 5;
const REVIEW_SCENARIOS = 100;
const sessionId = "review";
const revision = "code";
function databaseWithDrafts(count: number) {
  const store = new Store(":memory:");
  for (const id of [sessionId, "other"]) {
    store.add({
      id,
      name: id,
      repo: "repo",
      cwd: id,
      base: "base",
      state: "ready",
      archived: 0,
    });
    for (let line = 1; line <= count; line++)
      store.note(id, {
        path: "code.ts",
        oldPath: "code.ts",
        base: "base",
        target: revision,
        side: "new",
        start: line,
        end: line,
        code: "let x",
        text: "Use const",
      });
  }
  return store;
}
const batch = fc.integer({ min: 1, max: MAX_DRAFTS }).chain((count) =>
  fc
    .shuffledSubarray(
      Array.from({ length: count }, (_, index) => index),
      { minLength: 1 },
    )
    .map((selected) => ({ count, selected })),
);

test.prop(
  [batch, fc.constantFrom("completed", "failed", "interrupted")],
  propertySettings(REVIEW_SCENARIOS),
)(
  "ターン終了時に一括送信の対象の一部だけを確定できない",
  ({ count, selected }, outcome) => {
    const store = databaseWithDrafts(count);
    try {
      const drafts = store.notes(sessionId);
      const claimed = selected.map((index) => drafts[index]);
      store.transition(sessionId, "start");
      store.beginReview(sessionId, claimed, [], revision, "apply");
      const before = store.notes(sessionId);
      const noteIds = claimed.map((note) => note.id);
      assert.throws(() => store.finish(sessionId, outcome, noteIds.slice(1)));
      const foreignId = store.notes("other")[0].id;
      assert.throws(() =>
        store.finish(sessionId, outcome, [foreignId, ...noteIds.slice(1)]),
      );
      assert.equal(store.get(sessionId).state, "running");
      assert.deepEqual(store.notes(sessionId), before);
      store.finish(sessionId, outcome, noteIds);
    } finally {
      store.db.close();
    }
  },
);

test.prop(
  [
    batch,
    fc.array(fc.constantFrom("failed", "interrupted", "restart"), {
      minLength: 1,
      maxLength: MAX_UNCONFIRMED_ATTEMPTS,
    }),
  ],
  propertySettings(REVIEW_SCENARIOS),
)(
  "送信結果が不明なときは再試行のたびに同意を求め、未選択のコメントを変更しない",
  ({ count, selected }, failures) => {
    const store = databaseWithDrafts(count);
    try {
      const untouched = store.notes("other");
      const drafts = store.notes(sessionId);
      const attempts = new Set<string>();
      let previousConsent: string[] = [];
      for (const [step, outcome] of [
        ...failures,
        "completed" as const,
      ].entries()) {
        store.transition(sessionId, "start");
        const before = store.notes(sessionId);
        const requested = selected.map((index) => before[index]);
        const confirm = (notes: Note[], consent: string[]) =>
          store.beginReview(sessionId, notes, consent, revision, "apply");
        const consent = requested
          .map((note) => note.retryToken)
          .filter(Boolean)
          .reverse();
        if (step > 0) {
          assert.throws(() => confirm(requested, previousConsent));
          assert.throws(() =>
            confirm(
              selected.map((index) => drafts[index]),
              [],
            ),
          );
          // Stale or inconsistent metadata must not allow reuse of
          // an attempt token without the separate confirmation list.
          assert.throws(() =>
            confirm(
              requested.map((note) => ({ ...note, delivery: "draft" })),
              [],
            ),
          );
          assert.deepEqual(store.notes(sessionId), before);
          assert.equal(store.points(sessionId).length, step);
          assert.equal(store.events(sessionId).length, step);
        }
        confirm(requested, consent);
        previousConsent = consent;
        const noteIds = requested.map((note) => note.id);
        if (outcome === "restart") migrateAndRecover(store.db);
        else store.finish(sessionId, outcome, noteIds);
        assert.deepEqual(store.notes("other"), untouched);
        assert.equal(store.points(sessionId).length, step + 1);
        assert.equal(store.events(sessionId).length, step + 1);
        for (const [index, note] of store.notes(sessionId).entries()) {
          if (!selected.includes(index)) assert.deepEqual(note, drafts[index]);
          else if (outcome === "completed") {
            assert.equal(note.delivery, "sent");
            assert.ok(note.sent > 0);
            assert.equal(note.retryToken, "");
          } else {
            assert.equal(note.delivery, "uncertain");
            assert.equal(note.sent, 0);
            assert.ok(note.retryToken && !attempts.has(note.retryToken));
            attempts.add(note.retryToken);
          }
        }
      }
    } finally {
      store.db.close();
    }
  },
);
