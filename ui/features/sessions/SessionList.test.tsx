// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { SessionList } from "./SessionList.tsx";

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});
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

function archiveFixture() {
	const invoke = vi.fn<Window["grove"]["invoke"]>();
	vi.stubGlobal("grove", { invoke });
	const sessions = ["first", "second"].map((id) => ({
		id,
		name: id,
		cwd: `/repo/${id}`,
		repo: "/repo",
		state: "failed" as const,
		archived: 0,
		base: "abc",
	}));
	const showArchive = vi.fn<(archive: boolean) => void>();
	const list = (id = "first", archive = false) => (
		<SessionList
			id={id}
			sessions={sessions}
			archive={archive}
			showArchive={showArchive}
			navigate={vi.fn()}
			create={vi.fn()}
			rename={vi.fn()}
		/>
	);
	const { rerender } = render(list());
	const archiveButton = () =>
		screen.getByRole<HTMLButtonElement>("button", { name: "アーカイブ" });
	return {
		invoke,
		showArchive,
		list,
		rerender,
		archiveButton,
		user: userEvent.setup(),
	};
}

it("keeps a session visible after a rejected archive and allows retry", async () => {
	const { invoke, showArchive, archiveButton, user } = archiveFixture();
	const retry = deferred<void>();
	invoke
		.mockRejectedValueOnce(
			new Error("先に実行結果の保存を再試行してください。"),
		)
		.mockReturnValueOnce(retry.promise);
	await user.click(archiveButton());
	expect(showArchive).not.toHaveBeenCalled();
	expect(screen.getByRole("alert").textContent).toContain("実行結果の保存");
	expect(
		screen.getByRole("button", { name: /first/ }).getAttribute("aria-current"),
	).toBe("true");
	await user.click(archiveButton());
	expect(screen.queryByRole("alert")).toBeNull();
	expect(archiveButton().disabled).toBe(true);
	await user.click(archiveButton());
	expect(invoke).toHaveBeenCalledTimes(2);
	expect(invoke).toHaveBeenLastCalledWith("archive", "first", true);
	expect(showArchive).not.toHaveBeenCalled();
	await act(async () => retry.resolve());
	expect(showArchive).toHaveBeenCalledExactlyOnceWith(true);
});

it("ignores a late archive reply after selecting another session and returning", async () => {
	const { invoke, showArchive, archiveButton, user, rerender, list } =
		archiveFixture();
	const first = deferred<void>();
	invoke.mockReturnValueOnce(first.promise);
	await user.click(archiveButton());
	rerender(list("second"));
	expect(archiveButton().disabled).toBe(false);
	rerender(list("first"));
	expect(archiveButton().disabled).toBe(true);
	await act(async () => first.resolve());
	expect(showArchive).not.toHaveBeenCalled();
	expect(archiveButton().disabled).toBe(false);
});

it("does not switch the newly selected session to archive when an earlier request succeeds", async () => {
	const { invoke, showArchive, archiveButton, user, rerender, list } =
		archiveFixture();
	const first = deferred<void>();
	invoke.mockReturnValueOnce(first.promise);
	await user.click(archiveButton());
	rerender(list("second"));
	await act(async () => first.resolve());
	expect(showArchive).not.toHaveBeenCalled();
	expect(
		screen.getByRole("button", { name: /second/ }).getAttribute("aria-current"),
	).toBe("true");
});
