import assert from "node:assert/strict";
import { z } from "zod";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applyHunk,
  diffHunks,
  partialPaths,
} from "../src/modules/git/partialDiff.ts";
import { matchesRecovery } from "../src/modules/workspace/partial.ts";
import { quint } from "./quintCli.ts";

const file = "specs/Partial.qnt";
quint("typecheck", file);
const [ok, faulty, ...rows] = quint(
  "repl",
  "-q",
  "--backend=typescript",
  "-r",
  file + "::Partial",
  "safe(false)",
  "safe(true)",
  "[edits,undo,emptySides,paths]",
)
  .trim()
  .split(/\r?\n/);
assert.equal(ok, "true");
assert.equal(faulty, "false");
const [edits, undo, emptySides, paths] = z
  .tuple([z.unknown(), z.unknown(), z.unknown(), z.unknown()])
  .parse(JSON.parse(rows.join("\n")));
const flag = z.int().min(0).max(1);
const actions = ["stage", "discard"] as const;
const changes = z
  .array(z.tuple([flag, flag, flag, flag, flag, flag]))
  .length(4)
  .parse(edits);
assert.equal(new Set(changes.map((row) => row.slice(0, 2).join(","))).size, 4);
for (const [action, start, s0, s1, w0, w1] of changes) {
  const span = { start, count: 1 };
  const content = applyHunk(
    actions[action],
    { before: span, after: span, patch: "" },
    "0\n0\n",
    "1\n1\n",
  );
  assert.equal(action === 0 ? content : "0\n0\n", s0 + "\n" + s1 + "\n");
  assert.equal(action === 1 ? content : "1\n1\n", w0 + "\n" + w1 + "\n");
}
const recoveries = z
  .array(z.tuple([flag, z.int().min(0).max(4), flag]))
  .length(10)
  .parse(undo);
assert.equal(
  new Set(recoveries.map((row) => row.slice(0, 2).join(","))).size,
  10,
);
for (const [kind, fault, allowed] of recoveries) {
  const original = {
    index: "staged",
    work: "work",
    head: "head",
    mode: "100644",
    replacement: "replacement",
    action: actions[kind],
  } as const;
  assert.equal(
    matchesRecovery(original, {
      index: fault === 1 ? "changed" : kind === 0 ? "replacement" : "staged",
      work: fault === 2 ? "changed" : kind === 1 ? "replacement" : "work",
      mode: fault === 3 ? "100755" : "100644",
      head: fault === 4 ? "changed" : "head",
    }),
    !!allowed,
  );
}

// Replay Git's actual -0,0 and +0,0 headers, not hand-built ranges.
const count = z.literal([0, 2]);
const boundaries = z
  .array(z.tuple([flag, count, count, count, count]))
  .length(4)
  .parse(emptySides);
assert.equal(
  new Set(boundaries.map((row) => row.slice(0, 2).join(","))).size,
  4,
);
const cwd = mkdtempSync(join(tmpdir(), "grove-partial-spec-"));
try {
  execFileSync("git", ["init", "-q"], { cwd });
  const contents = (n: number) => (n === 0 ? "" : "先頭\r\n末尾");
  const hash = (value: string) =>
    execFileSync("git", ["hash-object", "-w", "--stdin"], {
      cwd,
      input: value,
      encoding: "utf8",
    }).trim();
  const path = "対象 ファイル";
  const stage = (version: number) =>
    execFileSync(
      "git",
      [
        "update-index",
        "--add",
        "--cacheinfo",
        "100644",
        hash(String(version)),
        path,
      ],
      { cwd },
    );
  const selections = z
    .array(z.tuple([flag, flag, flag]))
    .length(4)
    .parse(paths);
  assert.equal(
    new Set(selections.map(([index, work]) => [index, work].join(","))).size,
    4,
  );
  for (const [index, work, selectable] of selections) {
    stage(work);
    const tree = execFileSync("git", ["write-tree"], {
      cwd,
      encoding: "utf8",
    }).trim();
    stage(index);
    assert.deepEqual(await partialPaths(cwd, tree), selectable ? [path] : []);
  }
  for (const [operation, before, after, staged, work] of boundaries) {
    const original = contents(before);
    const edited = contents(after);
    const hunks = await diffHunks(cwd, hash(original), hash(edited));
    assert.equal(hunks.length, 1);
    assert.deepEqual(hunks[0].before, { start: 0, count: before });
    assert.deepEqual(hunks[0].after, { start: 0, count: after });
    const result = applyHunk(actions[operation], hunks[0], original, edited);
    assert.equal(operation === 0 ? result : original, contents(staged));
    assert.equal(operation === 1 ? result : edited, contents(work));
  }
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
