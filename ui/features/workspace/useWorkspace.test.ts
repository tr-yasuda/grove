// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { useWorkspace } from "./useWorkspace.ts";

afterEach(() => {
	cleanup();
	localStorage.clear();
	vi.useRealTimers();
	vi.restoreAllMocks();
});
it("inspects a session once even when detail loads a previous completed turn, and refreshes on demand", async () => {
	localStorage.setItem("current", JSON.stringify("alpha"));
	const inspect = vi.fn((id: string) => ({
		rev: id,
		files: ["file"],
		branches: ["main"],
		trees: ["tree"],
	}));
	window.grove = {
		on: () => () => {},
		invoke: async (method, ...args) => {
			switch (method) {
				case "list":
					return ["alpha", "bravo"].map((id) => ({
						id,
						state: "completed",
						base: "head",
					}));
				case "detail":
					return {
						points: [{ label: "After", time: 123 }],
						events: [],
						notes: [],
						asks: [],
					};
				case "inspect":
					return inspect(String(args[0]));
				case "changes":
					return [];
				default:
					throw Error(method);
			}
		},
	};
	const { result } = renderHook(useWorkspace);
	await waitFor(() => expect(result.current.meta?.rev).toBe("alpha"));
	act(() => result.current.navigate("bravo"));
	await waitFor(() => expect(result.current.meta?.rev).toBe("bravo"));
	expect(inspect.mock.calls).toEqual([["alpha"], ["bravo"]]);
	const first = result.current.meta;
	act(() => result.current.refreshChanges());
	await waitFor(() => expect(inspect).toHaveBeenCalledTimes(3));
	await waitFor(() => expect(result.current.updating).toBe(false));
	expect(result.current.meta?.branches).toBe(first?.branches);
	expect(result.current.meta?.trees).toBe(first?.trees);
	act(() => result.current.navigate("alpha"));
	await waitFor(() => expect(inspect).toHaveBeenCalledTimes(4), {
		timeout: 2000,
	});
	expect(result.current.meta?.rev).toBe("alpha");
});

// Both sessions change the same path. A cache that matches only the path,
// or that never refreshes a restored comparison, must fail these scenarios.
async function openTwoReviews() {
	localStorage.setItem("current", JSON.stringify("alpha"));
	const revisions = new Map([
		["alpha", "alpha-1"],
		["bravo", "bravo-1"],
	]);
	const completedAt = new Map([
		["alpha", 123],
		["bravo", 456],
	]);
	const inspect = vi.fn((sessionId: string) => ({
		rev: revisions.get(sessionId),
		files: ["index.ts"],
		branches: ["main"],
		trees: ["tree"],
	}));
	const changes = vi.fn(() => [
		{ path: "index.ts", oldPath: "index.ts", status: "M" },
	]);
	window.grove = {
		on: () => () => {},
		invoke: async (method, sessionId, _base, revision) => {
			switch (method) {
				case "list":
					return Array.from(revisions.keys(), (id) => ({
						id,
						state: "completed",
						base: "head",
					}));
				case "detail":
					return {
						points: [
							{ label: "After", time: completedAt.get(String(sessionId)) },
						],
						events: [],
						notes: [],
						asks: [],
					};
				case "inspect":
					return inspect(String(sessionId));
				case "changes":
					return changes();
				case "diff":
					return { before: "original", after: revision };
				default:
					throw Error(method);
			}
		},
	};
	const { result } = renderHook(useWorkspace);
	const navigate = (id: string) => act(async () => result.current.navigate(id));
	const preview = () => result.current.canvas.preview?.after;
	await waitFor(() => expect(preview()).toBe("alpha-1"));
	await navigate("bravo");
	await waitFor(() => expect(preview()).toBe("bravo-1"));
	expect(inspect.mock.calls).toEqual([["alpha"], ["bravo"]]);
	expect(changes).toHaveBeenCalledTimes(2);
	inspect.mockClear();
	changes.mockClear();
	vi.useFakeTimers();
	return {
		result,
		navigate,
		preview,
		revisions,
		completedAt,
		inspect,
		changes,
	};
}

it("cancels the intermediate scan and revalidates the settled cached preview", async () => {
	const { result, navigate, preview, revisions, inspect, changes } =
		await openTwoReviews();
	revisions.set("bravo", "bravo-external-edit");
	await navigate("alpha");
	expect(preview()).toBe("alpha-1");
	expect(result.current.updating).toBe(true);
	await navigate("bravo");
	expect(preview()).toBe("bravo-1");
	expect(inspect).not.toHaveBeenCalled();
	expect(changes).not.toHaveBeenCalled();
	await act(async () => {
		await vi.runAllTimersAsync();
	});
	expect(inspect.mock.calls).toEqual([["bravo"]]);
	expect(changes).toHaveBeenCalledTimes(1);
	expect(preview()).toBe("bravo-external-edit");
	expect(result.current.updating).toBe(false);
});

it("refreshes immediately on explicit request and cancels the pending scan", async () => {
	const { result, navigate, preview, revisions, inspect } =
		await openTwoReviews();
	await navigate("alpha");
	revisions.set("alpha", "alpha-edited");
	expect(inspect).not.toHaveBeenCalled();
	await act(async () => result.current.refreshChanges());
	expect(preview()).toBe("alpha-edited");
	await act(async () => {
		await vi.runAllTimersAsync();
	});
	expect(inspect.mock.calls).toEqual([["alpha"]]);
});

it("bypasses the cached delay when another turn completed while away", async () => {
	const { navigate, preview, revisions, completedAt, inspect } =
		await openTwoReviews();
	revisions.set("alpha", "alpha-next-turn");
	completedAt.set("alpha", 789);
	await navigate("alpha");
	expect(inspect.mock.calls).toEqual([["alpha"]]);
	expect(preview()).toBe("alpha-next-turn");
});

it("waits for the new rename list before diffing against another base", async () => {
	const { result } = await openTwoReviews();
	const changedPaths = deferred<unknown>();
	const previousInvoke = window.grove.invoke;
	const invoke = vi
		.spyOn(window.grove, "invoke")
		.mockImplementation((method, ...args) =>
			method === "changes"
				? changedPaths.promise
				: previousInvoke(method, ...args),
		);
	await act(async () => result.current.setBaseRevision("another-base"));
	expect(result.current.changes).toEqual([]);
	expect(result.current.current).toBeUndefined();
	expect(result.current.updating).toBe(true);
	expect(
		invoke.mock.calls.filter(([method]) => method === "diff"),
	).toHaveLength(0);
	await act(async () =>
		changedPaths.resolve([
			{ path: "index.ts", oldPath: "original.ts", status: "R" },
		]),
	);
	expect(invoke.mock.calls.filter(([method]) => method === "diff")).toEqual([
		["diff", "bravo", "another-base", "bravo-1", "index.ts", "original.ts"],
	]);
	expect(result.current.updating).toBe(false);
});

it("pins a note to the reviewed revision through a cached workspace refresh", async () => {
	const { result, navigate, preview, revisions } = await openTwoReviews();
	await navigate("alpha");
	revisions.set("alpha", "alpha-updated");
	act(() => {
		result.current.openNote({
			id: "comment",
			sid: "alpha",
			side: "old",
			path: "index.ts",
			oldPath: "index.ts",
			base: "head",
			target: "alpha-1",
			start: 1,
			end: 1,
			code: "original",
			text: "replace",
			delivery: "sent",
			sent: 123,
			retryToken: "",
		});
	});
	await act(async () => {
		await vi.runAllTimersAsync();
	});
	expect(result.current.meta?.rev).toBe("alpha-updated");
	expect(result.current.canvas.rev).toBe("alpha-1");
	expect(result.current.canvas.anchor?.side).toBe("old");
	expect(preview()).toBe("alpha-1");
	await act(async () => result.current.setBaseRevision("other-tip"));
	expect(result.current.canvas.anchor).toBeUndefined();
});

it("blocks navigation and unload during a save, even if undo returned to the previous clean version", async () => {
	const { result, navigate } = await openTwoReviews();
	const writing = deferred<void>();
	const previousInvoke = window.grove.invoke;
	const invoke = vi
		.spyOn(window.grove, "invoke")
		.mockImplementation((method, ...args) => {
			if (method === "read") return Promise.resolve("original");
			if (method === "write") return writing.promise;
			return previousInvoke(method, ...args);
		});
	await act(async () => result.current.openView(true, "index.ts"));
	result.current.canvas.dirty.current = true;
	const pending = result.current.canvas.saveFile("edited");
	expect(invoke).toHaveBeenCalledWith(
		"write",
		"bravo",
		"index.ts",
		"original",
		"edited",
	);
	result.current.canvas.dirty.current = false;
	await navigate("alpha");
	act(() => result.current.openView(true, "another.ts"));
	expect(result.current.id).toBe("bravo");
	expect(result.current.current).toBe("index.ts");
	const canUnload = () =>
		window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
	expect(canUnload()).toBe(false);
	await act(async () => {
		writing.resolve();
		await pending;
	});
	expect(result.current.canvas.preview?.after).toBe("edited");
	expect(canUnload()).toBe(true);
	await navigate("alpha");
	expect(result.current.id).toBe("alpha");
});

it("reconciles a failed directory sync against disk before accepting an undo as the next save", async () => {
	const { result, navigate, preview } = await openTwoReviews();
	const previousInvoke = window.grove.invoke;
	const diskAfterRename = deferred<string>();
	const read = vi
		.fn()
		.mockResolvedValueOnce("original")
		.mockReturnValueOnce(diskAfterRename.promise);
	const write = vi
		.fn()
		.mockRejectedValueOnce(new Error("directory sync failed"))
		.mockResolvedValueOnce(undefined);
	vi.spyOn(window.grove, "invoke").mockImplementation(
		async (method, ...args) => {
			if (method === "read") return read(...args);
			if (method === "write") return write(...args);
			return previousInvoke(method, ...args);
		},
	);
	await act(async () => result.current.openView(true, "index.ts"));
	const editorKey = result.current.canvas.key;
	const saving = result.current.canvas.saveFile("edited");
	await navigate("alpha");
	expect(result.current.id).toBe("bravo");
	expect(read).toHaveBeenNthCalledWith(2, "bravo", "index.ts");
	expect(preview()).toBe("original");
	await act(async () => {
		diskAfterRename.resolve("edited");
		await saving;
	});
	expect(result.current.error).toContain("directory sync failed");
	expect(preview()).toBe("edited");
	expect(result.current.canvas.key).toBe(editorKey);
	await act(async () => result.current.canvas.saveFile("original"));
	expect(write).toHaveBeenNthCalledWith(
		2,
		"bravo",
		"index.ts",
		"edited",
		"original",
	);
	expect(preview()).toBe("original");
	await navigate("alpha");
	expect(result.current.id).toBe("alpha");
});

it.each(["original", "another edit", undefined])(
	"preserves the write error and baseline when disk readback yields %s",
	async (diskText) => {
		const { result, navigate } = await openTwoReviews();
		const previousInvoke = window.grove.invoke;
		const read = vi.fn().mockResolvedValueOnce("original");
		if (diskText === undefined)
			read.mockRejectedValueOnce(new Error("read failed"));
		else read.mockResolvedValueOnce(diskText);
		vi.spyOn(window.grove, "invoke").mockImplementation(
			async (method, ...args) => {
				if (method === "read") return read(...args);
				if (method === "write") throw new Error("conflict");
				return previousInvoke(method, ...args);
			},
		);
		await act(async () => result.current.openView(true, "index.ts"));
		await expect(result.current.canvas.saveFile("change")).rejects.toThrow(
			"conflict",
		);
		expect(read).toHaveBeenNthCalledWith(2, "bravo", "index.ts");
		expect(result.current.canvas.preview?.after).toBe("original");
		await navigate("alpha");
		expect(result.current.id).toBe("alpha");
	},
);

it("never remounts an obsolete editor when returning to a file during another read", async () => {
	const { result, preview } = await openTwoReviews();
	const intermediate = deferred<string>();
	const reopened = deferred<string>();
	const previousInvoke = window.grove.invoke;
	const reads = [
		Promise.resolve("original"),
		intermediate.promise,
		reopened.promise,
	];
	vi.spyOn(window.grove, "invoke").mockImplementation(async (method, ...args) =>
		method === "read" ? reads.shift() : previousInvoke(method, ...args),
	);
	await act(async () => result.current.openView(true, "index.ts"));
	expect(preview()).toBe("original");
	await act(async () => result.current.openView(true, "another.ts"));
	await act(async () => result.current.openView(true, "index.ts"));
	expect(preview()).toBeUndefined();
	await act(async () => intermediate.resolve("wrong file"));
	expect(preview()).toBeUndefined();
	await act(async () => reopened.resolve("changed on disk"));
	expect(preview()).toBe("changed on disk");
});

it("retries the same diff without changing its revisions or dropping a pinned comparison", async () => {
	const { result, preview } = await openTwoReviews();
	const previousInvoke = window.grove.invoke;
	let diffAttempts = 0;
	const invoke = vi
		.spyOn(window.grove, "invoke")
		.mockImplementation(async (method, ...args) => {
			if (method === "diff" && ++diffAttempts === 1)
				throw new Error("temporary failure");
			return previousInvoke(method, ...args);
		});
	await act(async () => result.current.setBaseRevision("branch-tip"));
	expect(result.current.canvas.warning).toContain("temporary failure");
	await act(async () => result.current.canvas.retryCanvas());
	expect(result.current.canvas.warning).toBe("");
	expect(preview()).toBe("bravo-1");
	const expectedRequest = [
		"diff",
		"bravo",
		"branch-tip",
		"bravo-1",
		"index.ts",
		"index.ts",
	];
	expect(invoke.mock.calls.filter(([method]) => method === "diff")).toEqual([
		expectedRequest,
		expectedRequest,
	]);
});

it("refresh retries a failed diff with the same tree and the same path", async () => {
	const { result, revisions, preview } = await openTwoReviews();
	const previousInvoke = window.grove.invoke;
	let failNext = true;
	vi.spyOn(window.grove, "invoke").mockImplementation(
		async (method, ...args) => {
			if (method === "diff" && failNext) {
				failNext = false;
				throw new Error("busy");
			}
			return previousInvoke(method, ...args);
		},
	);
	revisions.set("bravo", "bravo-next");
	await act(async () => result.current.refreshChanges());
	expect(result.current.canvas.warning).toContain("busy");
	await act(async () => result.current.refreshChanges());
	expect(result.current.canvas.warning).toBe("");
	expect(preview()).toBe("bravo-next");
});

it("shows checkout errors until retried without reporting an empty comparison", async () => {
	const { result, preview } = await openTwoReviews();
	const previousInvoke = window.grove.invoke;
	let failNext = true;
	vi.spyOn(window.grove, "invoke").mockImplementation(
		async (method, ...args) => {
			if (method === "inspect" && failNext) {
				failNext = false;
				throw new Error("cannot inspect checkout");
			}
			return previousInvoke(method, ...args);
		},
	);
	await act(async () => result.current.refreshChanges());
	expect(result.current.canvas.warning).toContain("cannot inspect checkout");
	await act(async () => result.current.canvas.retryCanvas());
	expect(result.current.canvas.warning).toBe("");
	expect(preview()).toBe("bravo-1");
});

it("ignores an abandoned retry after another session has a dirty editor", async () => {
	const { result, navigate, preview } = await openTwoReviews();
	const abandoned = deferred<string>();
	const previousInvoke = window.grove.invoke;
	let bravoReads = 0;
	const invoke = vi
		.spyOn(window.grove, "invoke")
		.mockImplementation(async (method, ...args) => {
			if (method === "read") {
				if (args[0] === "alpha") return "alpha baseline";
				if (++bravoReads === 1) throw new Error("temporary read error");
				return abandoned.promise;
			}
			return previousInvoke(method, ...args);
		});
	await act(async () => result.current.openView(true, "index.ts"));
	expect(result.current.canvas.warning).toContain("temporary read error");
	await act(async () => result.current.openView(true, "index.ts"));
	expect(bravoReads).toBe(2);
	await navigate("alpha");
	await act(async () => result.current.openView(true, "index.ts"));
	result.current.canvas.dirty.current = true;
	await act(async () => abandoned.resolve("abandoned response"));
	await act(async () => result.current.refreshChanges());
	expect(preview()).toBe("alpha baseline");
	expect(result.current.canvas.warning).toBe("");
	expect(result.current.canvas.dirty.current).toBe(true);
	expect(
		invoke.mock.calls.filter(
			([method, session]) => method === "read" && session === "alpha",
		),
	).toHaveLength(1);
});

it("closes a completed creation form even if a dirty editor prevents navigation", async () => {
	const { result } = await openTwoReviews();
	act(() => result.current.showModal("New session"));
	result.current.canvas.dirty.current = true;
	const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
	act(() => result.current.activateSession("created"));
	expect(confirm).toHaveBeenCalledOnce();
	expect(result.current.modal).toBe("");
	expect(result.current.id).toBe("bravo");
	expect(result.current.canvas.dirty.current).toBe(true);
});

it("reveals search results in their own folder without leaving a dirty file after cancellation", async () => {
	const { result } = await openTwoReviews();
	const originalInvoke = window.grove.invoke;
	vi.spyOn(window.grove, "invoke").mockImplementation(async (method, ...args) =>
		method === "read" ? "text" : originalInvoke(method, ...args),
	);
	await act(async () => result.current.openView(true, "src/core/entry.ts"));
	expect(result.current.dir).toBe("src/core/");
	act(() => result.current.setDirectory("other/"));
	await act(async () => result.current.openView(true, "src/core/entry.ts"));
	expect(result.current.dir).toBe("src/core/");
	result.current.canvas.dirty.current = true;
	vi.spyOn(window, "confirm").mockReturnValue(false);
	await act(async () => result.current.openView(true, "tests/new.ts"));
	expect(result.current.dir).toBe("src/core/");
	expect(result.current.current).toBe("src/core/entry.ts");
	expect(result.current.canvas.dirty.current).toBe(true);
});

it("reloads external edits on refresh and reselection, retaining an unchanged model", async () => {
	const { result, preview } = await openTwoReviews();
	const previousInvoke = window.grove.invoke;
	let diskText = "original";
	vi.spyOn(window.grove, "invoke").mockImplementation(async (method, ...args) =>
		method === "read"
			? diskText
			: method === "write"
				? undefined
				: previousInvoke(method, ...args),
	);
	const reselect = () =>
		act(async () => result.current.openView(true, "index.ts"));
	await reselect();
	const originalKey = result.current.canvas.key;
	await reselect();
	expect(result.current.canvas.key).toBe(originalKey);
	diskText = "from terminal";
	await act(async () => result.current.refreshChanges());
	expect(preview()).toBe(diskText);
	expect(result.current.canvas.key).not.toBe(originalKey);
	diskText = "from Codex";
	await reselect();
	expect(preview()).toBe(diskText);
	await act(async () => result.current.canvas.saveFile("edited"));
	expect(window.grove.invoke).toHaveBeenCalledWith(
		"write",
		"bravo",
		"index.ts",
		diskText,
		"edited",
	);
});

it("discards stale reloads when typing, saving or requesting a newer read", async () => {
	const { result, preview } = await openTwoReviews();
	const previousInvoke = window.grove.invoke;
	const duringEdit = deferred<string>();
	const beforeSave = deferred<string>();
	const superseded = deferred<string>();
	const reads = [
		Promise.resolve("original"),
		duringEdit.promise,
		beforeSave.promise,
		superseded.promise,
		Promise.resolve("latest"),
	];
	vi.spyOn(window.grove, "invoke").mockImplementation(
		async (method, ...args) => {
			if (method === "read") return reads.shift();
			if (method === "write") return;
			return previousInvoke(method, ...args);
		},
	);
	await act(async () => result.current.openView(true, "index.ts"));
	const refresh = () => act(async () => result.current.refreshChanges());
	await refresh();
	result.current.canvas.dirty.current = true;
	await act(async () => duringEdit.resolve("stale"));
	expect(preview()).toBe("original");
	result.current.canvas.dirty.current = false;
	await refresh();
	await act(async () => result.current.canvas.saveFile("edited"));
	await act(async () => beforeSave.resolve("stale"));
	expect(preview()).toBe("edited");
	await refresh();
	await refresh();
	await act(async () => superseded.resolve("stale"));
	expect(preview()).toBe("latest");
});

it("preserves the editor when a manual reread fails and allows a later retry", async () => {
	const { result, preview } = await openTwoReviews();
	const previousInvoke = window.grove.invoke;
	const read = vi
		.fn()
		.mockResolvedValueOnce("original")
		.mockRejectedValueOnce(new Error("file unavailable"))
		.mockResolvedValueOnce("recovered");
	vi.spyOn(window.grove, "invoke").mockImplementation(async (method, ...args) =>
		method === "read" ? read() : previousInvoke(method, ...args),
	);
	await act(async () => result.current.openView(true, "index.ts"));
	const firstKey = result.current.canvas.key;
	await act(async () => result.current.refreshChanges());
	expect(result.current.error).toContain("file unavailable");
	expect(result.current.canvas.key).toBe(firstKey);
	expect(preview()).toBe("original");
	await act(async () => result.current.refreshChanges());
	expect(preview()).toBe("recovered");
});

it("supersedes initial and intermediate reads when refreshing a file that's still opening", async () => {
	const { result, preview } = await openTwoReviews();
	const previousInvoke = window.grove.invoke;
	const initial = deferred<string>();
	const intermediate = deferred<string>();
	const latest = deferred<string>();
	const readFile = vi
		.fn()
		.mockReturnValueOnce(
			initial.promise.then(() => {
				throw new Error("obsolete error");
			}),
		)
		.mockReturnValueOnce(intermediate.promise)
		.mockReturnValueOnce(latest.promise);
	vi.spyOn(window.grove, "invoke").mockImplementation(async (method, ...args) =>
		method === "read" ? readFile() : previousInvoke(method, ...args),
	);
	await act(async () => result.current.openView(true, "index.ts"));
	await act(async () => result.current.refreshChanges());
	await act(async () => result.current.openView(true, "index.ts"));
	expect(readFile).toHaveBeenCalledTimes(3);
	await act(async () => intermediate.resolve("outdated"));
	expect(preview()).toBeUndefined();
	await act(async () => latest.resolve("current"));
	expect(preview()).toBe("current");
	await act(async () => initial.resolve("obsolete"));
	expect(preview()).toBe("current");
	expect(result.current.canvas.warning).toBe("");
});
