import { searchText, type SearchTextCursor } from "./searchText.ts";
import {
  readWorktreeLocation,
  type WorktreeLocation,
} from "../editor/location.ts";
import { impactApi } from "../impact/api.ts";
import { partialApi } from "./partial.ts";
import { compareWorktrees } from "./conflicts.ts";
import { snapshotFile } from "../git/diff.ts";
import { worktreeInventory } from "./inventory.ts";
import { withWorktreeLock } from "../git/serialize.ts";
import { image } from "../preview/images.ts";
import { bytecode, diagnose } from "../java/java.ts";
import { quintJobs } from "../build/quint.ts";
import { availableJobs } from "../build/jobs.ts";
import { indentation } from "../editor/indentation.ts";
import type { Store } from "../../store.ts";
import * as git from "../../git.ts";
import { inspectCheckout } from "../git/checkpoint.ts";

export function workspaceApi(store: Store, busy: (id: string) => boolean) {
  let comparing = false;
  async function ownedCwd(id: string) {
    const { cwd, repo } = store.get(id);
    await git.assertOwner(cwd, repo);
    return cwd;
  }
  // Queue before the first await. A read must observe earlier editor saves,
  // and ownership can change while waiting for the checkout.
  async function queuedRead<T>(id: string, read: (cwd: string) => Promise<T>) {
    const { cwd, repo } = store.get(id);
    return withWorktreeLock(cwd, async () => {
      await git.assertOwner(cwd, repo);
      return read(cwd);
    });
  }
  return {
    diagnose,
    impact: impactApi(store),
    ...partialApi(store, busy),
    worktreeUsage: worktreeInventory(store),
    compareWorktrees: async (left: string, right: string) => {
      if (comparing) throw Error("作業ツリーを比較中です。");
      comparing = true;
      try {
        return await compareWorktrees(store.get(left), store.get(right));
      } finally {
        comparing = false;
      }
    },
    image: async (id: string, path: string) => image(await ownedCwd(id), path),
    bytecode: async (id: string, path: string) =>
      bytecode(await ownedCwd(id), path),
    quintChecks: (id: string, path: string, invariant: string) =>
      queuedRead(id, async (cwd) =>
        (await quintJobs(cwd, path, invariant)).map(
          ({ key, mode, command }) => ({ key, mode, command }),
        ),
      ),
    jobs: async (id: string) => availableJobs(await ownedCwd(id)),
    indentation: async (id: string, path: string) =>
      indentation(await ownedCwd(id), path),
    read: (id: string, path: string) =>
      queuedRead(id, (cwd) => git.read(cwd, path)),
    searchText: (id: string, query: string, cursor?: SearchTextCursor) =>
      queuedRead(id, (cwd) => searchText(cwd, id, query, cursor)),
    readWorktreeLocation: (location: WorktreeLocation) =>
      queuedRead(location.session, (cwd) =>
        readWorktreeLocation(cwd, location),
      ),
    write: async (id: string, path: string, expected: string, text: string) => {
      const { cwd, repo } = store.get(id);
      await git.write(cwd, path, expected, text, repo);
    },
    inspect: async (id: string) => {
      const session = store.get(id);
      const checkout = await inspectCheckout(session.cwd, session.repo);
      if (store.latestRevision(id) !== checkout.rev)
        store.point(id, checkout.rev, "Snapshot");
      return checkout;
    },
    branch: async (id: string, name: string) =>
      git.branchTip(await ownedCwd(id), name),
    changes: async (
      id: string,
      base: string,
      target: string,
      includeVersions?: boolean,
    ) => git.changes(await ownedCwd(id), base, target, includeVersions),
    snapshotFile: async (id: string, rev: string, path: string) =>
      snapshotFile(await ownedCwd(id), rev, path),
    diff: async (
      id: string,
      base: string,
      target: string,
      path: string,
      oldPath: string,
    ) => {
      const cwd = await ownedCwd(id);
      const [before, after] = await Promise.all([
        git.content(cwd, base, oldPath),
        git.content(cwd, target, path),
      ]);
      return { before, after };
    },
  };
}
