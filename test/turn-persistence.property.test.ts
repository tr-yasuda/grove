import assert from "node:assert/strict";
import { test } from "vitest";
import * as fc from "fast-check";
import { Store } from "../src/store.ts";
import { TurnPersistence } from "../src/modules/execution/TurnPersistence.ts";
import { propertySettings } from "./properties/settings.ts";

// A failed delivery and a failed post-turn checkpoint have separate lifetimes.
// The oracle only remembers whether a write ever had a chance to commit.
const sessions = ["alpha", "bravo"] as const;
const block = fc.record({ result: fc.boolean(), checkpoint: fc.boolean() });
const outage = fc.record({ alpha: block, bravo: block });
const retry = fc.record({
	target: fc.constantFrom(...sessions, "all" as const),
	outage,
});
const outcome = fc.constantFrom(
	"completed" as const,
	"interrupted" as const,
	"failed" as const,
);
const healthy = { result: false, checkpoint: false };
const recovery = { alpha: healthy, bravo: healthy };
const capturedAt = 12345;

test(
	"each session saves exactly once at the first successful attempt, including partial failures and shutdown",
	{ timeout: 30_000 },
	async () => {
		await fc.assert(
			fc.property(
				outage,
				fc.record({ alpha: outcome, bravo: outcome }),
				fc.array(retry, { maxLength: 12 }),
				(initial, results, attempts) => {
					const store = new Store(":memory:");
					let blocked = initial;
					try {
						store.db.function("blocked", (session, kind) =>
							Number(
								blocked[session as keyof typeof initial][
									kind as keyof typeof healthy
								],
							),
						);
						store.db
							.exec(`CREATE TEMP TRIGGER block_result BEFORE UPDATE OF state ON sessions WHEN blocked(NEW.id,'result') BEGIN SELECT RAISE(ABORT,'blocked result'); END;
 CREATE TEMP TRIGGER block_checkpoint BEFORE INSERT ON points WHEN blocked(NEW.sid,'checkpoint') BEGIN SELECT RAISE(ABORT,'blocked checkpoint'); END;`);
						const writes = new TurnPersistence(store, () => {});
						const expected = structuredClone(initial);
						for (const id of sessions) {
							store.add({
								id,
								name: id,
								cwd: id,
								repo: "repo",
								base: "base",
								state: "running",
								archived: 0,
							});
							writes.settle(id, {
								state: results[id],
								reviewIds: [],
								bufferedOutput: {
									kind: id === "alpha" ? "delta" : "output",
									text: id,
								},
							});
							writes.checkpoint(id, id, capturedAt);
						}
						function verify() {
							for (const id of sessions) {
								const pending = expected[id];
								assert.equal(
									writes.hasPendingFor(id),
									pending.result || pending.checkpoint,
								);
								assert.equal(writes.hasUncommittedResult(id), pending.result);
								assert.equal(
									store.get(id).state,
									pending.result ? "running" : results[id],
								);
								assert.deepEqual(
									store.events(id).map(({ kind, text }) => ({ kind, text })),
									pending.result
										? []
										: [{ kind: id === "alpha" ? "delta" : "output", text: id }],
								);
								assert.deepEqual(
									store.points(id),
									pending.checkpoint
										? []
										: [{ label: "After", rev: id, time: capturedAt }],
								);
							}
						}
						verify();
						for (const attempt of [
							...attempts,
							{ target: "all" as const, outage: recovery },
						]) {
							blocked = attempt.outage;
							const target = attempt.target;
							const active = target === "all" ? sessions : [target];
							const missing =
								target !== "all" &&
								!expected[target].result &&
								!expected[target].checkpoint;
							for (const id of active) {
								expected[id].result &&= blocked[id].result;
								expected[id].checkpoint &&= blocked[id].checkpoint;
							}
							const commit = () =>
								target === "all" ? writes.retryAll() : writes.retry(target);
							if (missing) assert.throws(commit, /保存を再試行/);
							else if (
								active.some(
									(id) => expected[id].result || expected[id].checkpoint,
								)
							)
								assert.throws(commit, /blocked/);
							else commit();
							verify();
						}
						assert.equal(writes.hasPending, false);
					} finally {
						store.db.close();
					}
				},
			),
			propertySettings(100),
		);
	},
);
