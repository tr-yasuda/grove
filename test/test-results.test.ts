import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { test, vi } from "vitest";
import * as gitFacade from "../src/git.ts";
import * as gitCli from "../src/modules/git/cli.ts";
import { decodeJobResult } from "../src/modules/build/jobResult.ts";
import { Service } from "../src/service.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { vitestSource, writeVitestJob } from "./fixtures/vitestJob.ts";

test.for([
  {
    description:
      "Vitest の失敗名を保存し、実行後に編集しても実行前のテスト宣言を読める",
    mode: "retrySave",
  },
  {
    description:
      "事後チェックポイントの待機中に失敗を確定し、実行中に変わったファイルの行を開かない",
    mode: "checkpointPending",
    driver: "testclean",
  },
  {
    description: "未指定と同じ名前の Git フィルターでも変換済みの行を開かない",
    mode: "checkpointPending",
    driver: "unspecified",
  },
  {
    description: "解除と同じ名前の Git フィルターでも変換済みの行を開かない",
    mode: "checkpointPending",
    driver: "unset",
  },
  {
    description:
      "Git で実行前後を照合できないときも Vitest の失敗名と終了状態を保存する",
    mode: "compareUnavailable",
  },
  {
    description: "上限を超える Vitest レポートが通常の失敗ログを押し出さない",
    mode: "largeReport",
  },
])(
  "$description",
  {
    timeout: 30_000,
    skip: process.platform === "win32",
  },
  async ({ mode, driver }, { onTestFinished }) => {
    const root = mkdtempSync(join(tmpdir(), "grove-test-results-"));
    const repo = join(root, "repo");
    const profile = join(root, "state.sqlite");
    vi.stubEnv("ADE_WORKTREES", join(root, "trees"));
    let service = new Service(profile, () => {});
    const resumeCheckpoint = deferred<void>();
    onTestFinished(async () => {
      resumeCheckpoint.resolve();
      try {
        await service.shutdown();
      } finally {
        service.store.db.close();
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
        rmSync(root, { recursive: true, force: true });
      }
    });
    mkdirSync(repo);
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
    git("init", "-q");
    const modified =
      mode === "checkpointPending" || mode === "compareUnavailable";
    const testFile = modified ? "invoice[west].test.ts" : "invoice.test.ts";
    writeVitestJob(repo, modified ? "node shift.cjs" : undefined);
    const longNameStart = "請求 / Invoice 送信 / sends invoice ".padEnd(
      120,
      "あ",
    );
    const longNameEnd = "bill review complete".padStart(120, "z");
    const source =
      mode === "retrySave"
        ? vitestSource.replace(
            "送信 / sends invoice",
            longNameStart.slice("請求 / Invoice ".length) +
              "hidden middle" +
              longNameEnd,
          )
        : vitestSource;
    const shifted = "// shifted\n".repeat(3) + source;
    if (mode === "retrySave") {
      writeFileSync(join(repo, testFile), source);
      writeFileSync(
        join(repo, "setup.mjs"),
        'export default () => { process.stdout.write("setup without newline"); };',
      );
      writeFileSync(
        join(repo, "vitest.config.mjs"),
        `export default { test: { globals: true, globalSetup: "./setup.mjs", reporters: [["json", { stdout: true }]], includeTaskLocation: true } };`,
      );
    }
    if (modified) {
      renameSync(join(repo, "invoice.test.ts"), join(repo, testFile));
      writeFileSync(
        join(repo, "stable.test.ts"),
        'test("Stable test", () => { expect(true).toBe(false); });\n',
      );
      const names = [[testFile, shifted]];
      if (mode === "checkpointPending") {
        const filtered =
          'test("Filtered test", () => { expect(true).toBe(false); });\n';
        writeFileSync(
          join(repo, ".gitattributes"),
          Buffer.from(
            `filtered.test.ts filter=${driver}\nstable.test.ts custom=\xff\n`,
            "latin1",
          ),
        );
        writeFileSync(join(repo, "filtered.test.ts"), filtered);
        git("config", `filter.${driver}.clean`, "sed '/^.. SHIFTER/d'");
        names.push(["filtered.test.ts", "// SHIFTER\n".repeat(2) + filtered]);
      }
      writeFileSync(
        join(repo, "shift.cjs"),
        `for (const [path, content] of ${JSON.stringify(names)}) require("node:fs").writeFileSync(path, content);`,
      );
    }
    if (mode === "largeReport") {
      writeFileSync(
        join(repo, "many.test.ts"),
        `for (let index = 0; index < 4_000; index++) test("success " + index + "x".repeat(100), () => {});`,
      );
      writeFileSync(
        join(repo, "vitest.config.mjs"),
        `export default { test: { globals: true, reporters: ["default", ["json", { stdout: true }]], includeTaskLocation: true } };`,
      );
    }
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "base");
    const { id, cwd } = await service.api.create(repo, "Invoice");
    const job = (await service.api.jobs(id)).find(
      ({ command }) => command === "make test",
    );
    assert.ok(job);
    const before = (await service.api.inspect(id)).rev;
    let checkpointStarted = false;
    if (mode === "checkpointPending") {
      const snapshot = gitFacade.snapshot;
      let snapshots = 0;
      vi.spyOn(gitFacade, "snapshot").mockImplementation(async (...args) => {
        if (++snapshots === 2) {
          checkpointStarted = true;
          await resumeCheckpoint.promise;
        }
        return snapshot(...args);
      });
    }
    if (mode === "compareUnavailable") {
      const realGit = gitCli.git;
      vi.spyOn(gitCli, "git").mockImplementation(async (...args) => {
        if (args[1].includes("diff") && args[1].includes("--name-only"))
          throw Error("Git could not compare the test file");
        return realGit(...args);
      });
    }
    if (mode === "retrySave") {
      service.store.db
        .exec(`CREATE TEMP TRIGGER block_result BEFORE INSERT ON events
        WHEN NEW.kind = 'jobResult' BEGIN SELECT RAISE(ABORT, 'task evidence blocked'); END;`);
    }
    service.api.run(id, "", [], job.key);
    if (mode === "checkpointPending") {
      await vi.waitFor(() => assert.ok(checkpointStarted), { timeout: 15_000 });
      const observer = new DatabaseSync(profile, { readOnly: true });
      try {
        const persisted = observer
          .prepare("SELECT text FROM events WHERE sid=? AND kind='jobResult'")
          .get(id)?.text;
        assert.equal(
          observer.prepare("SELECT state FROM sessions WHERE id=?").get(id)
            ?.state,
          "failed",
        );
        const result =
          typeof persisted === "string" && decodeJobResult(persisted);
        assert.ok(result && result.testRunId);
        assert.deepEqual(
          await service.api.testSource(id, result.testRunId, before, testFile),
          { unavailable: "unchecked" },
        );
      } finally {
        observer.close();
      }
      service.api.interrupt(id);
      resumeCheckpoint.resolve();
    }
    await vi.waitFor(() => assert.equal(service.tasks.has(id), false), {
      timeout: 15_000,
    });
    if (modified) assert.equal(await service.api.read(id, testFile), shifted);
    writeFileSync(join(cwd, testFile), "// Edited after the test run\n");
    if (mode === "retrySave") {
      assert.equal(service.api.detail(id).pendingOutcome, true);
      assert.equal(
        service.api.detail(id).events.some(({ jobResult }) => jobResult),
        false,
      );
      service.store.db.exec("DROP TRIGGER block_result");
      service.api.retryOutcome(id);
      assert.ok(!service.api.detail(id).pendingOutcome);
    }
    await service.shutdown();
    service.store.db.close();
    service = new Service(profile, () => {});

    const { events } = service.api.detail(id);
    const results = events.flatMap(({ jobResult }) =>
      jobResult ? [jobResult] : [],
    );
    assert.equal(events.filter(({ kind }) => kind === "command").length, 1);
    assert.equal(results.length, 1);
    const [result] = results;
    assert.equal(result.state, "failed");
    assert.equal(result.revision, before);
    if (mode === "largeReport") {
      assert.deepEqual(result.testFailures, { incomplete: true, entries: [] });
      const output = events
        .filter(({ kind }) => kind === "output")
        .map(({ text }) => text)
        .join("");
      assert.match(output, /sends invoice/);
      assert.equal(
        /numTotalTestSuites|x{20}/.test(output),
        false,
        "JSON was written to normal output",
      );
      return;
    }
    const report = result.testFailures;
    assert.equal(
      report?.total,
      mode === "checkpointPending" ? 4 : modified ? 3 : 2,
    );
    assert.ok(report);
    assert.equal(report.entries.length, report.total);
    const names = new Map(
      report.entries.map((failure) => [failure.name, failure]),
    );
    const sendsInvoice =
      mode === "retrySave"
        ? longNameStart
        : "請求 / Invoice 送信 / sends invoice";
    assert.deepEqual(names.get(sendsInvoice), {
      name: sendsInvoice,
      ...(mode === "retrySave" && { nameEnding: longNameEnd }),
      location: { path: testFile, line: modified ? 5 : 2 },
    });
    assert.deepEqual(names.get("請求 / Invoice 保留 / returns pending"), {
      name: "請求 / Invoice 保留 / returns pending",
      location: { path: testFile, line: modified ? 8 : 5 },
    });
    assert.ok(result.testRunId);
    assert.deepEqual(
      await service.api.testSource(id, result.testRunId, before, testFile),
      modified
        ? {
            unavailable:
              mode === "compareUnavailable" ? "unchecked" : "changed",
          }
        : { exists: true, text: source },
    );
    if (modified) {
      assert.deepEqual(
        await service.api.testSource(
          id,
          result.testRunId,
          before,
          "stable.test.ts",
        ),
        mode === "compareUnavailable"
          ? { unavailable: "unchecked" }
          : {
              exists: true,
              text: 'test("Stable test", () => { expect(true).toBe(false); });\n',
            },
      );
    }
    if (mode === "checkpointPending") {
      assert.deepEqual(names.get("Filtered test"), {
        name: "Filtered test",
        location: { path: "filtered.test.ts", line: 3 },
      });
      assert.deepEqual(
        await service.api.testSource(
          id,
          result.testRunId,
          before,
          "filtered.test.ts",
        ),
        { unavailable: "filtered" },
      );
    }
    if (mode === "retrySave") {
      const original = git("rev-parse", `${before}:${testFile}`)
        .toString()
        .trim();
      const replacement = git("hash-object", "-w", join(cwd, testFile))
        .toString()
        .trim();
      git("replace", original, replacement);
      assert.deepEqual(
        await service.api.testSource(id, result.testRunId, before, testFile),
        { exists: true, text: source },
      );
      vi.spyOn(gitCli, "git").mockRejectedValueOnce(Error("check-attr failed"));
      assert.deepEqual(
        await service.api.testSource(id, result.testRunId, before, testFile),
        { unavailable: "unchecked" },
      );
      const output = events
        .filter(({ kind }) => kind === "output")
        .map(({ text }) => text)
        .join("");
      assert.match(output, /setup without newline/);
      assert.equal(output.includes("numTotalTestSuites"), false);
    }
  },
);
