// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { shortcuts } from "../search/Palette.tsx";
import { Settings } from "./Settings.tsx";

afterEach(cleanup);
it("rejects a duplicate shortcut and accepts a free one", async () => {
	const user = userEvent.setup();
	const fail = vi.fn(),
		bind = vi.fn();
	render(
		<Settings dirty={false} bindings={shortcuts} fail={fail} bind={bind} />,
	);
	await user.click(screen.getByRole("textbox", { name: "すべてを検索" }));
	await user.keyboard("{Control>}{Shift>}p{/Shift}{/Control}");
	expect(bind).not.toHaveBeenCalled();
	expect(fail).toHaveBeenCalledWith(
		expect.stringContaining("コマンドパレット"),
	);
	await user.keyboard("{Control>}y{/Control}");
	expect(bind).toHaveBeenCalledWith({
		...shortcuts,
		"Search everywhere": "Ctrl+Y",
	});
	expect(fail).toHaveBeenLastCalledWith("");
});
it("does not reload into a different locale with unsaved edits", async () => {
	const user = userEvent.setup();
	const fail = vi.fn();
	render(<Settings dirty bindings={shortcuts} fail={fail} bind={vi.fn()} />);
	await user.selectOptions(screen.getByRole("combobox"), "en");
	expect(fail).toHaveBeenCalledWith("先にファイルを保存してください");
	expect(localStorage.getItem("grove.locale")).toBeNull();
});
