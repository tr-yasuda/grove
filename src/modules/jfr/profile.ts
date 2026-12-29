const MAX_SUMMARY_ROWS = 30;
const MAX_STACK_DEPTH = 64;
const MAX_METHODS = 20_000;
const MAX_SAMPLES = 100_000;
const MAX_DISTINCT_PATHS = 20_000;
const MAX_JAVA_LINE_NUMBER = 2_147_483_647;

const HEADER = "GroveJfr/3\n";

type Method = { name: string; descriptor: string };
type LineSamples = { classId: string; line: number | null; samples: number };
type MethodSamples = Method & {
  self: number;
  inclusive: number;
  lines: LineSamples[];
};
type MethodCounts = {
  symbol: Method;
  self: number;
  inclusive: number;
  lines?: Map<string, LineSamples>;
};
type SampleStack = {
  methodIds: number[];
  uniqueMethodIds: Set<number>;
};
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
  const methods: MethodCounts[] = [];
  const stacks: SampleStack[] = [];
  const declaredFrameLists = new Set<string>();
  const paths = new Map<string, PathSamples>();
  const threads = new Map<string, ThreadSamples>();
  let samples = 0;
  let missingStacks = 0;
  let truncatedStacks = 0;
  let dataLossEvents: number | undefined;
  if (!output.startsWith(HEADER) || !output.endsWith("\n")) return "invalid";
  for (const outputLine of output.slice(HEADER.length, -1).split("\n")) {
    if (dataLossEvents !== undefined) return "invalid";
    const [kind, ...fields] = outputLine.split("\t");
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
          symbol: { name, descriptor },
          self: 0,
          inclusive: 0,
        });
        break;
      }
      case "F": {
        const [frames] = fields;
        if (
          fields.length !== 1 ||
          !/^(?:0|[1-9]\d{0,4})(?:,(?:0|[1-9]\d{0,4}))*$/.test(frames)
        )
          return "invalid";
        const methodIds = frames.split(",").map(Number);
        if (
          methodIds.length > MAX_STACK_DEPTH ||
          methodIds.some((methodId) => methodId >= methods.length) ||
          declaredFrameLists.has(frames)
        )
          return "invalid";
        if (stacks.length === MAX_DISTINCT_PATHS) return "limit";
        declaredFrameLists.add(frames);
        stacks.push({ methodIds, uniqueMethodIds: new Set(methodIds) });
        break;
      }
      case "S": {
        const [threadId, truncatedFlag, stackId, classId, lineNumberText] =
          fields;
        if (
          fields.length !== 5 ||
          !/^\d{0,19}$/.test(threadId) ||
          (truncatedFlag !== "0" && truncatedFlag !== "1") ||
          !/^(?:0|[1-9]\d{0,4})?$/.test(stackId) ||
          (stackId
            ? !/^\d{1,20}$/.test(classId)
            : classId !== "" || lineNumberText !== "") ||
          (lineNumberText !== "" &&
            !/^(?:0|[1-9]\d{0,9})$/.test(lineNumberText))
        )
          return "invalid";
        const sampledLine =
          lineNumberText === "" ? null : Number(lineNumberText);
        if (sampledLine !== null && sampledLine > MAX_JAVA_LINE_NUMBER)
          return "invalid";
        const stack = stackId === "" ? undefined : stacks[Number(stackId)];
        if (stackId !== "" && !stack) return "invalid";
        if (++samples > MAX_SAMPLES) return "limit";
        const thread = threads.get(threadId) ?? {
          thread: threadId || null,
          samples: 0,
        };
        thread.samples++;
        threads.set(threadId, thread);
        const truncated = truncatedFlag === "1";
        if (!stack) {
          missingStacks++;
          break;
        }
        if (truncated) truncatedStacks++;
        const sampledMethod = methods[stack.methodIds[0]];
        sampledMethod.self++;
        const sampledLines = (sampledMethod.lines ??= new Map());
        const lineKey = `${classId}:${lineNumberText}`;
        const lineSamples = sampledLines.get(lineKey);
        if (lineSamples) lineSamples.samples++;
        else
          sampledLines.set(lineKey, { classId, line: sampledLine, samples: 1 });
        for (const methodId of stack.uniqueMethodIds)
          methods[methodId].inclusive++;
        const pathKey = `${threadId}\t${truncatedFlag}\t${stackId}`;
        const path = paths.get(pathKey);
        if (path) path.samples++;
        else {
          if (paths.size === MAX_DISTINCT_PATHS) return "limit";
          paths.set(pathKey, {
            frames: stack.methodIds
              .toReversed()
              .map((methodId) => methods[methodId].symbol),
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
      .sort((a, b) => b.self - a.self || b.inclusive - a.inclusive)
      .map(({ symbol, self, inclusive, lines }) => ({
        ...symbol,
        self,
        inclusive,
        lines: [...(lines?.values() ?? [])].sort(
          (a, b) => b.samples - a.samples,
        ),
      })),
    paths: [...paths.values()]
      .sort((a, b) => b.samples - a.samples)
      .slice(0, MAX_SUMMARY_ROWS),
    threads: [...threads.values()]
      .sort((a, b) => b.samples - a.samples)
      .slice(0, MAX_SUMMARY_ROWS),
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
