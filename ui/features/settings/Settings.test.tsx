// @vitest-environment jsdom
import { cleanup, render, screen, fireEvent } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { shortcuts } from "./keyboard.ts";
import { Settings } from "./Settings.tsx";

afterEach(cleanup);
it("重複したショートカットを拒否し、未使用のキーの組み合わせは受け付ける", async () => {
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
it("未保存の編集があれば別の言語で再読み込みしない", async () => {
	const user = userEvent.setup();
	const fail = vi.fn();
	render(<Settings dirty bindings={shortcuts} fail={fail} bind={vi.fn()} />);
	await user.selectOptions(screen.getByRole("combobox"), "en");
	expect(fail).toHaveBeenCalledWith("先にファイルを保存してください");
	expect(localStorage.getItem("grove.locale")).toBeNull();
});

it("セッション移動とIME変換のキーは割り当てを拒否し、通常のTabは許可する", () => {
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

it("表示言語を保存できないときは再読み込みせず、言語設定を元に戻して原因を通知する", () => {
	const fail = vi.fn();
	const storage = vi
		.spyOn(Storage.prototype, "setItem")
		.mockImplementation(() => {
			throw new Error("storage unavailable");
		});
	try {
		render(
			<Settings
				dirty={false}
				bindings={shortcuts}
				bind={vi.fn()}
				fail={fail}
			/>,
		);
		const setting = screen.getByRole<HTMLSelectElement>("combobox");
		fireEvent.change(setting, { target: { value: "en" } });
		expect(setting.value).toBe("ja");
		expect(fail).toHaveBeenCalledExactlyOnceWith(
			expect.stringContaining("言語"),
		);
	} finally {
		storage.mockRestore();
	}
});
