import { afterAll, afterEach, expect, it, vi } from "vitest";
import { Service } from "../service.ts";
import { dispatchDesktopRequest } from "./desktopRequests.ts";

const invalidPath = "作業ツリー内の相対パスを指定してください。";
const invalidRevision = "Git オブジェクト ID は省略せずに指定してください。";
const sessionId = "test-session";
const comment = {
	path: "src/hello.ts",
	oldPath: "src/hello.ts",
	base: "0".repeat(40),
	target: "a".repeat(64),
	side: "new",
	start: 1,
	end: 1,
	code: "const hello = true;",
	text: "挨拶を変更",
};

const service = new Service(":memory:", () => {});
const handlers = {
	...service.api,
	setDialogLanguage: vi.fn(),
	choose: vi.fn(async () => undefined),
	terminalDrained: vi.fn(),
	input: vi.fn(),
	terminal: vi.fn(async () => {}),
};

afterAll(() => service.store.db.close());

afterEach(() => {
	vi.restoreAllMocks();
});

it("rejects non-string keys, inherited methods and unexpected operations before dispatch", () => {
	const list = vi.spyOn(handlers, "list");
	for (const operation of [
		["list"],
		{ toString: () => "list" },
		"__proto__",
		"constructor",
		"unknown",
		undefined,
	])
		expect(() => dispatchDesktopRequest(handlers, operation, [])).toThrow(
			"無効なリクエスト",
		);
	expect(list).not.toHaveBeenCalled();
});

it("checks the full set of desktop handlers before executing any of them", () => {
	const invalidRequests = {
		setDialogLanguage: ["unknown"],
		choose: [false],
		list: [""],
		pendingSessions: [1],
		recoverSession: [false],
		forgetPendingSession: [],
		create: ["", "empty path"],
		rename: [sessionId, null],
		archive: [sessionId, "false"],
		detail: [sessionId, Number.NaN],
		history: [-1],
		run: [sessionId, "private prompt", [1]],
		retryOutcome: [],
		interrupt: [sessionId, true],
		answer: [sessionId, "approval", { allow: true }],
		note: [sessionId, { ...comment, start: 0 }],
		discard: [sessionId],
		diagnose: [new Uint8Array()],
		read: [sessionId, "../secret"],
		write: [sessionId, "file", "original", null],
		indentation: [sessionId, ".git/index"],
		image: [sessionId, false],
		bytecode: [sessionId, []],
		jobs: [""],
		inspect: [null],
		branch: [sessionId, undefined],
		changes: [sessionId, "HEAD", comment.target],
		diff: [sessionId, comment.base, comment.target, "file", false],
		terminal: [sessionId, 80, 24, "false"],
		terminalDrained: [sessionId, "wrong"],
		input: [sessionId, 0],
	} satisfies Record<keyof typeof handlers, unknown[]>;
	const specificErrors: Partial<Record<keyof typeof handlers, string>> = {
		read: invalidPath,
		indentation: invalidPath,
		changes: invalidRevision,
	};
	for (const operation of Object.keys(
		invalidRequests,
	) as (keyof typeof handlers)[]) {
		const invoke = vi.spyOn(handlers, operation);
		expect(
			() =>
				dispatchDesktopRequest(handlers, operation, invalidRequests[operation]),
			operation,
		).toThrow(specificErrors[operation] ?? `引数が不正です（${operation}）。`);
		expect(invoke, operation).not.toHaveBeenCalled();
	}
});

it("preserves omitted arguments and explicit holes, and never echoes private input in validation errors", () => {
	const run = vi.spyOn(handlers, "run").mockImplementation(() => {});
	dispatchDesktopRequest(handlers, "run", [sessionId, "prompt"]);
	dispatchDesktopRequest(handlers, "run", [
		sessionId,
		"",
		["note"],
		undefined,
		["consent"],
	]);
	expect(run.mock.calls).toEqual([
		[sessionId, "prompt"],
		[sessionId, "", ["note"], undefined, ["consent"]],
	]);
	expect(() =>
		dispatchDesktopRequest(handlers, "run", [
			sessionId,
			"private prompt",
			[],
			null,
		]),
	).toThrow(/^引数が不正です（run）。$/);
	expect(run).toHaveBeenCalledTimes(2);
	expect(dispatchDesktopRequest(handlers, "history", [])).toEqual([]);
	expect(dispatchDesktopRequest(handlers, "history", [0])).toEqual([]);
});

it("rejects forged review fields and inverted anchors while supporting both Git object formats", () => {
	const note = vi.spyOn(handlers, "note").mockImplementation(() => {});
	const invalidNote = "引数が不正です（note）。";
	for (const [invalid, expectedError] of [
		[{ ...comment, sent: true }, invalidNote],
		[{ ...comment, start: 2, end: 1 }, invalidNote],
		[{ ...comment, side: "other" }, invalidNote],
		[{ ...comment, oldPath: "../foreign" }, invalidPath],
		[{ ...comment, target: "HEAD" }, invalidRevision],
	] as const)
		expect(() =>
			dispatchDesktopRequest(handlers, "note", [sessionId, invalid]),
		).toThrow(expectedError);
	expect(note).not.toHaveBeenCalled();
	dispatchDesktopRequest(handlers, "note", [sessionId, comment]);
	expect(note).toHaveBeenCalledExactlyOnceWith(sessionId, comment);
});
