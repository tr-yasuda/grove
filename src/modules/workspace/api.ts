import { image } from "../preview/images.ts";
import { bytecode, diagnose } from "../java/java.ts";
import { availableJobs } from "../build/jobs.ts";
import { indentation } from "../editor/indentation.ts";
import type { Store } from "../../store.ts";
import * as git from "../../git.ts";

export function workspaceApi(store: Store) {
	async function ownedCwd(id: string) {
		const { cwd, repo } = store.get(id);
		await git.assertOwner(cwd, repo);
		return cwd;
	}
	return {
		diagnose,
		image: async (id: string, path: string) => image(await ownedCwd(id), path),
		bytecode: async (id: string, path: string) =>
			bytecode(await ownedCwd(id), path),
		jobs: async (id: string) => availableJobs(await ownedCwd(id)),
		indentation: async (id: string, path: string) =>
			indentation(await ownedCwd(id), path),
		read: async (id: string, path: string) =>
			git.read(await ownedCwd(id), path),
		write: async (id: string, path: string, expected: string, text: string) =>
			git.write(await ownedCwd(id), path, expected, text),
		inspect: async (id: string) => {
			const session = store.get(id);
			await git.assertOwner(session.cwd, session.repo);
			const [meta, rev] = await Promise.all([
				git.info(session.cwd),
				git.snapshot(session.cwd),
			]);
			if (store.points(id)[0]?.rev !== rev) store.point(id, rev, "Snapshot");
			return { ...meta, rev };
		},
		branch: async (id: string, name: string) =>
			git.branchTip(await ownedCwd(id), name),
		changes: async (id: string, base: string, target: string) =>
			git.changes(await ownedCwd(id), base, target),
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
