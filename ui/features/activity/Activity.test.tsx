// @vitest-environment jsdom
import {
	act,
	cleanup,
	renderHook,
	fireEvent,
	render,
	screen,
} from "@testing-library/react";
import { afterEach, it, expect, vi } from "vitest";
import { Activity } from "./Activity.tsx";
import { useWorkspaceKeys } from "../workspace/useWorkspaceKeys.ts";
import { shortcuts } from "../settings/keyboard.ts";

afterEach(() => {
	cleanup();
	localStorage.clear();
	vi.unstubAllGlobals();
	Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
});

it("uses only the configured prompt shortcut to send and leaves reassigned Ctrl+Enter to the workspace", async () => {
	const invoke = vi.fn().mockResolvedValue(undefined);
	vi.stubGlobal("grove", { invoke });
	HTMLElement.prototype.scrollTo = vi.fn();
	const action = vi.fn();
	const bindings = {
		...shortcuts,
		"Focus prompt": "Ctrl+Shift+Enter",
		Commands: "Ctrl+Enter",
	};
	renderHook(() =>
		useWorkspaceKeys({
			action,
			bindings,
			modal: "",
			cycleSession: vi.fn(),
			dismiss: vi.fn(),
		}),
	);
	render(
		<Activity
			promptShortcut={bindings["Focus prompt"]}
			session={{
				id: "test",
				repo: "repo",
				name: "test",
				cwd: "cwd",
				base: "base",
				archived: 0,
				state: "ready",
			}}
			detail={{ events: [], asks: [], notes: [], points: [] }}
			rev="revision"
			page={vi.fn()}
			open={vi.fn()}
		/>,
	);
	const field = screen.getByTestId("prompt");
	fireEvent.change(field, { target: { value: "修正して" } });
	const submitKeys = { key: "Enter", shiftKey: true, ctrlKey: true };
	fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
	expect(action).toHaveBeenCalledExactlyOnceWith("Commands");
	fireEvent.keyDown(field, { ...submitKeys, isComposing: true });
	fireEvent.keyDown(field, { ...submitKeys, keyCode: 229 });
	fireEvent.keyDown(field, { ...submitKeys, repeat: true });
	expect(invoke).not.toHaveBeenCalled();
	expect(screen.getByTestId("send").title).toContain("Ctrl+Shift+Enter");
	await act(async () => {
		fireEvent.keyDown(field, submitKeys);
	});
	expect(invoke).toHaveBeenCalledExactlyOnceWith("run", "test", "修正して");
	expect(action).toHaveBeenCalledTimes(1);
});
