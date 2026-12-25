// Compare the catalog with product-info.json from the supported distribution.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";

const file = process.argv[2];
if (!file)
	throw new Error("node docs/verify-ultimate.mjs /path/to/product-info.json");
const catalog = JSON.parse(
	readFileSync(new URL("./ultimate.json", import.meta.url), "utf8"),
);
const bytes = readFileSync(file);
const product = JSON.parse(bytes);
for (const field of ["productCode", "version", "buildNumber"]) {
	assert.equal(product[field], catalog[field], field);
}
assert(
	product.launch.some(
		(entry) => entry.os === catalog.os && entry.arch === catalog.arch,
	),
	"OS / arch",
);
const ids = product.bundledPlugins;
assert.equal(new Set(ids).size, ids.length, "重複した同梱 ID");
assert.deepEqual(
	ids.toSorted(),
	catalog.bundledPlugins.toSorted(),
	"同梱 ID の差分",
);
const listed = product.layout
	.filter((item) => item.kind === "plugin")
	.map((item) => item.name);
assert.deepEqual(
	listed.toSorted(),
	ids.toSorted(),
	"layout と bundledPlugins が不一致",
);
if (
	createHash("sha256").update(bytes).digest("hex") !== catalog.productInfoSha256
) {
	console.warn(
		"同梱 ID は一致していますが、product-info.json は Linux x64 版の記録と異なります。",
	);
}
console.log(
	product.productCode +
		"-" +
		product.buildNumber +
		" 同梱 ID 一致 " +
		ids.length +
		" 件",
);
