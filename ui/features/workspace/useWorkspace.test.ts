// @vitest-environment jsdom
import { deferred } from "../../../test/deferred.ts";
import { act, renderHook, waitFor, cleanup } from "@testing-library/react";
import { it, expect, vi, afterEach } from "vitest";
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

it("releases navigation after write failure while keeping the original save baseline", async () => {
	const { result, navigate } = await openTwoReviews();
	const previousInvoke = window.grove.invoke;
	vi.spyOn(window.grove, "invoke").mockImplementation(
		async (method, ...args) => {
			if (method === "read") return "original";
			if (method === "write") throw new Error("conflict");
			return previousInvoke(method, ...args);
		},
	);
	await act(async () => result.current.openView(true, "index.ts"));
	await expect(result.current.canvas.saveFile("change")).rejects.toThrow(
		"conflict",
	);
	expect(result.current.canvas.preview?.after).toBe("original");
	await navigate("alpha");
	expect(result.current.id).toBe("alpha");
});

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
	vi.spyOn(window.grove, "invoke").mockImplementation(
		async (method, ...args) =>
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
