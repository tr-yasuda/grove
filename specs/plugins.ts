import { quint } from "./quintCli.ts";
import assert from "node:assert/strict";
import {
  install,
  enabled,
  toggle,
  type Installed,
} from "../ui/features/plugins/installation.ts";
import { manifest } from "../ui/features/plugins/sdk/manifest.ts";
import example from "../ui/features/plugins/sdk/example.grove.json" with { type: "json" };
const file = "specs/Plugins.qnt";
quint(
  "run",
  file,
  "--backend=typescript",
  "--invariant=safe",
  "--max-steps=30",
  "--max-samples=100",
  "--seed=42",
  "--verbosity=1",
);
const first = manifest.parse(example);
const second = { ...first, version: "2.0.0" };
const initial = install(first);
const updated = install(second, initial);
const restored = install(first, updated);
function state(entry?: Installed) {
  return entry
    ? `{ a: ${enabled(entry, "A")}, b: ${enabled(entry, "B")}, previous: ${entry.previous?.version.split(".")[0] ?? 0}, version: ${entry.plugin.version.split(".")[0]} }`
    : "{ a: false, b: false, previous: 0, version: 0 }";
}
const cases = [
  undefined,
  initial,
  toggle(initial, "A"),
  updated,
  toggle(updated, "A"),
  restored,
  toggle(restored, "A"),
].flatMap((entry) => {
  const results = [
    entry ?? install(first),
    entry && install(second, entry),
    entry && toggle(entry, "A"),
    entry?.previous ? install(entry.previous, entry) : entry,
    undefined,
    entry,
  ];
  return results.map((result, index) => ({
    expr: `advance(${state(entry)},${index})`,
    actual: state(result),
  }));
});
const outputs = quint(
  "repl",
  "-q",
  "--backend=typescript",
  "-r",
  file + "::Plugins",
  ...cases.map((c) => c.expr),
)
  .trim()
  .split(/\r?\n/);
assert.equal(outputs.length, 42);
for (const [index, c] of cases.entries())
  assert.equal(c.actual, outputs[index], c.expr);
