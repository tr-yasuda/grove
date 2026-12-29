import { readdirSync, readFileSync } from "node:fs";
import { setTimeout } from "node:timers/promises";

type ProcessIdentity = {
  pid: number;
  parent: number;
  group: number;
  start: string;
};

const GRADLE_PROCESS_POLL_MS = 250;
const GRADLE_EXIT_SETTLE_MS = 3_000;

function kernelProcess(pid: number): ProcessIdentity | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    // The command in parentheses can contain spaces and closing parentheses.
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    const [state, parent, group] = fields;
    const start = fields[19];
    if (start && state !== "Z" && state !== "X")
      return { pid, parent: Number(parent), group: Number(group), start };
  } catch {
    // The process can exit between directory reads.
  }
}

function currentProcess(previous: ProcessIdentity) {
  const process = kernelProcess(previous.pid);
  return process?.start === previous.start ? process : undefined;
}

function childPids(pid: number) {
  const pids: number[] = [];
  const threads = `/proc/${pid}/task`;
  try {
    for (const thread of readdirSync(threads)) {
      try {
        const children = readFileSync(
          `${threads}/${thread}/children`,
          "utf8",
        ).trim();
        if (children) pids.push(...children.split(/\s+/u).map(Number));
      } catch {
        // A thread can exit while its process stays alive.
      }
    }
  } catch {
    // A process can exit while a tree is being enumerated.
  }
  return pids;
}

// Gradle's single-use daemon may create its own process group even with --no-daemon.
export class GradleWorkers {
  private readonly children = new Map<number, ProcessIdentity>();
  private readonly poll: NodeJS.Timeout;
  private readonly client: ProcessIdentity;

  private constructor(client: ProcessIdentity) {
    this.client = client;
    this.sample();
    this.poll = setInterval(
      () => this.sample(),
      GRADLE_PROCESS_POLL_MS,
    ).unref();
  }

  static track(pid?: number) {
    if (process.platform !== "linux" || !pid) return;
    const client = kernelProcess(pid);
    if (client) return new GradleWorkers(client);
  }

  private sample() {
    const parents = [this.client];
    for (const worker of this.children.values()) {
      if (currentProcess(worker)) parents.push(worker);
      else this.children.delete(worker.pid);
    }
    const visited = new Set<number>();
    for (const parent of parents) {
      if (visited.has(parent.pid) || !currentProcess(parent)) continue;
      visited.add(parent.pid);
      for (const pid of childPids(parent.pid)) {
        const child = kernelProcess(pid);
        if (!child || child.parent !== parent.pid || !currentProcess(parent))
          continue;
        parents.push(child);
        this.children.set(child.pid, child);
      }
    }
  }

  signal(signal: NodeJS.Signals) {
    this.sample();
    const signalledGroups = new Set<number>();
    const workers = [...this.children.values()];
    for (const worker of workers) {
      const current = currentProcess(worker);
      if (
        !current ||
        current.group === this.client.group ||
        signalledGroups.has(current.group)
      )
        continue;
      const ownsGroup = current.pid === current.group;
      try {
        process.kill(ownsGroup ? -current.group : current.pid, signal);
        if (ownsGroup) signalledGroups.add(current.group);
      } catch {
        // Drain still waits for a worker if the signal fails.
      }
    }
  }

  async confirmExit() {
    const deadline = performance.now() + GRADLE_EXIT_SETTLE_MS;
    do {
      this.signal("SIGKILL");
      if (this.children.size === 0) {
        clearInterval(this.poll);
        return true;
      }
      await setTimeout(GRADLE_PROCESS_POLL_MS);
    } while (performance.now() < deadline);
    return false;
  }

  async drain(onRemainingWorkers: () => void) {
    clearInterval(this.poll);
    const noticeAt = performance.now() + GRADLE_EXIT_SETTLE_MS;
    let reported = false;
    this.sample();
    while (this.children.size) {
      if (!reported && performance.now() >= noticeAt) {
        reported = true;
        onRemainingWorkers();
      }
      await setTimeout(GRADLE_PROCESS_POLL_MS);
      this.sample();
    }
  }
}
