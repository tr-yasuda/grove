import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { logger } from "../src/platform/logger.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "../test/fixtures/gitIdentity.ts";
import { evaluateQuint, quintLines, typecheckQuint } from "./quintCli.ts";

const spec = "specs/ProjectReplace.qnt";
const model = `${spec}::ProjectReplace`;
typecheckQuint(spec);
const checks = quintLines(
  model,
  'summary("none")',
  'check("uncheckedSubmit").failures',
  'check("noJournal").failures',
  'check("uncheckedRename").failures',
  'check("uncheckedRestore").failures',
  'check("discardPrior").failures',
);
assert.deepEqual(checks, [
  "[416, 2055, 14, 0, 0]",
  'Set("Submit")',
  'Set("Journal")',
  'Set("Rename")',
  'Set("Restore")',
  'Set("Prior")',
]);
const caseLabel = z.enum(["normal", "interrupt", "external", "restore"]);
const fileState = z.enum(["unchanged", "applied", "changed", "restored"]);
const scenarios = z
  .array(z.tuple([caseLabel, fileState, fileState]))
  .length(4)
  .parse(JSON.parse(evaluateQuint(model, ["testCases"])));
assert.equal(new Set(scenarios.map(([label]) => label)).size, 4);

const scratch = mkdtempSync(join(tmpdir(), "grove-replacement-spec-"));
const repo = join(scratch, "repo");
const profile = join(scratch, "profile.sqlite");
process.env.ADE_WORKTREES = join(scratch, "worktrees");
let service = new Service(profile, () => {});
try {
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  writeFileSync(join(repo, "base.txt"), "base\n");
  git("add", "--", "base.txt");
  git(...testGitIdentity, "commit", "-qm", "base");
  for (const [label, expectedA, expectedB] of scenarios) {
    const { id, cwd } = await service.api.create(repo, label);
    const fileA = join(cwd, "a.txt");
    const fileB = join(cwd, "b.txt");
    writeFileSync(fileA, "before\n");
    writeFileSync(fileB, "before\n");
    const { matches } = await service.api.searchText(id, "before");
    const { key } = await service.api.previewTextReplacement(id, {
      query: "before",
      replacement: "after",
      rows: matches.map(({ path, line, version, identity }) => ({
        path,
        line,
        version,
        identity,
      })),
    });
    if (label === "interrupt") {
      service.store.db
        .exec(`CREATE TRIGGER spec_interrupt BEFORE UPDATE OF applied
        ON replacement_files WHEN NEW.path='b.txt'
        BEGIN SELECT RAISE(ABORT, 'simulated interruption'); END;`);
    }
    if (label === "external" || label === "restore") {
      service.store.db.function("spec_external_edit", () => {
        writeFileSync(fileB, "external\n");
        return 0;
      });
      service.store.db
        .exec(`CREATE TRIGGER spec_external AFTER UPDATE OF applied
        ON replacement_files WHEN NEW.path='a.txt' AND NEW.applied IS NOT NULL
        BEGIN SELECT spec_external_edit(); END;`);
    }
    await service.api.applyTextReplacement(id, key);
    service.store.db.exec(
      "DROP TRIGGER IF EXISTS spec_interrupt; DROP TRIGGER IF EXISTS spec_external",
    );
    await service.shutdown();
    service.store.db.close();
    service = new Service(profile, () => {});
    let result = await service.api.textReplacementStatus(id);
    if (label === "restore") {
      const restore = result?.files[0].restoreKey;
      assert.ok(restore);
      result = await service.api.restoreTextReplacement(id, key, restore);
    }
    assert.deepEqual(
      result?.files.map(({ path, state }) => [path, state]),
      [
        ["a.txt", expectedA],
        ["b.txt", expectedB],
      ],
      label,
    );
    const content = {
      unchanged: "before\n",
      applied: "after\n",
      changed: "external\n",
      restored: "before\n",
    };
    assert.equal(readFileSync(fileA, "utf8"), content[expectedA], label);
    assert.equal(readFileSync(fileB, "utf8"), content[expectedB], label);
  }
  logger.info(
    "本文置換の416状態をQuintで検査し、4シナリオを実Git・SQLite・再起動で再生",
  );
} finally {
  await service.shutdown();
  service.store.db.close();
  rmSync(scratch, { recursive: true, force: true });
}
