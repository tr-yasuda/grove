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
import { fileTextVersion } from "../src/modules/editor/location.ts";
import { jdkCompilerAvailable } from "../test/fixtures/jdkCompiler.ts";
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
assert.deepEqual(
  quintLines(
    model,
    'checkOrder("none", true).seen.size()',
    'checkOrder("none", true).frontier.size()',
    'checkOrder("none", true).failures.size()',
    'checkOrder("uncheckedBundle", true).failures',
    'checkOrder("uncheckedReverseRestore", true).failures',
  ),
  ["752", "0", "0", 'Set("Rename")', 'Set("Restore")'],
);
const caseLabel = z.enum(["normal", "interrupt", "external", "restore"]);
const fileState = z.enum(["unchanged", "applied", "changed", "restored"]);
const scenarios = z
  .array(z.tuple([caseLabel, fileState, fileState]))
  .length(4)
  .parse(JSON.parse(evaluateQuint(model, ["testCases"])));
assert.equal(new Set(scenarios.map(([label]) => label)).size, 4);

const externalizations = z
  .array(
    z.tuple([
      z.enum([
        "bundleFirst",
        "javaFirst",
        "bundleChanged",
        "manualJava",
        "comment",
      ]),
      fileState,
      fileState,
    ]),
  )
  .length(5)
  .parse(JSON.parse(evaluateQuint(model, ["externalizationCases"])));
assert.equal(new Set(externalizations.map(([label]) => label)).size, 5);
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
  if (jdkCompilerAvailable()) {
    for (const [label, expectedBundle, expectedJava] of externalizations) {
      const { id, cwd } = await service.api.create(repo, label);
      const bundle = "src/main/resources/labels.properties";
      const java = "src/main/java/Example.java";
      const properties = "old=before\n";
      const original = [
        "import java.util.ResourceBundle;",
        "import java.lang.System;",
        "class Example {",
        '  private static final ResourceBundle LABELS = ResourceBundle.getBundle("labels");',
        '  void display() { System.out.println("hello"); }',
        "}",
      ].join("\n");
      mkdirSync(join(cwd, "src/main/resources"), { recursive: true });
      mkdirSync(join(cwd, "src/main/java"), { recursive: true });
      writeFileSync(join(cwd, bundle), properties);
      writeFileSync(join(cwd, java), original);
      const start = original.indexOf('"hello"');
      const preview = await service.api.previewJavaExternalization(id, {
        path: java,
        start,
        end: start + '"hello"'.length,
        version: fileTextVersion(original),
        key: "hello",
      });
      assert.equal(preview.status, "ready");
      if (preview.status !== "ready") throw Error("外部化の差分がありません。");
      const { key } = preview;
      const withComment = original + "\n// 外部の追記\n";
      if (label === "bundleChanged" || label === "comment") {
        service.store.db.function("spec_change_bundle", () => {
          if (label === "comment") writeFileSync(join(cwd, java), withComment);
          else writeFileSync(join(cwd, bundle), "external=modified\n");
          return 0;
        });
        service.store.db
          .exec(`CREATE TRIGGER spec_change_bundle AFTER UPDATE OF applied_version
          ON replacement_files WHEN NEW.path='${bundle}' AND NEW.applied_version IS NOT NULL
          BEGIN SELECT spec_change_bundle(); END;`);
      }
      const receipt = await service.api.applyJavaExternalization(id, key);
      assert.equal(receipt.status, "recorded");
      service.store.db.exec("DROP TRIGGER IF EXISTS spec_change_bundle");
      let status = await service.api.textReplacementStatus(id);
      assert.ok(status);
      if (label === "bundleFirst") {
        const backup = status.files[0].backupKey;
        assert.ok(backup);
        await assert.rejects(
          service.api.restoreTextReplacement(id, key, backup),
        );
      } else if (label === "manualJava" || label === "comment") {
        if (label === "manualJava") writeFileSync(join(cwd, java), original);
        status = await service.api.textReplacementStatus(id);
        const restore = status?.files[0].restoreKey;
        assert.ok(restore);
        status = await service.api.restoreTextReplacement(id, key, restore);
      } else if (label === "javaFirst") {
        for (const index of [1, 0]) {
          const restore: string | undefined = status.files[index].restoreKey;
          assert.ok(restore);
          status = await service.api.restoreTextReplacement(id, key, restore);
        }
      }
      assert.deepEqual(
        status.files.map(({ path, state }) => [path, state]),
        [
          [bundle, expectedBundle],
          [java, expectedJava],
        ],
      );
      assert.equal(
        readFileSync(join(cwd, bundle), "utf8"),
        expectedBundle === "applied"
          ? properties + "hello=hello\n"
          : expectedBundle === "changed"
            ? "external=modified\n"
            : properties,
      );
      assert.equal(
        readFileSync(join(cwd, java), "utf8"),
        expectedJava === "applied"
          ? original.replace('"hello"', 'LABELS.getString("hello").intern()')
          : label === "comment"
            ? withComment
            : original,
      );
    }
    logger.info(
      "Java の外部化の752状態をQuintで検査し、5シナリオを実JDK・Git・SQLiteで再生",
    );
  } else {
    if (process.env.GITHUB_ACTIONS === "true")
      throw Error("JDK 17 以降が必要です。");
    logger.info(
      "JDK 17 以降が見つからないため、Java の外部化を実装に再生できません。",
    );
  }
  logger.info(
    "本文置換の416状態をQuintで検査し、4シナリオを実Git・SQLite・再起動で再生",
  );
} finally {
  await service.shutdown();
  service.store.db.close();
  rmSync(scratch, { recursive: true, force: true });
}
