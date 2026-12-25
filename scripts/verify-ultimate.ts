import { logger } from "../src/platform/logger.ts";
// Compare the catalog with product-info.json from the supported distribution.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";

const file = process.argv[2];
if (!file)
  throw new Error("node scripts/verify-ultimate.ts /path/to/product-info.json");
const catalog = JSON.parse(
  readFileSync(new URL("../docs/ultimate.json", import.meta.url), "utf8"),
);
const bytes = readFileSync(file);
const product = JSON.parse(bytes.toString("utf8"));
for (const field of ["productCode", "version", "buildNumber"]) {
  assert.equal(product[field], catalog[field], field);
}
assert(
  product.launch.some(
    (entry: { os: string; arch: string }) =>
      entry.os === catalog.os && entry.arch === catalog.arch,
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
  .filter((layoutEntry: { kind: string }) => layoutEntry.kind === "plugin")
  .map((plugin: { name: string }) => plugin.name);
assert.deepEqual(
  listed.toSorted(),
  ids.toSorted(),
  "layout と bundledPlugins が不一致",
);
if (
  createHash("sha256").update(bytes).digest("hex") !== catalog.productInfoSha256
) {
  logger.warn(
    "同梱 ID は一致していますが、product-info.json は Linux x64 版の記録と異なります。",
  );
}
logger.info(
  product.productCode +
    "-" +
    product.buildNumber +
    " 同梱 ID 一致 " +
    ids.length +
    " 件",
);
