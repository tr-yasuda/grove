import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import * as git from "./git.ts";
import { Store, type Session, type Comment } from "./store.ts";
import { TurnCoordinator } from "./modules/execution/TurnCoordinator.ts";
import { workspaceApi } from "./modules/workspace/api.ts";
const WORKTREE_ID_LENGTH = 8;
const SESSION_LABEL_LENGTH = 6;
export class Service {
	readonly store: Store;
	readonly api: ReturnType<Service["compose"]>;
	private readonly turns: TurnCoordinator;
	private readonly notify: (id: string) => void;
	constructor(path: string, notify: (id: string) => void) {
		this.store = new Store(path);
		this.notify = notify;
		this.turns = new TurnCoordinator(this.store, notify);
		this.api = this.compose();
	}
	get tasks() {
		return this.turns.tasks;
	}
	shutdown() {
		return this.turns.shutdown();
	}
	async create(path: string, name: string) {
		if (this.turns.isClosing) throw Error("終了中です");
		const repo = await git.root(path),
			id = randomUUID(),
			cwd = await git.createTree(repo, id.slice(0, WORKTREE_ID_LENGTH));
		const base = (await git.info(cwd)).head;
		const session: Session = {
			id,
			cwd,
			repo,
			base,
			state: "ready",
			archived: 0,
			name:
				name.trim() ||
				`${basename(repo)} / ${id.slice(0, SESSION_LABEL_LENGTH)}`,
		};
		this.store.add(session);
		this.notify(id);
		return session;
	}

	private compose() {
		return {
			...workspaceApi(this.store),
			...this.turns.api,
			list: () =>
				this.store
					.list()
					.map((session) =>
						this.tasks.has(session.id) && session.state !== "waiting"
							? { ...session, state: "running" as const }
							: session,
					),
			create: (path: string, name: string) => this.create(path, name),
			history: (after?: number) => this.store.history(after),
			detail: (id: string, until?: number) => ({
				events: this.store.events(id, until),
				asks: this.tasks.get(id)?.asks ?? [],
				notes: this.store.notes(id),
				points: this.store.points(id),
			}),
			rename: (id: string, name: string) => {
				if (!name.trim()) throw Error("名前を入力してください");
				this.store.rename(id, name.trim());
				this.notify(id);
			},
			archive: (id: string, value: boolean) => {
				if (this.tasks.has(id)) throw Error("先に実行を停止してください");
				this.store.archive(id, value);
				this.notify(id);
			},
			note: (id: string, note: Comment) => {
				this.store.note(id, note);
				this.notify(id);
			},
			discard: (id: string, key: string) => {
				if (this.tasks.has(id)) throw Error("実行中です");
				this.store.discard(id, key);
				this.notify(id);
			},
		};
	}
}
export type Api = Service["api"];
