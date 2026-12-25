import { quint } from "./quintCli.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Service } from "../src/service.ts";
import { createTree } from "../src/git.ts";
import { logger } from "../src/platform/logger.ts";

const states = ["absent", "pending", "registered"] as const;
const operations = [
  "recoverOwned",
  "recoverForeign",
  "rollback",
  "forget",
  "restart",
] as const;
const transitions = states.flatMap((phase) =>
  operations.map((operation) => ({ phase, operation })),
);
const spec = "specs/Registration.qnt";
quint("typecheck", spec);
logger.info(
  quint(
    "run",
    spec,
    "--backend=typescript",
    "--invariant=safe",
    "--max-steps=30",
    "--max-samples=100",
    "--seed=42",
    "--verbosity=1",
  ),
);
const outputs = quint(
  "repl",
  "-q",
  "--backend=typescript",
  "-r",
  `${spec}::Registration`,
  ...transitions.map(
    ({ phase, operation }) => `transition(${phase}, ${operation})`,
  ),
)
  .trim()
  .split(/\r?\n/);
assert.equal(outputs.length, transitions.length);
const scratch = mkdtempSync(join(tmpdir(), "grove-registration-"));
try {
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const repo = join(scratch, "project");
  mkdirSync(repo);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  git("init", "-q");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.org",
    "-c",
    "commit.gpgSign=false",
    "commit",
    "--allow-empty",
    "-qm",
    "base",
  );
  const base = git("rev-parse", "HEAD");
  const id = randomUUID();
  const owned = await createTree(repo, id.slice(0, 8));
  const foreign = await createTree(repo, "unrelated");
  const sentinel = join(owned, "draft");
  writeFileSync(sentinel, "untouched");
  let proof = readFileSync("specs/Registration.lean", "utf8");
  for (const [index, { phase, operation }] of transitions.entries()) {
    const output = outputs[index];
    assert.match(output, /^[0-2]$/);
    proof += `\nexample : registerStep ${states.indexOf(phase)} ${operations.indexOf(operation)} = ${output} := rfl\n`;
    const database = join(scratch, `scenario-${index}.db`);
    let service = new Service(database, () => {});
    try {
      if (phase === "pending") {
        service.store.db
          .prepare(
            "INSERT INTO pending_sessions(id,name,repo,cwd,base) VALUES(?,?,?,?,?)",
          )
          .run(
            id,
            "session",
            repo,
            operation === "recoverForeign" ? foreign : owned,
            base,
          );
      } else if (phase === "registered") {
        service.store.add({
          id,
          name: "session",
          repo,
          cwd: owned,
          base,
          archived: 0,
          state: "ready",
        });
      }
      if (operation === "rollback")
        service.store.db.exec(
          "CREATE TEMP TRIGGER fail_registration BEFORE DELETE ON pending_sessions BEGIN SELECT RAISE(ROLLBACK,'injected'); END",
        );
      if (operation === "restart") {
        service.store.db.close();
        service = new Service(database, () => {});
      } else if (operation === "forget") {
        if (phase === "pending") service.api.forgetPendingSession(id);
        else
          assert.throws(() => service.api.forgetPendingSession(id), /復旧対象/);
      } else if (operation === "recoverOwned" && phase === "pending")
        await service.api.recoverSession(id);
      else
        await assert.rejects(
          service.api.recoverSession(id),
          phase !== "pending"
            ? /復旧対象/
            : operation === "rollback"
              ? /injected/
              : /ID/,
        );
      const pending = service.api.pendingSessions().length;
      const registered = service.api.list().length;
      assert.ok(pending + registered <= 1);
      const actual = registered ? "registered" : pending ? "pending" : "absent";
      assert.equal(actual, states[Number(output)], `${phase}: ${operation}`);
      assert.equal(readFileSync(sentinel, "utf8"), "untouched");
    } finally {
      service.store.db.close();
    }
  }
  const agreement = join(scratch, "Registration.lean");
  writeFileSync(agreement, proof);
  execFileSync("lean", ["-DwarningAsError=true", agreement], {
    stdio: "inherit",
  });
  logger.info(
    "セッション登録の15通りが Quint、Lean 4、SQLite、サービス実装で一致",
  );
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
