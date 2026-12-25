// @vitest-environment jsdom
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
} from "@testing-library/react";
import { afterEach, it, expect, vi } from "vitest";
import { Activity } from "./Activity.tsx";

afterEach(() => {
	cleanup();
	localStorage.clear();
	vi.unstubAllGlobals();
	Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
});

it("offers storage retry without resubmitting a prompt, and preserves the next draft", async () => {
	const invoke = vi.fn().mockResolvedValue(undefined);
	vi.stubGlobal("grove", { invoke });
	HTMLElement.prototype.scrollTo = vi.fn();
	const props = {
		session: {
			id: "session",
			repo: "repo",
			name: "test",
			cwd: "workspace",
			base: "base",
			state: "failed",
			archived: 0,
		} as const,
		detail: { events: [], asks: [], notes: [], points: [] },
		rev: "target",
		page: vi.fn(),
		open: vi.fn(),
	};
	const view = render(
		<Activity {...props} detail={{ ...props.detail, pendingOutcome: true }} />,
	);
	const prompt = screen.getByTestId("prompt");
	fireEvent.change(prompt, { target: { value: "次の作業" } });
	fireEvent.keyDown(prompt, { key: "Enter", ctrlKey: true });
	fireEvent.click(screen.getByTestId("send"));
	expect(invoke).not.toHaveBeenCalled();
	const alert = screen.getByRole("alert");
	expect(alert.textContent).toMatch(/依頼は再送されません|won't resend/);
	await act(async () =>
		fireEvent.click(
			screen.getByRole("button", { name: /保存を再試行|Retry saving/ }),
		),
	);
	expect(invoke).toHaveBeenCalledExactlyOnceWith("retryOutcome", "session");
	view.rerender(<Activity {...props} />);
	expect(screen.queryByRole("alert")).toBeNull();
	expect(screen.getByDisplayValue("次の作業")).toBeTruthy();
});

import { OutcomeRecovery } from "./OutcomeRecovery.tsx";
it("keeps a storage error beside the retry button and blocks concurrent retries", async () => {
	const invoke = vi
		.fn()
		.mockRejectedValueOnce(new Error("SQLITE_FULL"))
		.mockResolvedValue(undefined);
	vi.stubGlobal("grove", { invoke });
	render(<OutcomeRecovery sessionId="blocked" />);
	const retry = screen.getByRole("button");
	await act(async () => {
		fireEvent.click(retry);
		fireEvent.click(retry);
	});
	expect(invoke).toHaveBeenCalledTimes(1);
	expect(screen.getByRole("alert").textContent).toContain("SQLITE_FULL");
	await act(async () => {
		fireEvent.click(retry);
		fireEvent.click(retry);
	});
	expect(invoke.mock.calls).toEqual([
		["retryOutcome", "blocked"],
		["retryOutcome", "blocked"],
	]);
	expect(screen.getByRole("alert").textContent).not.toContain("SQLITE_FULL");
});
