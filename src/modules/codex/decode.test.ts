import { expect, it } from "vitest";
import { DecodeError, decodeMessage } from "./decode.ts";
import { ServerRequests } from "./requests.ts";

function request(method: string, params: object) {
	return JSON.stringify({
		method,
		id: 0,
		params: { threadId: "thread", turnId: "turn", itemId: "item", ...params },
	});
}
const command = "item/commandExecution/requestApproval";
const permission = "item/permissions/requestApproval";
it("rejects malformed wire input without including the frame or prompt in errors", () => {
	const privateText = "never print me";
	for (const line of [
		`${privateText} broken`,
		"null",
		"[]",
		"{}",
		'{"id":1,"error":{"message":"error"},"result":{}}',
		'{"method":"warning","id":1,"params":{"message":"warning"}}',
		'{"id":1e900,"result":{}}',
		'{"id":2,"result":{"thread":{"id":false}}}',
		'{"id":3,"result":{"turn":{"id":"turn","status":{}}}}',
		'{"method":"item/agentMessage/delta","params":{"delta":[]}}',
		'{"method":"item/fileChange/patchUpdated","params":{"itemId":"item","changes":[{"path":"src"}]}}',
		JSON.stringify({
			method: "item/agentMessage/delta",
			params: { delta: "\ud800" },
		}),
		request(command, {
			command: privateText,
			availableDecisions: "not-accept",
		}),
		request(command, {
			command: privateText,
			availableDecisions: { accept: true },
		}),
		request(permission, { permissions: { network: { enabled: "true" } } }),
		request(permission, { permissions: { futureGrant: true } }),
		request("item/tool/requestUserInput", {
			questions: [
				{ id: "a", question: "first" },
				{ id: "a", question: "second" },
			],
		}),
	]) {
		expect(() => decodeMessage(line)).toThrow(DecodeError);
		expect(() => decodeMessage(line)).not.toThrow(privateText);
	}
});
it("will not silently interpret a session-wide file grant as a single patch", () => {
	const fileRequest = "item/fileChange/requestApproval";
	expect(() =>
		decodeMessage(request(fileRequest, { grantRoot: "/work" })),
	).toThrow(/セッション全体/);
	expect(
		decodeMessage(request(fileRequest, { grantRoot: null })).params?.itemId,
	).toBe("item");
});
it("preserves nullable protocol fields, extra context and explicit decision restrictions", () => {
	const line = request(command, {
		command: null,
		networkApprovalContext: { host: "test.invalid" },
		availableDecisions: ["decline", { applyNetworkPolicyAmendment: {} }],
	});
	const { method, params, id } = decodeMessage(line);
	if (!method || id === undefined || !params) throw Error("Expected request");
	const requests = new ServerRequests(
		(event) => {
			expect(event.text).toContain("test.invalid");
			expect(event.options).toEqual(["decline"]);
		},
		() => {},
		new Map(),
	);
	expect(requests.handle(method, params, id)).toBe(true);
	expect(
		decodeMessage(request(command, { availableDecisions: null })).params
			?.availableDecisions,
	).toBeUndefined();
	expect(
		decodeMessage(
			'{"id":3,"result":{"turn":{"id":"t","status":"inProgress","error":null}}}',
		).result?.turn?.status,
	).toBe("inProgress");
	expect(
		decodeMessage(
			'{"method":"warning","params":{"threadId":null,"message":"cool"}}',
		).params?.message,
	).toBe("cool");
	expect(
		decodeMessage(
			request("item/tool/requestUserInput", {
				questions: [{ id: "q", question: "choose", options: null }],
			}),
		).params?.questions?.[0].options,
	).toBeUndefined();
});
it("keeps the method and id for rejection of unsupported RPCs and ignores opaque notifications", () => {
	expect(decodeMessage(request("future/approval", { command: 1 }))).toEqual({
		method: "future/approval",
		id: 0,
	});
	expect(
		decodeMessage('{"method":"future/notification","params":false}'),
	).toEqual({ method: "future/notification" });
});
it("limits nesting in approval context before rendering it", () => {
	let context: unknown = false;
	for (let depth = 0; depth < 100; depth++) context = [context];
	expect(() => decodeMessage(request(command, { context }))).toThrow(
		DecodeError,
	);
});
it("leaves unrendered tool arguments opaque but bounds displayed patches", () => {
	let nested: unknown = true;
	for (let level = 0; level < 36; level++) nested = [nested];
	const message = (item: object) =>
		JSON.stringify({
			method: "item/started",
			params: { threadId: "t", turnId: "u", item: { id: "i", ...item } },
		});
	const call = decodeMessage(
		message({
			type: "dynamicToolCall",
			tool: "format",
			arguments: nested,
			status: "inProgress",
		}),
	);
	expect(call.params?.item?.tool).toBe("format");
	expect(() =>
		decodeMessage(
			message({
				type: "fileChange",
				changes: [{ path: "a", diff: "x", nested }],
			}),
		),
	).toThrow(DecodeError);
});
