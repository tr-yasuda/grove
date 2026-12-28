import {
  chmodSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { z } from "zod";

const request = z.object({
  endpoint: z.string(),
  method: z.string(),
  account: z.number(),
  body: z.unknown(),
  applied: z.boolean(),
});

export function installGitHubReviewReceiver(
  scratch: string,
  repository: string,
  pullNumber: number,
  base: string,
  head: string,
  account: number,
) {
  const bin = join(scratch, "bin");
  mkdirSync(bin);
  const executable = join(bin, "gh");
  const control = join(scratch, "review-outcome");
  const preflight = join(scratch, "review-preflight");
  const inbox = join(scratch, "review-inbox");
  const stopped = join(scratch, "review-receiver-stopped");
  const pull = `/repos/${repository}/pulls/${pullNumber}`;
  writeFileSync(preflight, "");
  writeFileSync(inbox, "");
  writeFileSync(stopped, "");
  writeFileSync(control, "hold");
  writeFileSync(
    executable,
    `#!${process.execPath}
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { setTimeout } = require("node:timers/promises");
const { control, preflight, inbox, stopped, pull, pullNumber, repository, base, head, account } = ${JSON.stringify({ control, preflight, inbox, stopped, pull, pullNumber, repository, base, head, account })};
const args = process.argv.slice(2);
const option = (name) => args[args.indexOf(name) + 1];
const url = new URL(args.at(-1));
assert.equal(args[0], "api");
assert.equal(option("--hostname"), "github.com");
assert.equal(url.origin, "https://api.github.com");
const endpoint = url.pathname + url.search;
const method = option("--method");
const readOutcome = () => fs.readFileSync(control, "utf8");
const viewer = (outcome) => outcome === "differentAccount" ? account + 1 : account;
const respond = (result) => process.stdout.write("HTTP/2.0 200 OK\\r\\n\\r\\n" + JSON.stringify(result));

async function waitForRelease(phase) {
  const deadline = Date.now() + 10_000;
  let outcome = readOutcome();
  while (outcome === phase) {
    assert(Date.now() < deadline, "隔離した gh の応答を再開できませんでした");
    await setTimeout(10);
    outcome = readOutcome();
  }
  return outcome;
}

async function main() {
  if (method !== "GET") {
    const outcome = readOutcome();
    const body = JSON.parse(fs.readFileSync(0, "utf8"));
    const applied = outcome !== "lostBeforeApply" && outcome !== "holdBeforeApply";
    fs.appendFileSync(inbox, JSON.stringify({ endpoint, method, body, account: viewer(outcome), applied }) + "\\n");
    assert.equal(method, "POST");
    assert.equal(endpoint, pull + "/reviews");
    if (outcome === "holdBeforeApply" || outcome === "holdAfterApply") {
      assert.equal(await waitForRelease(outcome), "stopFixture");
      fs.appendFileSync(stopped, "1");
      return;
    }
    if (outcome === "lostBeforeApply" || outcome === "lostAfterApply") {
      process.exitCode = 37;
      return;
    }
    respond({ id: 321, state: "COMMENTED", commit_id: head });
  } else if (endpoint === "/user") {
    respond({ id: viewer(readOutcome()), login: "spec-reviewer" });
  } else {
    assert.equal(endpoint, pull);
    fs.appendFileSync(preflight, "1");
    const outcome = await waitForRelease("hold");
    if (outcome === "stopFixture") {
      fs.appendFileSync(stopped, "1");
      return;
    }
    respond({
      number: pullNumber,
      state: "open",
      draft: false,
      base: { sha: base, repo: { full_name: outcome === "differentRepository" ? "another/project" : repository } },
      head: { sha: outcome === "differentHead" ? base : head },
    });
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
`,
  );
  chmodSync(executable, 0o700);
  function release(outcome: string) {
    const next = control + ".next";
    writeFileSync(next, outcome);
    renameSync(next, control);
  }
  return {
    bin,
    release,
    preflightCount: () => readFileSync(preflight, "utf8").length,
    stoppedCount: () => readFileSync(stopped, "utf8").length,
    posts: () =>
      readFileSync(inbox, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => request.parse(JSON.parse(line))),
  };
}
