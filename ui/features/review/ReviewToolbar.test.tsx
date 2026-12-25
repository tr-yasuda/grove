// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { ReviewToolbar } from "./ReviewToolbar.tsx";

afterEach(cleanup);
it("sends exact revisions when short hashes collide and opens the selected file", async () => {
	const user = userEvent.setup();
	const from = vi.fn(),
		to = vi.fn(),
		open = vi.fn(),
		divide = vi.fn();
	const before = "abcdefg-before",
		after = "abcdefg-after";
	const points = [
		{ label: "Before", time: 1, rev: before },
		{ label: "After", time: 2, rev: after },
	];
	render(
		<ReviewToolbar
			editing={false}
			current="a.ts"
			split
			divide={divide}
			old=""
			target=""
			from={from}
			to={to}
			points={points}
			open={open}
		/>,
	);
	await user.selectOptions(
		screen.getByRole("combobox", { name: "比較元" }),
		before,
	);
	await user.selectOptions(
		screen.getByRole("combobox", { name: "比較先" }),
		after,
	);
	expect(from).toHaveBeenCalledWith(before);
	expect(to).toHaveBeenCalledWith(after);
	await user.click(screen.getByTitle("統合表示"));
	expect(divide).toHaveBeenCalledWith(false);
	await user.click(screen.getByTitle("エディターで開く"));
	expect(open).toHaveBeenCalledWith("a.ts");
});
