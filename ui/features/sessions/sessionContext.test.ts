import { expect, test } from "vitest";
import { sessionContexts } from "./sessionContext.ts";
test("duplicate client projects and worktrees stay distinguishable in either order", () => {
	const sessions = [
		{ id: "1", name: "照合", repo: "/east/src/ledger", cwd: "/east/feature" },
		{ id: "2", name: "照合", repo: "/west/src/ledger", cwd: "/west/feature" },
		{ id: "3", name: "照合", repo: "/east/src/ledger", cwd: "/north/feature" },
		{ id: "4", name: "検証", repo: "/west/src/ledger", cwd: "/west/test" },
	];
	for (const order of [sessions, sessions.toReversed()]) {
		expect(Object.fromEntries(sessionContexts(order))).toEqual({
			"1": "east/src/ledger · east/feature",
			"2": "west/src/ledger",
			"3": "east/src/ledger · north/feature",
		});
	}
});
