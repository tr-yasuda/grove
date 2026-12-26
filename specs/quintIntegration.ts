import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { snapshot, withSnapshot, write } from "../src/git.ts";
import { LocalJob } from "../src/modules/build/LocalJob.ts";
import { quintJobs } from "../src/modules/build/quint.ts";
import { withWorktreeLock } from "../src/modules/git/serialize.ts";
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

const cwd = mkdtempSync(join(tmpdir(), "grove-quint-spec-"));
try {
  const path = "Counter.qnt";
  const filePath = join(cwd, path);
  const source = "module Counter {}";
  writeFileSync(filePath, source);
  execFileSync("git", ["init", "-q"], { cwd });
  execFileSync("git", ["add", path], { cwd });
  const [check] = await quintJobs(cwd, path, "safe");
  const commands = ["sameVersion(false)", "sameVersion(true)"];
  const expected = ["true", "false"];
  const original = await snapshot(cwd);
  const empty = execFileSync("git", ["mktree"], {
    cwd,
    input: "",
    encoding: "utf8",
  }).trim();
  for (const present of [true, false])
    for (const same of [false, true]) {
      writeFileSync(filePath, same ? source : source + "\n");
      const [selected] = await quintJobs(cwd, path, "safe");
      const task = new LocalJob(cwd, selected.key, () =>
        assert.fail("照合時に起動しました"),
      );
      const accepted = await task
        .prepareQuintUnderLock(present ? original : empty)
        .then(
          () => true,
          (error: unknown) => {
            assert.match(String(error), /実行前の版/);
            return false;
          },
        );
      commands.push(`recorded(${present},${same})`);
      expected.push(String(accepted));
    }
  commands.push("ordered(false)", "ordered(true)");
  expected.push("true", "false");
  for (const saveFirst of [true, false]) {
    writeFileSync(filePath, source);
    const save = () => write(cwd, path, source, source + "\n");
    const lookup = () =>
      withWorktreeLock(cwd, () => quintJobs(cwd, path, "safe"));
    const earlier = saveFirst ? save() : undefined;
    const [checks] = await Promise.all([lookup(), earlier ?? save()]);
    commands.push(`updatedKey(${saveFirst},false)`);
    expected.push(String(checks[0].key !== check.key));
  }
  for (const earlier of [true, false])
    for (const unlocked of [true, false]) {
      writeFileSync(filePath, source);
      const save = () => write(cwd, path, source, source + "\n");
      if (earlier) await save();
      let pending: Promise<void> | undefined;
      let observed = 0;
      const stop = Error("起動直前");
      const job = new LocalJob(cwd, check.key, () => {
        observed = readFileSync(filePath, "utf8") === source ? 1 : 2;
        throw stop;
      });
      const run = async (before: string) => {
        const start = await job.prepareQuintUnderLock(before);
        pending = save();
        if (unlocked) await pending;
        await start();
      };
      try {
        if (unlocked) {
          await run(await snapshot(cwd));
        } else await withSnapshot(cwd, undefined, run);
        assert.fail("起動前の検査を通過しました");
      } catch (error) {
        if (error !== stop) assert.match(String(error), /変わりました/);
      }
      await pending;
      assert.equal(readFileSync(filePath, "utf8"), source + "\n");
      commands.push(`launch(${earlier},${unlocked})`);
      expected.push(String(observed));
    }
  const output = quint(
    "repl",
    "-q",
    "--backend=typescript",
    "-r",
    file + "::QuintIntegration",
    ...commands,
  );
  assert.deepEqual(output.trim().split(/\r?\n/), expected);
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
