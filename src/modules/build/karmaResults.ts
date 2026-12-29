import type { KarmaTest } from "./karmaReport.ts";

// The activity log keeps counts. Names and assertion details stay in this process.
const RETAINED_KARMA_RUNS = 8;

export class KarmaResults {
  private readonly recent = new Map<
    string,
    { session: string; tests: KarmaTest[] }
  >();

  save(session: string, runId: string, tests: KarmaTest[]) {
    this.recent.set(runId, { session, tests });
    if (this.recent.size > RETAINED_KARMA_RUNS) {
      const oldest = this.recent.keys().next();
      if (!oldest.done) this.recent.delete(oldest.value);
    }
  }

  read(session: string, runId: string) {
    const report = this.recent.get(runId);
    if (report?.session === session) return report.tests;
  }

  retainedRunIds(session: string) {
    return [...this.recent]
      .filter(([, report]) => report.session === session)
      .map(([runId]) => runId);
  }

  forget(session: string) {
    for (const [runId, report] of this.recent)
      if (report.session === session) this.recent.delete(runId);
  }

  clear() {
    this.recent.clear();
  }
}
