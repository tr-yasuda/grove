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

it("takes delivery state and identity exclusively from SQLite columns", () => {
	const original = store.notes(reviewSession);
	store.db
		.prepare("UPDATE notes SET body=?")
		.run(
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

it("rejects an invalid stored anchor instead of forwarding it to the agent", () => {
	store.db
		.prepare("UPDATE notes SET body=?")
		.run(JSON.stringify({ ...comment, side: "unknown" }));
	expect(() => store.notes(reviewSession)).toThrow(ZodError);
	expect(store.events(reviewSession)).toEqual([]);
});

it("rolls back notes and the checkpoint together if the prompt cannot be persisted", () => {
	store.db.exec(
		"CREATE TRIGGER reject_prompt BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT,'disk full'); END",
	);
	const original = store.notes(reviewSession);
	expect(() =>
		store.beginReview(reviewSession, original, [], comment.target, "apply"),
	).toThrow("disk full");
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

it("rejects invalid event timestamps in both paging and search", () => {
	store.log(reviewSession, "user", "prompt");
	store.db.exec("UPDATE events SET time='not a timestamp'");
	expect(() => store.events(reviewSession)).toThrow(ZodError);
	expect(() => store.history()).toThrow(ZodError);
});
