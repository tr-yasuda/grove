import { expect, it } from "vitest";
import { Views } from "./switching.ts";

function review(files: string[]) {
	return {
		meta: {
			rev: "target",
			head: "head",
			branch: "main",
			branches: [],
			trees: [],
			files,
		},
		editing: false,
		file: "active.ts",
		dir: "",
		preview: { key: "review", before: "before", after: "after" },
	};
}

it("keeps a compact 100k checkout when the agent adds files beyond the old count cutoff", () => {
	const views = new Views();
	const paths = Array.from(
		{ length: 100_000 },
		(_, index) => `packages/lib/entry${index}.ts`,
	);
	const snapshot = review([...paths, "active.ts", "extra.ts"]);
	views.remember("alpha", snapshot);
	expect(views.take("alpha")?.meta).toBe(snapshot.meta);
	expect(views.take("alpha")).toBeUndefined();
});

it("bounds path storage even for fewer files with unusually long names", () => {
	const views = new Views();
	const longPaths = Array<string>(20_000).fill("a".repeat(512));
	views.remember("alpha", review(longPaths));
	expect(views.take("alpha")).toBeUndefined();
});

it("evicts the oldest inactive views first and releases their budget on activation", () => {
	const views = new Views();
	for (const name of ["first", "second", "third", "last"]) {
		views.remember(name, review(Array<string>(50_000).fill("x".repeat(100))));
	}
	expect(views.take("first")).toBeUndefined();
	expect(views.take("last")).toBeDefined();
	views.remember("new", review(Array<string>(50_000).fill("y".repeat(100))));
	expect(views.take("third")).toBeDefined();
});

function deleted(count: number, length: number) {
	const prefix = "d".repeat(length);
	return Array.from({ length: count }, (_, i) => {
		const path = prefix + i;
		return { status: "D", path, oldPath: path };
	});
}

it("rejects 10k long deleted paths even when the target checkout is empty", () => {
	const views = new Views();
	const empty = review([]);
	views.remember("alpha", empty);
	views.remember("alpha", {
		...empty,
		comparison: { key: "deletions", changes: deleted(10_000, 2_000) },
	});
	expect(views.take("alpha")).toBeUndefined();
	views.remember("alpha", empty);
	expect(views.take("alpha")).toBeDefined();
});

it("combines listing and both rename paths in the per-view budget", () => {
	const views = new Views();
	const changes = Array.from({ length: 5_000 }, (_, i) => ({
		status: "R",
		path: "a".repeat(600) + i,
		oldPath: "b".repeat(600) + i,
	}));
	views.remember("alpha", {
		...review(changes.map((change) => change.path)),
		comparison: { key: "renames", changes },
	});
	expect(views.take("alpha")).toBeUndefined();
});

it("evicts older listings when comparison paths fill the shared budget", () => {
	const views = new Views();
	for (const name of ["first", "second"]) {
		views.remember(name, review(Array<string>(50_000).fill("x".repeat(130))));
	}
	views.remember("third", {
		...review([]),
		comparison: { key: "deletions", changes: deleted(5_000, 600) },
	});
	expect(views.take("first")).toBeUndefined();
	expect(views.take("second")).toBeDefined();
	expect(views.take("third")).toBeDefined();
});
