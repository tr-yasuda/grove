import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { logger } from "../src/platform/logger.ts";
import { Service } from "../src/service.ts";

const anchorCase = z.tuple([
  z.enum(["old", "new"]),
  z.enum(["old", "same"]),
  z.enum(["exact", "deleted", "unrelated", "raced"]),
  z.enum(["fixed", "moved"]),
  z.enum(["sent", "rejected"]),
  z.enum(["0", "2"]),
  z.enum(["", "pinned"]),
]);
const startTurn = z.object({
  method: z.literal("turn/start"),
  params: z.object({
    input: z.tuple([z.object({ type: z.literal("text"), text: z.string() })]),
  }),
});
const reviewedFile = "台帳.txt";
const targetText = "same\nsame";
const dispatchTimeoutMs = 15_000;

function git(cwd: string, ...args: string[]) {
  return execFileSync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.org",
      "-c",
      "commit.gpgSign=false",
      ...args,
    ],
    { cwd, encoding: "utf8" },
  ).trim();
}

export async function replayReviewAnchors(data: unknown) {
  // 2側×2抜粋×3ツリー×2ブランチ、さらに事前検査を通過した4件の送信直前競合。
  const scenarios = z.array(anchorCase).length(28).parse(data);
  assert.equal(
    new Set(scenarios.map((scenario) => JSON.stringify(scenario.slice(0, 4))))
      .size,
    scenarios.length,
  );
  const scratch = mkdtempSync(join(tmpdir(), "grove-anchors-"));
  const savedEnvironment = {
    PATH: process.env.PATH,
    ADE_WORKTREES: process.env.ADE_WORKTREES,
    GROVE_REVIEW_TEST_LOG: process.env.GROVE_REVIEW_TEST_LOG,
    GROVE_REVIEW_SCENARIO: process.env.GROVE_REVIEW_SCENARIO,
  };
  const repo = join(scratch, "project"),
    log = join(scratch, "requests");
  const service = new Service(join(scratch, "review.sqlite"), () => {});
  try {
    symlinkSync(
      join(import.meta.dirname, "fixtures", "review.ts"),
      join(scratch, "codex"),
    );
    process.env.PATH = scratch + delimiter + savedEnvironment.PATH;
    process.env.ADE_WORKTREES = join(scratch, "trees");
    process.env.GROVE_REVIEW_TEST_LOG = log;
    mkdirSync(repo);
    git(repo, "init", "-q");
    writeFileSync(join(repo, reviewedFile), "same\nold");
    git(repo, "add", reviewedFile);
    git(repo, "commit", "-qm", "base");
    const { id, cwd, base } = await service.api.create(repo, "同文のレビュー");
    const file = join(cwd, reviewedFile),
      race = join(cwd, "race.txt");
    writeFileSync(file, targetText);
    const target = (await service.api.inspect(id)).rev;
    // 指摘を保存してからブランチを進める。作業ツリーは元の版に戻せるが、
    // 送信された比較元は常に最初のコミットでなければならない。
    for (const branch of ["fixed", "moved"] as const) {
      const drafts = scenarios
        .filter((scenario) => scenario[3] === branch)
        .map((scenario) => {
          const [side, code] = scenario;
          const note = {
            base,
            target,
            side,
            code,
            path: reviewedFile,
            oldPath: reviewedFile,
            start: 2,
            end: 2,
            text: "金額を確認",
          };
          service.api.note(id, note);
          const saved = service.store.notes(id).at(-1);
          assert(saved);
          return { scenario, note, noteId: saved.id };
        });
      if (branch === "moved") {
        writeFileSync(file, "same\nbranch");
        git(cwd, "add", reviewedFile);
        git(cwd, "commit", "-qm", "branch");
        assert.notEqual(git(cwd, "rev-parse", "HEAD"), base);
      }
      for (const { scenario, note, noteId } of drafts) {
        const [, , tree, , decision, sentLine, sentBase] = scenario;
        const label = scenario.join("/");
        writeFileSync(file, tree === "deleted" ? "same" : targetText);
        rmSync(race, { force: true });
        if (tree === "unrelated") writeFileSync(race, "other");
        process.env.GROVE_REVIEW_SCENARIO =
          tree === "raced" ? "edit" : "anchor";
        writeFileSync(log, "");
        service.api.run(id, "", [noteId]);
        const deadline = Date.now() + dispatchTimeoutMs;
        while (service.tasks.has(id)) {
          assert(Date.now() < deadline, label);
          await sleep(10);
        }
        const request = readFileSync(log, "utf8").trim();
        const result = service.store
          .notes(id)
          .find((saved) => saved.id === noteId);
        assert.equal(
          result?.delivery,
          decision === "sent" ? "sent" : "draft",
          label,
        );
        if (decision === "sent") {
          const payload = startTurn.parse(JSON.parse(request)).params.input[0]
            .text;
          assert.equal(sentBase, "pinned", label);
          assert.equal(sentLine, "2", label);
          assert.deepEqual(
            JSON.parse(payload.split("\n").at(-1) ?? ""),
            [note],
            label,
          );
        } else {
          assert.equal(request, "", label);
          assert.equal(service.store.get(id).state, "failed", label);
          assert.equal(sentBase, "", label);
          assert.equal(sentLine, "0", label);
          const error = service.store.events(id).at(-1);
          assert.equal(error?.kind, "error", label);
          assert.match(
            error.text,
            tree === "exact" ? /レビュー対象の行とコード/ : /差分が更新/,
            label,
          );
          if (tree === "raced")
            assert.equal(
              readFileSync(race, "utf8"),
              "modified after initial check",
              label,
            );
        }
      }
    }
    logger.info(
      "レビューの同文・削除・ブランチ移動・送信直前変更の28通りでQuintと実装が一致",
    );
  } finally {
    await service.shutdown();
    service.store.db.close();
    for (const [key, value] of Object.entries(savedEnvironment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(scratch, { recursive: true, force: true });
  }
}
