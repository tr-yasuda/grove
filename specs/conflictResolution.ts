import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import {
  createConflictFixture,
  other,
  path,
  resolved,
  stageOnly,
} from "../test/fixtures/conflictResolution.ts";
import { canStageSavedText } from "../ui/features/review/conflictDraft.ts";
import { quintLines, typecheckQuint } from "./quintCli.ts";

const spec = "specs/ConflictResolution.qnt";
const fixtureChange = "確認後に保存した本文\n";
const otherResolution = "ターミナルで解消した本文\n";
type Case = Awaited<ReturnType<typeof createConflictFixture>>;
type Confirmation = {
  id: string;
  saved: string | undefined;
  editorSaved: boolean;
  draft?: { text: string };
};
type Event = (fixture: Case, confirmation: Confirmation) => Promise<void>;

const events: Event[] = [
  async () => {},
  async ({ another }, confirmation) => {
    confirmation.id = another.id;
    await writeFile(join(another.cwd, path), resolved);
  },
  async ({ sessionGit }) => {
    sessionGit(
      "update-ref",
      "HEAD",
      sessionGit("rev-parse", "MERGE_HEAD").trim(),
    );
  },
  async ({ sessionGit, session }) => {
    const current = sessionGit("ls-files", "--unmerged", "-z", "--", path);
    const old = sessionGit("rev-parse", `:3:${path}`).trim();
    const replacement = sessionGit("rev-parse", `:1:${path}`).trim();
    execFileSync("git", ["update-index", "-z", "--index-info"], {
      cwd: session.cwd,
      input:
        `0 ${"0".repeat(old.length)}\t${path}\0` +
        current.replace(old + " 3", replacement + " 3"),
    });
  },
  async ({ file }) => {
    await writeFile(file + ".new", resolved);
    await rename(file + ".new", file);
  },
  async ({ file }) => {
    await writeFile(file, fixtureChange);
  },
  async ({ service, session }) => {
    service.api.archive(session.id, true);
  },
  async (_fixture, confirmation) => {
    confirmation.draft = { text: fixtureChange };
    confirmation.editorSaved = false;
  },
  async () => {},
  async ({ sessionGit, file }) => {
    await writeFile(file, otherResolution);
    sessionGit("add", "--", path);
    await writeFile(file, resolved);
  },
];

export async function replayConflictResolution() {
  typecheckQuint(spec);
  const outcomes = z
    .array(z.tuple([z.int(), z.int(), z.int(), z.int()]))
    .length(events.length)
    .parse(
      JSON.parse(
        quintLines(spec + "::ConflictResolution", "results").join("\n"),
      ),
    );
  for (const [scenario, expected] of outcomes.entries()) {
    const fixture = await createConflictFixture();
    const { service, session, git, sessionGit, file, close, checkOriginal } =
      fixture;
    try {
      if (scenario !== 8) await writeFile(file, resolved);
      const current = await readFile(file, "utf8");
      const preview = await service.api.conflictFile(session.id, path);
      if (scenario === 8) assert.equal(preview.token, undefined);
      else assert.ok(preview.token);
      const confirmation: Confirmation = {
        id: session.id,
        saved: preview.working.text,
        editorSaved: true,
      };
      await writeFile(join(session.cwd, stageOnly), "他の変更\n");
      sessionGit("add", "--", stageOnly);
      const otherIndex = sessionGit(
        "ls-files",
        "--stage",
        "--",
        other,
        stageOnly,
      );
      await events[scenario](fixture, confirmation);
      const checkout = service.store.get(confirmation.id).cwd;
      const snapshotIndex = () => {
        if (git(checkout, "ls-files", "--unmerged", "--", path)) return -1;
        const staged = git(checkout, "show", `:${path}`);
        if (staged === resolved) return 0;
        assert.equal(staged, otherResolution);
        return 7;
      };
      const confirm = async () => {
        if (
          !canStageSavedText(
            confirmation.saved,
            confirmation.draft,
            confirmation.editorSaved,
          )
        )
          throw Error("エディターに未保存の下書きがあります。");
        await service.api.stageConflict(
          confirmation.id,
          path,
          preview.token ?? "0".repeat(64),
        );
      };
      if (expected[0] === 0) await confirm();
      else await assert.rejects(confirm());
      const staged = snapshotIndex();
      const untouched =
        sessionGit("ls-files", "--stage", "--", other, stageOnly) ===
        otherIndex;
      const working = await readFile(file, "utf8");
      assert.equal(working, expected[2] ? fixtureChange : current);
      await assert.rejects(confirm());
      assert.deepEqual(
        [
          staged,
          untouched ? 42 : 0,
          working === fixtureChange ? 1 : 0,
          snapshotIndex(),
        ],
        expected,
      );
      await checkOriginal();
    } finally {
      await close();
    }
  }
}
