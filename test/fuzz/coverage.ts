import { Session } from "node:inspector/promises";
const modules = /\/src\/modules\/codex\/(decode|activity|requests)\.ts$/;
export class CodexCoverage {
  private readonly inspector = new Session();
  private readonly seen = new Set<string>();
  readonly hitRanges = new Map<string, number>();
  async start() {
    this.inspector.connect();
    await this.inspector.post("Profiler.enable");
    await this.inspector.post("Profiler.startPreciseCoverage", {
      callCount: true,
      detailed: true,
    });
  }
  async foundNewRange() {
    const { result } = await this.inspector.post(
      "Profiler.takePreciseCoverage",
    );
    const previous = this.seen.size;
    for (const script of result) {
      const name = script.url.endsWith("/src/platform/jsonLines.ts")
        ? "framing"
        : modules.exec(script.url)?.[1];
      if (!name) continue;
      for (const fn of script.functions)
        for (const range of fn.ranges) {
          if (!range.count) continue;
          const key = `${name}:${range.startOffset}-${range.endOffset}`;
          if (this.seen.has(key)) continue;
          this.seen.add(key);
          this.hitRanges.set(name, (this.hitRanges.get(name) ?? 0) + 1);
        }
    }
    return this.seen.size > previous;
  }
  async close() {
    try {
      await this.inspector.post("Profiler.stopPreciseCoverage");
    } finally {
      this.inspector.disconnect();
    }
  }
}
