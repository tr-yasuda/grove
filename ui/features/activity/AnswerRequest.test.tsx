// @vitest-environment jsdom
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
} from "@testing-library/react";
import { afterEach, it, expect, vi } from "vitest";
import { Activity, type Detail } from "./Activity.tsx";
import { ActivityLog } from "./ActivityLog.tsx";

afterEach(() => {
	cleanup();
	localStorage.clear();
	vi.unstubAllGlobals();
	Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
});

function waitingFor(request: Detail["asks"][number]) {
	return (
		<Activity
			session={{
				id: "session",
				repo: "repo",
				name: "test",
				cwd: "workspace",
				base: "base",
				state: "waiting",
				archived: 0,
			}}
			detail={{ events: [], asks: [request], notes: [], points: [] }}
			rev="target"
			page={vi.fn()}
			open={vi.fn()}
		/>
	);
}

function pauseAnswer() {
	let failAnswer!: (reason: Error) => void;
	const pendingAnswer = new Promise<void>((_, reject) => {
		failAnswer = reject;
	});
	const invoke = vi
		.fn()
		.mockResolvedValue(undefined)
		.mockReturnValueOnce(pendingAnswer);
	vi.stubGlobal("grove", { invoke });
	HTMLElement.prototype.scrollTo = vi.fn();
	return { invoke, failAnswer };
}

it("retains the answer and shows an inline retryable error while blocking duplicate submissions", async () => {
	const { invoke, failAnswer } = pauseAnswer();
	const request = { id: "first", kind: "input", text: "対象は？" };
	const view = render(waitingFor(request));
	const reply = screen.getByRole<HTMLInputElement>("textbox", {
		name: /回答|Reply/,
	});
	const answerForm = reply.form;
	if (!answerForm) throw Error("Missing reply form");
	fireEvent.change(reply, { target: { value: "作業中のファイル" } });
	fireEvent.submit(answerForm);
	fireEvent.submit(answerForm);
	expect(invoke).toHaveBeenCalledExactlyOnceWith(
		"answer",
		"session",
		"first",
		"作業中のファイル",
	);
	expect(reply.readOnly).toBe(true);
	await act(async () => failAnswer(new Error("SQLITE_FULL")));
	view.rerender(waitingFor({ ...request }));
	expect(screen.getByRole("alert").textContent).toContain("SQLITE_FULL");
	expect(reply.value).toBe("作業中のファイル");
	expect(reply.readOnly).toBe(false);
	await act(async () => fireEvent.submit(answerForm));
	expect(invoke).toHaveBeenCalledTimes(2);
	expect(invoke).toHaveBeenLastCalledWith(
		"answer",
		"session",
		"first",
		"作業中のファイル",
	);
	expect(screen.queryByRole("alert")).toBeNull();
	fireEvent.submit(answerForm);
	expect(invoke).toHaveBeenCalledTimes(2);
	view.rerender(waitingFor({ ...request, id: "second" }));
	const nextReply = screen.getByRole<HTMLInputElement>("textbox", {
		name: /回答|Reply/,
	});
	expect(nextReply.value).toBe("");
	expect(nextReply.readOnly).toBe(false);
});

it("locks all decisions for one approval and isolates late errors from a revised patch", async () => {
	const { invoke, failAnswer } = pauseAnswer();
	const approval = {
		id: "original",
		kind: "approval",
		text: "patch",
		options: ["decline", "accept"],
	};
	const view = render(waitingFor(approval));
	const allow = () =>
		screen.getByRole<HTMLButtonElement>("button", { name: /許可|Allow/ });
	const decline = () =>
		screen.getByRole<HTMLButtonElement>("button", { name: /拒否|Decline/ });
	fireEvent.click(allow());
	fireEvent.click(decline());
	expect(invoke).toHaveBeenCalledExactlyOnceWith(
		"answer",
		"session",
		"original",
		"accept",
	);
	expect(allow().disabled).toBe(true);
	expect(decline().disabled).toBe(true);
	view.rerender(
		waitingFor({ ...approval, id: "revised", text: "updated patch" }),
	);
	await act(async () => failAnswer(new Error("expired")));
	expect(screen.queryByRole("alert")).toBeNull();
	expect(decline().disabled).toBe(false);
	await act(async () => fireEvent.click(decline()));
	expect(invoke).toHaveBeenLastCalledWith(
		"answer",
		"session",
		"revised",
		"decline",
	);
});

it("identifies the selected approval in the visible log and localizes the decision", () => {
	const context = { sid: "session", time: 1 };
	render(
		<ActivityLog
			filter="Tools"
			events={[
				{ ...context, seq: 8, kind: "approval", text: "original patch" },
				{ ...context, seq: 9, kind: "approval", text: "revised patch" },
				{ ...context, seq: 10, kind: "decision", text: "#9 decline" },
			]}
		/>,
	);
	expect(
		screen.getByText("承認依頼 #9").closest("article")?.textContent,
	).toContain("revised patch");
	expect(screen.getByText("#9 拒否")).toBeTruthy();
});
