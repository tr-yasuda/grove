import assert from "node:assert/strict";
import { quint } from "./quintCli.ts";
import { canMerge } from "../src/modules/github/policy.ts";
const spec = "specs/Github.qnt";
quint("typecheck", spec);
const masks = Array.from({ length: 16 }, (_, index) => index);
const outputs = quint(
  "repl",
  "-q",
  "--backend=typescript",
  "-r",
  spec + "::Github",
  ...masks.map((mask) => "allowed(" + mask + ")"),
)
  .trim()
  .split(/\r?\n/);
assert.deepEqual(
  outputs,
  masks.map((mask) =>
    String(canMerge(!!(mask & 1), !!(mask & 2), !!(mask & 4), !!(mask & 8))),
  ),
);
