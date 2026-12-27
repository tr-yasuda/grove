const MAX_RESULT_ROWS = 30;
const MAX_STACK_DEPTH = 64;
const MAX_METHODS = 20_000;
const MAX_SAMPLES = 100_000;
const MAX_DISTINCT_PATHS = 20_000;

type Method = { name: string; descriptor: string };
type MethodSamples = Method & { self: number; inclusive: number };
type PathSamples = {
  frames: Method[];
  samples: number;
  thread: string | null;
  truncated: boolean;
};
type ThreadSamples = { thread: string | null; samples: number };
export type JfrProfile = {
  samples: number;
  missingStacks: number;
  truncatedStacks: number;
  dataLossEvents: number;
  methodCount: number;
  pathCount: number;
  threadCount: number;
  methods: MethodSamples[];
  paths: PathSamples[];
  threads: ThreadSamples[];
};

function validSymbol(value: string | undefined, limit: number) {
  return (
    value && value.length <= limit && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)
  );
}

export function readProfile(output: string): JfrProfile | "invalid" | "limit" {
  const methods: MethodSamples[] = [];
  const paths = new Map<string, PathSamples>();
  const threads = new Map<string, ThreadSamples>();
  let samples = 0;
  let missingStacks = 0;
  let truncatedStacks = 0;
  let dataLossEvents: number | undefined;
  if (!output.startsWith("GroveJfr/1\n") || !output.endsWith("\n"))
    return "invalid";
  for (const line of output.slice("GroveJfr/1\n".length, -1).split("\n")) {
    if (dataLossEvents !== undefined) return "invalid";
    const [kind, ...fields] = line.split("\t");
    switch (kind) {
      case "M": {
        const [name, descriptor] = fields;
        if (
          fields.length !== 2 ||
          !validSymbol(name, 1025) ||
          !validSymbol(descriptor, 512)
        )
          return "invalid";
        if (methods.length === MAX_METHODS) return "limit";
        methods.push({
          name,
          descriptor,
          self: 0,
          inclusive: 0,
        });
        break;
      }
      case "S": {
        const [threadId, truncatedFlag, stack] = fields;
        if (
          fields.length !== 3 ||
          !/^\d{0,19}$/.test(threadId) ||
          (truncatedFlag !== "0" && truncatedFlag !== "1") ||
          !/^(?:\d{1,5}(?:,\d{1,5})*)?$/.test(stack)
        )
          return "invalid";
        if (++samples > MAX_SAMPLES) return "limit";
        const ids = stack ? stack.split(",").map(Number) : [];
        if (
          ids.length > MAX_STACK_DEPTH ||
          ids.some((methodId) => methodId >= methods.length)
        )
          return "invalid";
        const thread = threads.get(threadId) ?? {
          thread: threadId || null,
          samples: 0,
        };
        thread.samples++;
        threads.set(threadId, thread);
        const truncated = truncatedFlag === "1";
        if (ids.length === 0) {
          missingStacks++;
          break;
        }
        if (truncated) truncatedStacks++;
        methods[ids[0]].self++;
        for (const methodId of new Set(ids)) methods[methodId].inclusive++;
        const path = paths.get(line);
        if (path) path.samples++;
        else {
          if (paths.size === MAX_DISTINCT_PATHS) return "limit";
          paths.set(line, {
            frames: ids.toReversed().map((methodId) => methods[methodId]),
            samples: 1,
            thread: thread.thread,
            truncated,
          });
        }
        break;
      }
      case "E": {
        const [lossEvents] = fields;
        if (fields.length !== 1 || !/^\d{1,6}$/.test(lossEvents))
          return "invalid";
        dataLossEvents = Number(lossEvents);
        break;
      }
      default:
        return "invalid";
    }
  }
  if (dataLossEvents === undefined) return "invalid";
  return {
    samples,
    missingStacks,
    truncatedStacks,
    dataLossEvents,
    methodCount: methods.length,
    pathCount: paths.size,
    threadCount: threads.size,
    methods: methods
      .toSorted((a, b) => b.self - a.self || b.inclusive - a.inclusive)
      .slice(0, MAX_RESULT_ROWS),
    paths: [...paths.values()]
      .sort((a, b) => b.samples - a.samples)
      .slice(0, MAX_RESULT_ROWS),
    threads: [...threads.values()]
      .sort((a, b) => b.samples - a.samples)
      .slice(0, MAX_RESULT_ROWS),
  };
}

export type JfrFailure =
  | "busy"
  | "cancelled"
  | "changed"
  | "failed"
  | "invalid"
  | "jdkUnavailable"
  | "sizeLimit"
  | "limit"
  | "timeout";

export type JfrResult =
  | { kind: "analyzed"; profile: JfrProfile; recordingName?: string }
  | { kind: JfrFailure };
