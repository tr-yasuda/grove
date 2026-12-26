import assert from "node:assert/strict";
import { z } from "zod";
import { updateLinks, type SpecLink } from "../ui/features/quint/links.ts";
import { quint } from "./quintCli.ts";

const file = "specs/QuintIntegration.qnt";
quint("typecheck", file);
const [normal, wrongRemoval, ...lines] = quint(
  "repl",
  "-q",
  "--backend=typescript",
  "-r",
  file + "::QuintIntegration",
  "safe(false)",
  "safe(true)",
  "pairs",
)
  .trim()
  .split(/\r?\n/);
assert.deepEqual([normal, wrongRemoval], ["true", "false"]);
const op = z.int().min(0).max(3);
const bit = z.int().min(0).max(1);
const rows = z
  .array(z.tuple([op, op, bit, bit]))
  .length(16)
  .parse(JSON.parse(lines.join("\n")));
assert.equal(new Set(rows.map((row) => row.slice(0, 2).join(","))).size, 16);
for (const [first, second, impl, test] of rows) {
  const other: SpecLink = { path: "other.ts", role: "test" };
  let links = [other];
  for (const n of [first, second, second]) {
    links = updateLinks(
      links,
      { path: "main.ts", role: n % 2 === 0 ? "implementation" : "test" },
      n >= 2,
    );
  }
  assert.deepEqual(
    links.filter((link) => link.path === "other.ts"),
    [other],
  );
  assert.deepEqual(
    links
      .filter((link) => link.path === "main.ts")
      .map((link) => link.role)
      .sort(),
    [...(impl ? ["implementation"] : []), ...(test ? ["test"] : [])],
  );
}
process.stdout.write("Quint の対応管理 16 ケースと誤った解除の反例を確認\n");
