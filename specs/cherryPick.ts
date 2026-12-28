import assert from "node:assert/strict";
import { z } from "zod";
import { logger } from "../src/platform/logger.ts";
import { createCherryPickFixture } from "../test/fixtures/cherryPick.ts";
import { quintLines, testQuint } from "./quintCli.ts";

const spec = "specs/CherryPick.qnt";
testQuint(spec);
const expected = z
  .tuple([z.boolean(), z.boolean(), z.boolean(), z.boolean()])
  .parse(JSON.parse(quintLines(spec + "::CherryPick", "replay").join("\n")));

const success = await createCherryPickFixture();
try {
  const { session, base, gitAt } = success;
  const { token } = await success.preview();
  const outcome = await success.service.api.applyCherryPick(session.id, token);
  assert.equal(
    outcome.status === "applied" &&
      gitAt(outcome.session.cwd, "rev-parse", "HEAD^") === base,
    expected[0],
  );
} finally {
  await success.close();
}

const conflict = await createCherryPickFixture({ conflict: true });
try {
  const { session, incoming, gitAt } = conflict;
  const { token } = await conflict.preview();
  const outcome = await conflict.service.api.applyCherryPick(session.id, token);
  assert.equal(
    outcome.status === "conflict" &&
      gitAt(outcome.session.cwd, "rev-parse", "CHERRY_PICK_HEAD") === incoming,
    expected[1],
  );
} finally {
  await conflict.close();
}

const interrupted = await createCherryPickFixture();
try {
  const { session, gitAt } = interrupted;
  const { token } = await interrupted.preview();
  interrupted.service.store.db.exec(
    "CREATE TRIGGER fail_import BEFORE INSERT ON sessions BEGIN SELECT RAISE(ABORT, 'registration failed'); END",
  );
  await assert.rejects(
    interrupted.service.api.applyCherryPick(session.id, token),
    /registration failed/,
  );
  const [pending] = interrupted.service.api.pendingSessions();
  assert.ok(pending);
  const head = gitAt(pending.cwd, "rev-parse", "HEAD");
  assert.notEqual(head, pending.base);
  interrupted.service.store.db.exec("DROP TRIGGER fail_import");
  await interrupted.restart();
  const accepted = await interrupted.service.api
    .applyCherryPick(session.id, token)
    .then(
      () => true,
      () => false,
    );
  assert.equal(accepted, expected[2]);
  const recovered = await interrupted.service.api.recoverSession(pending.id);
  assert.equal(gitAt(recovered.cwd, "rev-parse", "HEAD"), head);
} finally {
  await interrupted.close();
}

const stale = await createCherryPickFixture();
try {
  const { session, gitAt } = stale;
  const { token } = await stale.preview();
  gitAt(session.cwd, "commit", "--allow-empty", "-qm", "advanced");
  const outcome = await stale.service.api.applyCherryPick(session.id, token);
  const accepted = "session" in outcome;
  assert.equal(accepted, expected[3]);
  assert.equal(stale.service.api.list().length, 1);
  assert.equal(stale.service.api.pendingSessions().length, 0);
} finally {
  await stale.close();
}
logger.info(
  "新規セッションへの取り込み、競合、再起動後の承認、開始点が変わった承認をモデルと照合",
);
