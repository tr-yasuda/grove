// Arrays are immutable workspace snapshots. Keep indexes for both sides of
// a two-session review without retaining snapshots discarded by the UI.
export const FILE_INDEX_SLOTS = 2;
export class FileSlots {
  private readonly snapshots: WeakRef<string[]>[] = [];
  private nextSlot = 0;
  select(paths: string[]) {
    const existing = this.snapshots.findIndex(
      (snapshot) => snapshot.deref() === paths,
    );
    if (existing >= 0) return { slot: existing };
    const slot = this.nextSlot;
    this.nextSlot = (slot + 1) % FILE_INDEX_SLOTS;
    this.snapshots[slot] = new WeakRef(paths);
    return { slot, files: paths };
  }
}
