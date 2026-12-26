import type { Change, Meta } from "../../shared/bridge.ts";

// Keep inactive views small enough for fast tab switching without retaining large diffs.
const MAX_INACTIVE_VIEWS = 4;
// Estimate path storage separately from previews. Charge UTF-16 plus an
// allowance for each string and array slot. This is not a process RSS cap.
const PATH_CACHE_BYTES = 32 * 1024 * 1024;
const MAX_VIEW_PATH_BYTES = PATH_CACHE_BYTES / 2;
const PATH_OVERHEAD_BYTES = 32;
const UTF16_UNIT_BYTES = 2;

function pathCost(path: string) {
  return PATH_OVERHEAD_BYTES + path.length * UTF16_UNIT_BYTES;
}

function estimatePathBytes(paths: string[]) {
  let bytes = 0;
  for (const path of paths) {
    bytes += pathCost(path);
    if (bytes > MAX_VIEW_PATH_BYTES) break;
  }
  return bytes;
}
const MAX_CHANGES_PER_VIEW = 10_000;
const PREVIEW_LIMIT_UTF16 = 1_500_000;

export type Comparison = {
  key: string;
  changes: Change[];
  unsupportedPaths?: string[];
  error?: string;
};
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
  private readonly cached = new Map<
    string,
    { view: SavedView; pathBytes: number }
  >();
  // Workspace listings are immutable. A retained listing keeps its estimate.
  private readonly estimates = new WeakMap<string[], number>();
  remember(id: string, state: SavedView) {
    if (!id) return;
    this.cached.delete(id);
    const paths = state.meta.files;
    const changes = state.comparison?.changes ?? [];
    const unsupportedChanges = state.comparison?.unsupportedPaths ?? [];
    if (changes.length + unsupportedChanges.length > MAX_CHANGES_PER_VIEW)
      return;
    let pathBytes = this.estimates.get(paths) ?? estimatePathBytes(paths);
    this.estimates.set(paths, pathBytes);
    pathBytes +=
      estimatePathBytes(state.meta.unsupportedPaths ?? []) +
      estimatePathBytes(unsupportedChanges);
    if (pathBytes > MAX_VIEW_PATH_BYTES) return;
    // A listing can be reused with a different comparison. Budget both
    // retained fields separately, even when their text matches the listing.
    for (const { path, oldPath, version } of changes) {
      pathBytes +=
        pathCost(path) + pathCost(oldPath) + (version ? pathCost(version) : 0);
      if (pathBytes > MAX_VIEW_PATH_BYTES) return;
    }
    const { preview } = state;
    const keepPreview =
      !state.editing &&
      preview?.before !== undefined &&
      preview.before.length + preview.after.length < PREVIEW_LIMIT_UTF16;
    let totalBytes = pathBytes;
    for (const cachedView of this.cached.values())
      totalBytes += cachedView.pathBytes;
    for (const [sessionId, cachedView] of this.cached) {
      if (
        totalBytes <= PATH_CACHE_BYTES &&
        this.cached.size < MAX_INACTIVE_VIEWS
      )
        break;
      this.cached.delete(sessionId);
      totalBytes -= cachedView.pathBytes;
    }
    this.cached.set(id, {
      view: { ...state, preview: keepPreview ? preview : undefined },
      pathBytes,
    });
  }
  take(id: string) {
    const view = this.cached.get(id)?.view;
    this.cached.delete(id);
    return view;
  }
}
