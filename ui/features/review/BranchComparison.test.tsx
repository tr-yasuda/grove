// @vitest-environment jsdom
import { deferred } from "../../../test/deferred.ts";
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { BranchComparison } from "./BranchComparison.tsx";

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

it("compares only the current worktree when an older branch lookup finishes last", async () => {
	const older = deferred<unknown>();
	const latest = deferred<unknown>();
	const invoke = vi
		.fn()
		.mockReturnValueOnce(older.promise)
		.mockReturnValueOnce(latest.promise);
	vi.stubGlobal("grove", { invoke });
	const compare = vi.fn();
	const pane = render(
		<BranchComparison sessionId="alpha" name="main" compare={compare} />,
	);
	pane.rerender(
		<BranchComparison sessionId="bravo" name="main" compare={compare} />,
	);
	expect(invoke).toHaveBeenLastCalledWith("branch", "bravo", "main");
	expect(screen.queryByRole("button")).toBeNull();
	const tip = { hash: "a".repeat(40), subject: "bravo commit" };
	await act(async () => {
		latest.resolve(tip);
	});
	await act(async () => {
		older.resolve({ hash: "b".repeat(40), subject: "old commit" });
	});
	expect(screen.queryByText(/old commit/)).toBeNull();
	fireEvent.click(screen.getByRole("button"));
	expect(compare).toHaveBeenCalledExactlyOnceWith({ ...tip, name: "main" });
});
