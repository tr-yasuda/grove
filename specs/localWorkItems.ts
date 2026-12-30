import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { z } from "zod/v4";
import type { LocalWorkItemOperation } from "../src/modules/localWorkItems/contracts.ts";
import { LocalWorkItemsRepository } from "../src/modules/localWorkItems/repository.ts";
import { Store } from "../src/store.ts";
import { quintLines, typecheckQuint } from "./quintCli.ts";

const spec = "specs/LocalWorkItems.qnt";
const model = spec + "::LocalWorkItems";
typecheckQuint(spec);
const [count, open, normal, split, replay, ...rows] = quintLines(
  model,
  'check("none").seen.size()',
  'check("none").frontier.size()',
  'check("none").failures',
  'check("split").failures',
  'check("replay").failures',
  "replayCases",
);
assert(Number(count) > 1);
assert.deepEqual(
  [open, normal, split, replay],
  ["0", "Set()", 'Set("AtomicSave")', 'Set("RetryKeepsLatestStatus")'],
);
const state = z.tuple([
  z.int().min(1).max(8),
  z.int().min(0).max(3),
  z.int().min(0).max(1),
  z.int().min(0).max(2),
  z.int().min(0).max(1),
  z.int().min(0).max(2),
]);
const traces = z
  .array(z.array(state).min(1))
  .length(3)
  .parse(JSON.parse(rows.join("\n")));
const base = "a".repeat(40);
const target = "b".repeat(40);
const sessionId = randomUUID();
const itemId = randomUUID();
const firstLink = {
  id: randomUUID(),
  base,
  sourceBase: base,
  target,
  path: "rates.txt",
  oldPath: "rates.txt",
  status: "M",
};
const secondLink = {
  ...firstLink,
  id: randomUUID(),
  path: "catalog.txt",
  oldPath: "catalog.txt",
};
const selection = {
  base,
  target,
  path: firstLink.path,
  oldPath: firstLink.oldPath,
  status: "M",
  version: "表示した本文",
  beforeVersion: "c".repeat(64),
  afterVersion: "d".repeat(64),
};
const create: LocalWorkItemOperation = {
  kind: "create",
  itemId,
  operationId: randomUUID(),
  title: "料金の移行",
  link: { id: firstLink.id, selection },
};
const add: LocalWorkItemOperation = {
  kind: "link",
  itemId,
  operationId: randomUUID(),
  link: {
    id: secondLink.id,
    selection: {
      ...selection,
      path: secondLink.path,
      oldPath: secondLink.oldPath,
    },
  },
};
const done: LocalWorkItemOperation = {
  kind: "status",
  itemId,
  operationId: randomUUID(),
  statusVersion: 0,
  done: true,
};
const reopen = {
  ...done,
  operationId: randomUUID(),
  statusVersion: 1,
  done: false,
};
const stale = { ...done, operationId: randomUUID() };

for (const trace of traces) {
  const store = new Store(":memory:");
  try {
    store.add({
      id: sessionId,
      name: "料金",
      repo: "/repository",
      cwd: "/worktree",
      provider: "codex",
      base,
      state: "ready",
      archived: 0,
    });
    const workItems = new LocalWorkItemsRepository(store.db);
    for (const row of trace) {
      const [step] = row;
      let outcome = 0;
      if (step === 6 || step === 7) {
        store.db
          .exec(`CREATE TRIGGER fail_receipt BEFORE INSERT ON local_work_item_operations
          BEGIN SELECT RAISE(ABORT, '書き込み失敗'); END`);
        const operation = step === 6 ? create : add;
        assert.throws(
          () =>
            workItems.save(
              sessionId,
              operation,
              step === 6 ? firstLink : secondLink,
            ),
          /書き込み失敗/,
        );
        store.db.exec("DROP TRIGGER fail_receipt");
      } else if (step !== 8) {
        const operation = [create, add, done, reopen, stale][step - 1];
        const link =
          step === 1 ? firstLink : step === 2 ? secondLink : undefined;
        const result = workItems.save(sessionId, operation, link);
        outcome =
          result.kind === "saved" ? 1 : result.kind === "stale-state" ? 2 : 3;
      }
      const [item] = workItems.list(sessionId);
      assert.deepEqual(
        [
          step,
          outcome,
          item ? 1 : 0,
          item?.links.length ?? 0,
          item?.done ? 1 : 0,
          item?.statusVersion ?? 0,
        ],
        row,
      );
      assert.deepEqual(
        item?.links.map(({ path }) => path) ?? [],
        [firstLink.path, secondLink.path].slice(0, row[3]),
      );
    }
  } finally {
    store.db.close();
  }
}

process.stdout.write(
  `作業項目: ${count} 状態、${traces.length} 履歴を SQLite で照合\n`,
);
