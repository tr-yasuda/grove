// @vitest-environment jsdom
import { cleanup, render, screen, fireEvent } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { shortcuts } from "./keyboard.ts";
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

it("rejects session navigation and composition keys without blocking ordinary Tab", () => {
	const bind = vi.fn(),
		fail = vi.fn();
	render(
		<Settings dirty={false} bindings={shortcuts} bind={bind} fail={fail} />,
	);
	const field = screen.getByRole("textbox", { name: "すべてを検索" });
	expect(fireEvent.keyDown(field, { key: "Tab" })).toBe(true);
	expect(fail).not.toHaveBeenCalled();
	fireEvent.keyDown(field, { key: "Tab", ctrlKey: true, shiftKey: true });
	expect(fail).toHaveBeenCalledWith(expect.stringContaining("Ctrl+Tab"));
	fireEvent.keyDown(field, { key: "Enter", altKey: true, isComposing: true });
	fireEvent.keyDown(field, { key: "Process", ctrlKey: true });
	fireEvent.keyDown(field, { key: "Dead", altKey: true });
	fireEvent.keyDown(field, { key: "f", ctrlKey: true, keyCode: 229 });
	expect(bind).not.toHaveBeenCalled();
});
