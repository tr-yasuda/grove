import { Session } from "node:inspector/promises";

export class FuzzCoverage {
  private readonly inspector = new Session();
  private readonly seen = new Set<string>();
  readonly hitRanges = new Map<string, number>();

  private readonly modules: Readonly<Record<string, string>>;

  constructor(modules: Readonly<Record<string, string>>) {
    this.modules = modules;
  }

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
      const module = Object.entries(this.modules).find(([path]) =>
        script.url.endsWith(path),
      );
      if (!module) continue;
      const [, name] = module;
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
