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
import { deferred } from "../../../test/deferred.ts";
import { useWorkspaceKeys } from "../workspace/useWorkspaceKeys.ts";
import { shortcuts } from "../settings/keyboard.ts";

afterEach(() => {
	cleanup();
	localStorage.clear();
	vi.unstubAllGlobals();
	Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
});

it("設定したショートカットだけで依頼を送り、別の操作に割り当てたCtrl+Enterはワークスペースに渡す", async () => {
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

it("旧版の依頼下書きを維持し、入力と送信後の消去をどちらも直ちに保存する", async () => {
	const draftKey = "drafthistory";
	localStorage.setItem(draftKey, JSON.stringify("以前の依頼"));
	const flushDraftStorage = vi.fn(async () => {});
	const invoke = vi.fn().mockResolvedValue(undefined);
	vi.stubGlobal("grove", { invoke, flushDraftStorage });
	render(<Activity {...historyFixture()} />);
	const prompt = screen.getByTestId("prompt") as HTMLTextAreaElement;
	expect(prompt.value).toBe("以前の依頼");
	expect(flushDraftStorage).not.toHaveBeenCalled();
	fireEvent.change(prompt, { target: { value: "改訂した依頼" } });
	expect(localStorage.getItem(draftKey)).toBe(JSON.stringify("改訂した依頼"));
	expect(flushDraftStorage).toHaveBeenCalledTimes(1);
	await act(async () => {
		fireEvent.click(screen.getByTestId("send"));
	});
	expect(invoke).toHaveBeenCalledExactlyOnceWith(
		"run",
		"history",
		"改訂した依頼",
	);
	expect(localStorage.getItem(draftKey)).toBe(JSON.stringify(""));
	expect(flushDraftStorage).toHaveBeenCalledTimes(2);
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

it("履歴のカーソルが0でも最新の活動に戻れるようにし、現在の下書きや数字の0は表示しない", () => {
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

it("ページが満杯でも通番1で遡るのを止め、別セッションによる欠番があっても最新の活動に戻れる", () => {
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

const submissionTypes = [
	{ name: "実装依頼", button: "send" },
	{ name: "レビュー", button: "submit-review" },
];

function beginSubmission(button: string) {
	if (button === "send") {
		fireEvent.change(screen.getByTestId("prompt"), {
			target: { value: "テストを追加" },
		});
	}
	fireEvent.click(screen.getByTestId(button));
}

it.for(submissionTypes)(
	"$name の送信中に別のセッションへ移動しても、その履歴を最新に戻さない",
	async ({ button }) => {
		const reply = deferred<void>();
		const invoke = vi.fn(() => reply.promise);
		vi.stubGlobal("grove", { invoke });
		const props = historyFixture();
		const view = render(<Activity key="history" {...props} />);
		beginSubmission(button);
		expect(invoke).toHaveBeenCalledOnce();
		view.rerender(
			<Activity
				key="next"
				{...props}
				session={{ ...props.session, id: "next" }}
				until={42}
			/>,
		);
		const nextDraft = "別の作業";
		fireEvent.change(screen.getByTestId("prompt"), {
			target: { value: nextDraft },
		});
		await act(async () => reply.resolve());
		expect(props.page).not.toHaveBeenCalled();
		expect(screen.getByRole("button", { name: latest })).toBeTruthy();
		expect(localStorage.getItem("draftnext")).toBe(JSON.stringify(nextDraft));
	},
);

it.for(submissionTypes)(
	"$name の回答を待つ間に同じセッションの別の履歴を開いたら閲覧位置と新しい下書きを維持する",
	async ({ button }) => {
		const reply = deferred<void>();
		const invoke = vi.fn(() => reply.promise);
		vi.stubGlobal("grove", { invoke });
		const props = historyFixture();
		const view = render(<Activity {...props} />);
		beginSubmission(button);
		expect(invoke).toHaveBeenCalledOnce();
		view.rerender(<Activity {...props} until={0} />);
		fireEvent.change(screen.getByTestId("prompt"), {
			target: { value: "次の依頼" },
		});
		await act(async () => reply.resolve());
		expect(props.page).not.toHaveBeenCalled();
		expect(localStorage.getItem("drafthistory")).toBe(
			JSON.stringify("次の依頼"),
		);
	},
);

it("送信中に選んだツールタブを維持し、送信が成功した依頼文だけを消す", async () => {
	const reply = deferred<void>();
	vi.stubGlobal("grove", { invoke: () => reply.promise });
	const props = historyFixture();
	render(<Activity {...props} />);
	beginSubmission("send");
	const toolsTab = screen.getByRole("button", { name: /ツール|Tools/ });
	fireEvent.click(toolsTab);
	await act(async () => reply.resolve());
	expect(toolsTab.getAttribute("aria-pressed")).toBe("true");
	expect(props.page).not.toHaveBeenCalled();
	expect(localStorage.getItem("drafthistory")).toBe(JSON.stringify(""));
});

it.for(submissionTypes)(
	"過去の履歴から $name を送信し、閲覧位置が変わっていない場合は最新へ戻る",
	async ({ button }) => {
		const invoke = vi.fn().mockResolvedValue(undefined);
		vi.stubGlobal("grove", { invoke });
		const props = historyFixture();
		render(<Activity {...props} until={10} />);
		await act(async () => beginSubmission(button));
		expect(invoke).toHaveBeenCalledOnce();
		expect(props.page).toHaveBeenCalledExactlyOnceWith();
	},
);

it("依頼の送信中に履歴を往復したら、同じ通番に戻っても送信前の画面からは移動させない", async () => {
	const reply = deferred<void>();
	vi.stubGlobal("grove", { invoke: () => reply.promise });
	const props = historyFixture();
	const view = render(<Activity {...props} until={10} />);
	beginSubmission("send");
	view.rerender(<Activity {...props} until={3} />);
	view.rerender(<Activity {...props} until={10} />);
	await act(async () => reply.resolve());
	expect(props.page).not.toHaveBeenCalled();
	expect(localStorage.getItem("drafthistory")).toBe(JSON.stringify(""));
});
