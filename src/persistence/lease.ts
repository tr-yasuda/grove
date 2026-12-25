import { DatabaseSync } from "node:sqlite";

// Hold a transaction on a separate, never-written file. SQLite releases the
// OS lock if the process dies. Session WAL readers/writers are unaffected.
export function acquireProfile(path: string) {
  const guard = new DatabaseSync(path);
  try {
    guard.exec("PRAGMA busy_timeout=0; BEGIN EXCLUSIVE");
  } catch (error) {
    guard.close();
    if ((error as { errcode?: number }).errcode === 5) return undefined;
    throw error;
  }
  return () => guard.close();
}
