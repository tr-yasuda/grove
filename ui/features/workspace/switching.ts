import type { Change, Meta } from "../../shared/bridge.ts";

// Keep inactive views small enough for fast tab switching without retaining large diffs.
const MAX_INACTIVE_VIEWS = 4;
const MAX_FILES_PER_VIEW = 100_000;
const MAX_CHANGES_PER_VIEW = 10_000;
const PREVIEW_LIMIT_UTF16 = 1_500_000;

export type Comparison = { key: string; changes: Change[]; error?: string };
type SavedView = {
	comparison?: Comparison;
	meta: Meta;
	lastTurn?: number;
	file: string;
	editing: boolean;
	dir: string;
	preview?: { key: string; before?: string; after: string };
};
// Immutable Git previews only. Never use a cached buffer as the base for saving.
export class Views {
	private cached = new Map<string, SavedView>();
	remember(id: string, state: SavedView) {
		if (!id) return;
		this.cached.delete(id);
		if (
			state.meta.files.length > MAX_FILES_PER_VIEW ||
			(state.comparison?.changes.length ?? 0) > MAX_CHANGES_PER_VIEW
		)
			return;
		const data = state.preview;
		const preview =
			!state.editing &&
			data?.before !== undefined &&
			data.before.length + data.after.length < PREVIEW_LIMIT_UTF16
				? data
				: undefined;
		this.cached.set(id, { ...state, preview });
		if (this.cached.size > MAX_INACTIVE_VIEWS)
			this.cached.delete([...this.cached.keys()][0]);
	}
	take(id: string) {
		const view = this.cached.get(id);
		this.cached.delete(id);
		return view;
	}
}
