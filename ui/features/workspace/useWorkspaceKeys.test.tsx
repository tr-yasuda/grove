// @vitest-environment jsdom

import {
	cleanup,
	renderHook,
	fireEvent,
	render,
	screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { shortcuts } from "../settings/keyboard.ts";
import { useWorkspaceKeys } from "./useWorkspaceKeys.ts";

function Harness({ action }: { action: () => void }) {
	useWorkspaceKeys({
		modal: "",
		action,
		bindings: shortcuts,
		dismiss: vi.fn(),
		cycleSession: vi.fn(),
	});
	return (
		<textarea
			aria-label="editor"
			onKeyDown={(event) => event.preventDefault()}
		/>
	);
}

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});
it("does not open search after a Shift selection consumed by the editor", () => {
	const action = vi.fn();
	render(<Harness action={action} />);
	const editor = screen.getByRole("textbox");
	vi.spyOn(Date, "now").mockReturnValue(0);
	function shift(select: boolean) {
		fireEvent.keyDown(editor, { key: "Shift" });
		if (select)
			fireEvent.keyDown(editor, { key: "ArrowRight", shiftKey: true });
		fireEvent.keyUp(editor, { key: "Shift" });
	}
	shift(true);
	shift(false);
	expect(action).not.toHaveBeenCalled();
	shift(false);
	expect(action).toHaveBeenCalledExactlyOnceWith("Search everywhere");
});

it("Shift+F6 from outside a pane reaches the current terminal even if another session is hidden", () => {
	render(
		<>
			<Harness action={vi.fn()} />
			<section className="work">
				<div className="xterm" hidden>
					<textarea aria-label="hidden terminal" />
				</div>
				<div className="xterm" data-testid="active-terminal">
					<textarea aria-label="current terminal" />
				</div>
			</section>
		</>,
	);
	// jsdom has no layout. Give only the visible terminal a client rect.
	const visible = screen.getByTestId("active-terminal");
	Object.defineProperty(visible, "getClientRects", {
		value: () => [new DOMRect()],
	});
	const editor = screen.getByRole("textbox", { name: "editor" });
	editor.focus();
	fireEvent.keyDown(editor, { key: "F6", shiftKey: true });
	expect(document.activeElement).toBe(
		screen.getByRole("textbox", { name: "current terminal" }),
	);
});

it("honors modified F6 shortcuts and ignores IME events and interrupted Shift pairs", () => {
	const action = vi.fn();
	renderHook(() =>
		useWorkspaceKeys({
			action,
			modal: "",
			bindings: { ...shortcuts, Commands: "Ctrl+F6" },
			cycleSession: vi.fn(),
			dismiss: vi.fn(),
		}),
	);
	render(<input />);
	const field = screen.getByRole("textbox");
	fireEvent.keyDown(field, { key: "F6", ctrlKey: true });
	expect(action).toHaveBeenCalledExactlyOnceWith("Commands");
	action.mockClear();
	fireEvent.keyDown(field, { key: "k", ctrlKey: true, keyCode: 229 });
	fireEvent.keyDown(field, { key: "Shift" });
	fireEvent.keyUp(field, { key: "Shift", isComposing: true });
	fireEvent.keyDown(field, { key: "Shift" });
	fireEvent.keyUp(field, { key: "Shift" });
	fireEvent.blur(window);
	fireEvent.keyDown(field, { key: "Shift" });
	fireEvent.keyUp(field, { key: "Shift" });
	expect(action).not.toHaveBeenCalled();
});

it("uses the time of the physical Shift events when rendering delays event delivery", () => {
	const action = vi.fn();
	render(<Harness action={action} />);
	const editor = screen.getByRole("textbox");
	const clock = vi.spyOn(Date, "now");
	function shiftAt(timeStamp: number, deliveredAt: number) {
		clock.mockReturnValue(deliveredAt);
		fireEvent.keyDown(editor, { key: "Shift" });
		const release = new KeyboardEvent("keyup", { key: "Shift", bubbles: true });
		Object.defineProperty(release, "timeStamp", { value: timeStamp });
		fireEvent(editor, release);
	}
	shiftAt(10, 10);
	shiftAt(150, 800);
	expect(action).toHaveBeenCalledExactlyOnceWith("Search everywhere");
	action.mockClear();
	shiftAt(900, 901);
	expect(action).not.toHaveBeenCalled();
});
