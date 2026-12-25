import { toUSVString } from "node:util";
import assert from "node:assert/strict";
import {
	mkdtemp,
	readFile,
	readdir,
	realpath,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import * as fc from "fast-check";
import { write } from "../src/modules/git/files.ts";
import { propertySettings } from "./properties/settings.ts";

const contents = fc
	.array(
		fc.constantFrom("a", "\n", "\r\n", "名", "🌱", "\uFEFF", "e\u0301", "\t"),
		{ maxLength: 20 },
	)
	.map((parts) => parts.join(""));
const invalid = fc.constantFrom("\0", "\uD800", "\uDC00");
const saveRequest = fc.record({
	basis: fc.constantFrom("original", "current", "stale"),
	replacement: fc.oneof(contents, contents, invalid),
});
const MAX_QUEUED_SAVES = 8;

test(
	"concurrent editor saves follow submission order, preserve exact bytes and drain after rejected requests",
	{ timeout: 30_000 },
	async () => {
		await fc.assert(
			fc.asyncProperty(
				contents,
				fc.array(saveRequest, { minLength: 2, maxLength: MAX_QUEUED_SAVES }),
				async (original, requests) => {
					const directory = await realpath(
						await mkdtemp(join(tmpdir(), "grove-property-")),
					);
					const name = "編集中.ts";
					const file = join(directory, name);
					try {
						await writeFile(file, original);
						let expectedContent = original;
						const submissions = requests.map(({ basis, replacement }) => {
							const expected =
								basis === "current"
									? expectedContent
									: basis === "original"
										? original
										: "not a generated buffer";
							const accepted =
								expected === expectedContent &&
								!replacement.includes("\0") &&
								toUSVString(replacement) === replacement;
							if (accepted) expectedContent = replacement;
							return { expected, replacement, accepted };
						});
						const results = await Promise.allSettled(
							submissions.map(({ expected, replacement }) =>
								write(directory, name, expected, replacement),
							),
						);
						assert.deepEqual(
							results.map((result) => result.status === "fulfilled"),
							submissions.map((request) => request.accepted),
						);
						assert.deepEqual(
							await readFile(file),
							Buffer.from(expectedContent),
						);
						assert.deepEqual(await readdir(directory), [name]);
					} finally {
						await rm(directory, { recursive: true, force: true });
					}
				},
			),
			propertySettings(40),
		);
	},
);
