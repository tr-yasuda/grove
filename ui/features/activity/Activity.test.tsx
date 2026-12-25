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

const earlier = /以前の履歴|Earlier activity/;
const latest = /最新の履歴|Latest activity/;

function historyFixture() {
	HTMLElement.prototype.scrollTo = vi.fn();
	return {
		session: {
			id: "history",
			repo: "repo",
			name: "test",
			cwd: "cwd",
			base: "base",
			archived: 0,
			state: "ready",
		} as const,
		detail: {
			events: [],
			asks: [],
			notes: [
				{
					sid: "history",
					id: "draft",
					delivery: "draft",
					sent: 0,
					retryToken: "",
					path: "main.ts",
					oldPath: "main.ts",
					side: "new",
					start: 1,
					end: 1,
					base: "base",
					target: "revision",
					code: "",
					text: "pending review",
				} as const,
			],
			points: [],
		},
		rev: "revision",
		page: vi.fn(),
		open: vi.fn(),
	};
}

it("offers a way back to latest activity at cursor zero without showing current drafts or a numeric zero", () => {
	const props = historyFixture();
	const view = render(<Activity {...props} until={0} />);
	const log = screen.getByRole("log");
	expect(log.textContent).not.toMatch(/0/);
	expect(screen.queryByTestId("note")).toBeNull();
	expect(
		screen.getByText(/これより前の履歴はありません|No earlier activity/),
	).toBeTruthy();
	fireEvent.click(screen.getByRole("button", { name: latest }));
	expect(props.page).toHaveBeenCalledExactlyOnceWith();
	view.rerender(<Activity {...props} />);
	expect(screen.queryByRole("button", { name: latest })).toBeNull();
	expect(screen.getByText("pending review")).toBeTruthy();
});

it("stops at sequence one on a full page and recovers when a gap belongs to another session", () => {
	const props = historyFixture();
	const fullPage = (start: number) => ({
		...props.detail,
		events: Array.from({ length: 150 }, (_, index) => ({
			seq: start + index,
			sid: "history",
			kind: "delta",
			text: "a",
			time: 1,
		})),
	});
	const view = render(<Activity {...props} detail={fullPage(1)} />);
	expect(screen.queryByRole("button", { name: earlier })).toBeNull();
	view.rerender(<Activity {...props} detail={fullPage(9)} />);
	fireEvent.click(screen.getByRole("button", { name: earlier }));
	expect(props.page).toHaveBeenCalledExactlyOnceWith(8);
	view.rerender(<Activity {...props} until={8} />);
	expect(
		screen.getByText(/これより前の履歴はありません|No earlier activity/),
	).toBeTruthy();
	fireEvent.click(screen.getByRole("button", { name: latest }));
	expect(props.page).toHaveBeenLastCalledWith();
});
