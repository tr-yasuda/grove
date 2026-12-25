import { expect, it } from "vitest";
import { CodexFrames, FrameError } from "./framing.ts";

it("decodes UTF-8, optional CRLF and EOF without changing boundaries at any pair of splits", () => {
	const lines = ["\uFEFF名🌱", "\r", "", "hello", "未完"];
	const bytes = Buffer.from("\uFEFF名🌱\r\n\r\r\n\nhello\n未完");
	const limit = Buffer.byteLength(lines[0]);
	for (let first = 0; first <= bytes.length; first++) {
		for (let second = first; second <= bytes.length; second++) {
			const emitted: string[] = [];
			const reader = new CodexFrames((line) => emitted.push(line), limit);
			reader.push(bytes.subarray(0, first));
			reader.push(bytes.subarray(first, second));
			reader.push(bytes.subarray(second));
			reader.end();
			reader.end();
			expect(emitted).toEqual(lines);
		}
	}
});

it("counts bytes before newline and grants one extra CR only for a real CRLF", () => {
	const accepted: string[] = [];
	const reader = new CodexFrames((line) => accepted.push(line), 3);
	reader.push(Buffer.from("名\r"));
	reader.push(Buffer.from("\n名\r"));
	expect(accepted).toEqual(["名"]);
	expect(() => reader.end()).toThrow(/上限/);
	expect(() => reader.push(Buffer.from("\n"))).toThrow(FrameError);
	const oversized = new CodexFrames(() => {}, 3);
	expect(() => oversized.push(Buffer.from("🌱"))).toThrow(/上限/);
});

it("rejects invalid UTF-8, incomplete tails and later data without emitting a corrupt frame", () => {
	for (const invalid of [
		[0xc0, 0x80],
		[0xed, 0xa0, 0x80],
		[0xf0, 0x9f],
		[0xff],
	]) {
		for (const suffix of ["", "\nvalid\n"]) {
			const emitted: string[] = [];
			const reader = new CodexFrames((line) => emitted.push(line));
			reader.push(Buffer.from("ok\n"));
			for (const byte of invalid) reader.push(Buffer.from([byte]));
			expect(() => {
				reader.push(Buffer.from(suffix));
				reader.end();
			}).toThrow(FrameError);
			reader.end();
			expect(emitted).toEqual(["ok"]);
		}
	}
});

it("owns partial bytes in a reusable input buffer and preserves consumer failures", () => {
	const block = Buffer.alloc(1024, 0x61);
	const emitted: string[] = [];
	const reader = new CodexFrames((line) => {
		if (line === "reject") throw Error("consumer failed");
		emitted.push(line);
	});
	for (let repetition = 0; repetition < 10; repetition++) reader.push(block);
	block.fill(0);
	expect(() => reader.push(Buffer.from("\nreject\nlater\n"))).toThrow(
		"consumer failed",
	);
	reader.end();
	expect(emitted).toEqual(["a".repeat(10 * block.length)]);
});
