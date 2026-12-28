import {
  commitParent,
  replacementRefsPresent,
  type CommitImport,
} from "../git/cherryPick.ts";
import {
  compareFixedGitRevisions,
  resolveCommit,
} from "../git/revisionComparison.ts";
import { gitReadLocalText } from "../git/cli.ts";
import { assertOwner } from "../git/worktrees.ts";
import type { Store } from "../../store.ts";
import type { SessionRegistration } from "./registration.ts";

const MAX_COMMIT_SUBJECT_CHARS = 200;

type PreviewRequest = {
  session: string;
  token: string;
  controller: AbortController;
  approval?: CommitImport;
};

export class CherryPick {
  private pending?: PreviewRequest;
  private readonly store: Store;
  private readonly registration: SessionRegistration;

  constructor(store: Store, registration: SessionRegistration) {
    this.store = store;
    this.registration = registration;
  }

  reset() {
    this.pending?.controller.abort();
    this.pending = undefined;
  }

  async preview(session: string, selection: string, token: string) {
    this.reset();
    const request: PreviewRequest = {
      session,
      token,
      controller: new AbortController(),
    };
    const { signal } = request.controller;
    this.pending = request;
    const source = this.store.get(session);
    await assertOwner(
      source.cwd,
      source.repo,
      session.slice(0, 8),
      "session",
      signal,
    );
    if (await replacementRefsPresent(source.cwd, signal))
      return { status: "replacements" } as const;
    const [commit, base] = await Promise.all([
      resolveCommit(source.cwd, selection, signal),
      resolveCommit(source.cwd, "HEAD", signal),
    ]);
    const parent = await commitParent(source.cwd, commit, signal);
    const [comparison, subject] = await Promise.all([
      compareFixedGitRevisions(source.cwd, parent, commit, { signal }),
      gitReadLocalText(
        source.cwd,
        ["log", "-1", "--format=%s", "--no-show-signature", commit, "--"],
        { signal },
      ).then(
        (subject) => subject.slice(0, MAX_COMMIT_SUBJECT_CHARS),
        () => "",
      ),
    ]);
    if (this.pending !== request) throw Error("比較をやり直してください。");
    request.approval = { commit, base, parent };
    return { status: "ready", comparison, base, subject } as const;
  }

  cancel(session: string, token: string) {
    if (this.pending?.session === session && this.pending.token === token)
      this.reset();
  }

  async apply(session: string, token: string) {
    const request = this.pending;
    if (
      request?.session !== session ||
      request.token !== token ||
      !request.approval
    )
      throw Error("比較をやり直してください。");
    this.reset();
    const source = this.store.get(session);
    await assertOwner(source.cwd, source.repo, session.slice(0, 8));
    const { base } = request.approval;
    if ((await resolveCommit(source.cwd, "HEAD")) !== base)
      return { status: "base-changed" } as const;
    if (await replacementRefsPresent(source.cwd))
      return { status: "replacements" } as const;
    return this.registration.importCommit(source, request.approval);
  }
}
