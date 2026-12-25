// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { SessionList } from "./SessionList.tsx";

afterEach(cleanup);
it("filters archived sessions and blocks archiving while awaiting approval", async () => {
	const user = userEvent.setup();
	const selected = {
		id: "one",
		cwd: "/repo/one",
		name: "First",
		repo: "/repo",
		state: "waiting" as const,
		archived: 0,
		base: "abc",
	};
	const sessions = [
		selected,
		{ ...selected, id: "two", name: "Second", cwd: "/repo/two" },
		{ ...selected, id: "old", name: "Older", archived: 1 },
	];
	const hide = vi.fn(),
		navigate = vi.fn();
	render(
		<SessionList
			id="one"
			sessions={sessions}
			archive={false}
			showArchive={hide}
			navigate={navigate}
			create={vi.fn()}
			rename={vi.fn()}
		/>,
	);
	expect(screen.queryByText("Older")).toBeNull();
	expect(
		screen.getByRole("button", { name: /First/ }).getAttribute("aria-current"),
	).toBe("true");
	expect(
		screen.getByRole("button", { name: "アーカイブ" }).hasAttribute("disabled"),
	).toBe(true);
	await user.click(screen.getByRole("button", { name: /Second/ }));
	expect(navigate).toHaveBeenCalledWith("two");
	await user.click(screen.getByTitle("アーカイブを表示"));
	expect(hide).toHaveBeenCalledWith(true);
});
