import type { Meta, Change } from "./bridge.ts";

type SavedView = {
	meta: Meta;
	file: string;
	editing: boolean;
	dir: string;
	changes: Change[];
	preview?: { key: string; before?: string; after: string };
};
// Immutable Git previews only. Never use a cached buffer as the base for saving.
export class Views {
	private cached = new Map<string, SavedView>();
	remember(id: string, state: SavedView) {
		if (!id) return;
		this.cached.delete(id);
		if (state.meta.files.length > 100000 || state.changes.length > 10000)
			return;
		const data = state.preview;
		const preview =
			!state.editing &&
			data?.before !== undefined &&
			data.before.length + data.after.length < 1_500_000
				? data
				: undefined;
		this.cached.set(id, { ...state, preview });
		if (this.cached.size > 4) this.cached.delete([...this.cached.keys()][0]);
	}
	take(id: string) {
		const view = this.cached.get(id);
		this.cached.delete(id);
		return view;
	}
}
