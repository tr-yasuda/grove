// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { DiffReview } from "./DiffReview.tsx";

const commands = vi.hoisted(() => new Map<string, () => void>());
vi.mock("../editor/monaco.ts", () => ({
	language: () => "plaintext",
	options: {},
}));
vi.mock("../editor/languages.ts", () => ({
	reviewLanguage: () => "plaintext",
}));
// Simulate Monaco without a browser layout engine. Selection alone does not emit a focus event.
vi.mock("monaco-editor/editor/editor.api.js", () => {
	const pane = (text: string) => {
		let selection = { startLineNumber: 1, endLineNumber: 1, endColumn: 2 };
		return {
			getModel: () => ({
				getValueLength: () => text.length,
				getLineMaxColumn: () => text.length + 1,
				getValueInRange: () => text,
			}),
			getSelection: () => selection,
			setSelection: (range: typeof selection) => {
				selection = range;
			},
			revealLineInCenter: vi.fn(),
			onDidFocusEditorText: vi.fn(),
			addCommand: (_: number, command: () => void) =>
				commands.set(text, command),
		};
	};
	const old = pane("removed"),
		modified = pane("added");
	const disposable = { dispose: vi.fn() };
	const view = {
		getOriginalEditor: () => old,
		getModifiedEditor: () => modified,
		updateOptions: vi.fn(),
		onDidUpdateDiff: () => disposable,
		createViewModel: () => disposable,
		setModel: vi.fn(),
		getModel: () => null,
		revealFirstDiff: vi.fn(),
		...disposable,
	};
	return {
		KeyMod: { Alt: 1 },
		KeyCode: { KeyC: 2 },
		editor: {
			createDiffEditor: () => view,
			createModel: (text: string) => ({
				...disposable,
				getValueLength: () => text.length,
			}),
		},
	};
});
afterEach(() => {
	cleanup();
	commands.clear();
	localStorage.clear();
});
it("adds the next review comment to the revealed original lines without requiring a click", async () => {
	const user = userEvent.setup();
	const onComment = vi.fn();
	render(
		<DiffReview
			path="foo.ts"
			revisionKey="a"
			split
			before="removed"
			after="added"
			anchor={{ side: "old", start: 5, end: 7 }}
			onComment={onComment}
		/>,
	);
	act(() => {
		commands.get("removed")?.();
	});
	const field = screen.getByRole("textbox", { name: /変更前 · L5–7 removed/ });
	await user.type(field, "残してください");
	await user.click(screen.getByRole("button", { name: "コメントを追加" }));
	expect(onComment).toHaveBeenCalledWith(
		"old",
		5,
		7,
		"removed",
		"残してください",
	);
});
