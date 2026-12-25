import { logger } from "../src/platform/logger.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { rank } from "../ui/features/search/search.ts";
test("fuzzy search preserves identity and ranks exact file names first", () => {
	const rows = [
		"src/shared/maps.ts",
		"src/Maps.ts",
		"Maps.ts",
		"máp.ts",
		"src/地図.ts",
	].map((label) => ({ label, type: "File" }));
	assert.equal(rank(rows, "maps.ts")[0], rows[2]);
	assert.equal(rank(rows, "地図")[0], rows[4]);
	assert.deepEqual(rank(rows, "zzzy"), []);
});
test("100k paths return a bounded result set", () => {
	const paths = Array.from({ length: 100000 }, (_, i) => ({
		label: `packages/module-${i}/index.ts`,
		type: "File",
	}));
	const t = performance.now();
	assert.equal(rank(paths, "idx").length, 60);
	logger.info("100k broad fuzzy query (ms)", Math.round(performance.now() - t));
	assert.equal(rank(paths, "99999idx")[0], paths[99999]);
});
