// @vitest-environment jsdom
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Tree } from "./Tree.tsx";

beforeEach(() => {
	vi.stubGlobal(
		"ResizeObserver",
		class {
			observe() {}
			disconnect() {}
		},
	);
	HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
});
const filePaths = Array.from(
	{ length: 100_000 },
	(_, position) => `source-${position}.ts`,
);
const treeProps = {
	editing: true,
	files: filePaths,
	changes: [],
	dir: "",
	folder: () => {},
	view: () => {},
};

it("reveals an offscreen search hit without stealing focus from another pane", () => {
	const pane = render(
		<>
			<button type="button">Agent</button>
			<Tree {...treeProps} />
		</>,
	);
	const agent = screen.getByText("Agent");
	agent.focus();
	pane.rerender(
		<>
			<button type="button">Agent</button>
			<Tree {...treeProps} current="source-90000.ts" />
		</>,
	);
	expect(document.activeElement).toBe(agent);
	const selected = screen.getByTitle("source-90000.ts");
	expect(selected.tabIndex).toBe(0);
	expect(selected.getAttribute("aria-current")).toBe("true");
	expect(screen.getAllByTestId("file").length).toBeLessThan(50);
	expect(selected.closest("li")?.getAttribute("aria-setsize")).toBe("100000");
	expect(selected.closest("li")?.getAttribute("aria-posinset")).toBe("90001");
});

it("navigates 100k changes immediately and retains focus when wheeling off-screen", () => {
	const changes = filePaths.map((path) => ({
		status: "M",
		path,
		oldPath: path,
	}));
	const view = vi.fn();
	render(
		<Tree
			{...treeProps}
			editing={false}
			files={[]}
			changes={changes}
			view={view}
		/>,
	);
	const first = screen.getByTitle(filePaths[0]);
	act(() => first.focus());
	fireEvent.keyDown(first, { key: "End" });
	const last = screen.getByTitle(filePaths[filePaths.length - 1]);
	expect(document.activeElement).toBe(last);
	expect(view).not.toHaveBeenCalled();
	fireEvent.scroll(screen.getByRole("region"), { target: { scrollTop: 0 } });
	expect(document.activeElement).toBe(last);
	expect(screen.getAllByTestId("change").length).toBeLessThan(50);
	fireEvent.keyDown(last, { key: "Home" });
	expect(document.activeElement).toBe(screen.getByTitle(filePaths[0]));
	fireEvent.click(screen.getByTitle(filePaths[0]));
	expect(view).toHaveBeenCalledExactlyOnceWith(false, filePaths[0]);
});

function Browser() {
	const [dir, folder] = useState("");
	return (
		<Tree
			{...treeProps}
			dir={dir}
			folder={folder}
			files={dir ? ["nested.ts"] : [...filePaths, "z/"]}
		/>
	);
}

it("returns from a folder to its row rather than the first item", () => {
	render(<Browser />);
	const first = screen.getByTitle(filePaths[0]);
	act(() => first.focus());
	fireEvent.keyDown(first, { key: "End" });
	fireEvent.keyDown(screen.getByTitle("z/"), { key: "ArrowRight" });
	expect(document.activeElement).toBe(screen.getByTitle("z/nested.ts"));
	fireEvent.keyDown(screen.getByTitle("z/nested.ts"), { key: "Backspace" });
	expect(document.activeElement).toBe(screen.getByTitle("z/"));
});

it("does not perform keyboard navigation on an IME or modified key", () => {
	render(<Tree {...treeProps} />);
	const first = screen.getByTitle(filePaths[0]);
	act(() => first.focus());
	fireEvent.keyDown(first, { key: "ArrowDown", keyCode: 229 });
	fireEvent.keyDown(first, { key: "ArrowDown", shiftKey: true });
	expect(document.activeElement).toBe(first);
});

it("keeps a keyboard cursor independent of selection across a metadata refresh", () => {
	const pane = render(<Tree {...treeProps} current={filePaths[0]} />);
	const first = screen.getByTitle(filePaths[0]);
	act(() => first.focus());
	fireEvent.keyDown(first, { key: "End" });
	const last = screen.getByTitle(filePaths[filePaths.length - 1]);
	expect(document.activeElement).toBe(last);
	pane.rerender(
		<Tree
			{...treeProps}
			files={[...filePaths, "z.ts"]}
			current={filePaths[0]}
		/>,
	);
	expect(last.tabIndex).toBe(0);
	expect(document.activeElement).toBe(last);
});

it.each([true, false])(
	"pins the same offscreen path after insertion (editing=%s)",
	(editing) => {
		const propsFor = (paths: string[]) => ({
			...treeProps,
			editing,
			files: editing ? paths : [],
			changes: editing
				? []
				: paths.map((path) => ({ path, oldPath: path, status: "M" })),
		});
		const pane = render(<Tree {...propsFor(filePaths)} />);
		const first = screen.getByTitle(filePaths[0]);
		act(() => first.focus());
		fireEvent.keyDown(first, { key: "End" });
		const last = screen.getByTitle(filePaths[filePaths.length - 1]);
		fireEvent.scroll(screen.getByRole("region"), { target: { scrollTop: 0 } });
		pane.rerender(<Tree {...propsFor(["a.ts", ...filePaths])} />);
		expect(document.activeElement === last).toBe(true);
		expect(last.tabIndex).toBe(0);
		expect(last.dataset.index).toBe(String(filePaths.length));
	},
);
