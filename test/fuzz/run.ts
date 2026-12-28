import assert from "node:assert/strict";
import { createMutator } from "./corpus.ts";
import {
  checkExample,
  commandOutput,
  outputLimit,
  productionBoundaryExamples,
  seeds,
} from "./seeds.ts";
import { FuzzCoverage } from "./coverage.ts";
import { exercise } from "./target.ts";
import { claudeSeeds, checkClaudeExample } from "./claudeSeeds.ts";
import { exerciseClaude } from "./claudeTarget.ts";
import { lineLimit } from "./framing.ts";

const batchSize = 32;
const maximumCorpus = 1024;
const defaultIterations = 10_000;
const iterations = Number(process.env.FUZZ_RUNS ?? defaultIterations);
const seed = Number(process.env.FUZZ_SEED ?? 42);
assert(
  Number.isInteger(iterations) && iterations >= 1 && iterations <= 1_000_000,
);
assert(Number.isSafeInteger(seed));

const selectedTarget = process.env.FUZZ_TARGET;
assert(
  selectedTarget === undefined ||
    selectedTarget === "codex" ||
    selectedTarget === "claude",
  "unknown FUZZ_TARGET",
);
const selectedExample = process.env.FUZZ_EXAMPLE;
const replay = process.env.FUZZ_CASE;

type ProbeResult = { accepted: number; rejected: number; frameError: boolean };
type ExampleInput = { name: string; bytes: Buffer };

function failureKey(error: unknown) {
  if (!(error instanceof Error)) return String(error);
  return (
    error.name +
    error.stack
      ?.split("\n")
      .find((line) => line.includes(" at ") && line.includes(".ts:"))
  );
}

// Try contiguous deletions without changing the failure site. The bounded
// result is replayable even when a different runtime changes coverage.
function reduceFailure(
  bytes: Buffer,
  failure: unknown,
  run: (bytes: Buffer) => unknown,
) {
  let remaining = bytes;
  let budget = 512;
  for (
    let size = Math.floor(bytes.length / 2);
    size > 0 && budget > 0;
    size = Math.floor(size / 2)
  ) {
    for (let start = 0; start + size <= remaining.length && budget-- > 0;) {
      const shorter = Buffer.concat([
        remaining.subarray(0, start),
        remaining.subarray(start + size),
      ]);
      try {
        run(shorter);
      } catch (error) {
        if (failureKey(error) === failureKey(failure)) {
          remaining = shorter;
          continue;
        }
      }
      start += size;
    }
  }
  return remaining;
}

async function run<
  Result extends ProbeResult,
  Example extends ExampleInput,
>(suite: {
  target: "codex" | "claude";
  seeds: readonly Example[];
  boundaries?: () => Iterable<Example>;
  exercise: (bytes: Buffer) => Result;
  check: (example: Example, result: Result) => void;
  mutate: (corpus: readonly Buffer[]) => Buffer;
  modules: Record<string, string>;
}) {
  const { target } = suite;
  const counts = {
    inputs: 0,
    acceptedMessages: 0,
    rejectedLines: 0,
    invalidFrames: 0,
    expandedBatches: 0,
  };
  function probe(bytes: Buffer, example?: Example) {
    try {
      const result = suite.exercise(bytes);
      if (example) suite.check(example, result);
      const { accepted, rejected, frameError } = result;
      counts.inputs++;
      counts.acceptedMessages += accepted;
      counts.rejectedLines += rejected;
      if (frameError) counts.invalidFrames++;
    } catch (error) {
      const replayCommand = `replay: FUZZ_TARGET=${target}`;
      if (example) {
        throw new Error(
          `${replayCommand} FUZZ_EXAMPLE=${example.name} pnpm run fuzz`,
          {
            cause: error,
          },
        );
      }
      const reduced = reduceFailure(bytes, error, suite.exercise);
      throw new Error(
        `seed=${seed} input=${counts.inputs} ${replayCommand} FUZZ_CASE='${reduced.toString("base64")}' pnpm run fuzz`,
        { cause: error },
      );
    }
  }
  function* examples() {
    yield* suite.seeds;
    if (suite.boundaries) yield* suite.boundaries();
  }
  if (selectedExample !== undefined) {
    let found;
    for (const example of examples()) {
      if (example.name !== selectedExample) continue;
      found = example;
      break;
    }
    assert.ok(found, "unknown FUZZ_EXAMPLE");
    probe(found.bytes, found);
    process.stdout.write(`${JSON.stringify({ target, ...counts })}\n`);
    return;
  }
  if (replay !== undefined) {
    probe(Buffer.from(replay, "base64"));
    process.stdout.write(`${JSON.stringify({ target, ...counts })}\n`);
    return;
  }
  const corpus = suite.seeds.map(({ bytes }) => bytes);
  const coverage = new FuzzCoverage(suite.modules);
  await coverage.start();
  try {
    for (const example of examples()) probe(example.bytes, example);
    await coverage.foundNewRange();
    const initialRanges = Object.fromEntries(coverage.hitRanges);
    const initialCounts = { ...counts };
    for (let index = 0; index < iterations;) {
      const batch: Buffer[] = [];
      while (batch.length < batchSize && index < iterations) {
        const sample = suite.mutate(corpus);
        probe(sample);
        batch.push(sample);
        index++;
      }
      // Retain batches that exercised previously unseen V8 source ranges.
      // Bound memory while keeping all original protocol examples.
      if (await coverage.foundNewRange()) {
        counts.expandedBatches++;
        corpus.push(...batch);
        if (corpus.length > maximumCorpus)
          corpus.splice(suite.seeds.length, corpus.length - maximumCorpus);
      }
    }
    assert.equal(
      coverage.hitRanges.size,
      Object.keys(suite.modules).length,
      `missing coverage for ${target} modules`,
    );
    if (iterations >= defaultIterations) {
      assert(
        counts.acceptedMessages > initialCounts.acceptedMessages &&
          counts.invalidFrames > initialCounts.invalidFrames &&
          counts.rejectedLines > initialCounts.rejectedLines,
        `${target} mutations must reach message acceptance, decode rejection and frame rejection`,
      );
    }
    process.stdout.write(
      `${JSON.stringify({
        target,
        seed,
        iterations,
        ...counts,
        seedInputs: initialCounts.inputs,
        corpus: corpus.length,
        initialRanges,
        hitRanges: Object.fromEntries(coverage.hitRanges),
      })}\n`,
    );
  } finally {
    await coverage.close();
  }
}

const target =
  selectedTarget ??
  (selectedExample?.startsWith("claude-")
    ? "claude"
    : selectedExample !== undefined || replay !== undefined
      ? "codex"
      : undefined);
const framing = "/src/platform/jsonLines.ts";
if (target !== "claude")
  await run({
    target: "codex",
    seeds,
    boundaries: productionBoundaryExamples,
    exercise,
    check: checkExample,
    mutate: createMutator(
      seed,
      seeds.flatMap(({ bytes, lines }) =>
        lines.length === 1 && lines[0] && bytes.length <= lineLimit
          ? [bytes]
          : [],
      ),
      (difference) => commandOutput(outputLimit + difference),
    ),
    modules: {
      [framing]: "framing",
      "/src/modules/codex/decode.ts": "decode",
      "/src/modules/codex/activity.ts": "activity",
      "/src/modules/codex/requests.ts": "requests",
    },
  });
if (target !== "codex")
  await run({
    target: "claude",
    seeds: claudeSeeds,
    exercise: exerciseClaude,
    check: checkClaudeExample,
    mutate: createMutator(
      seed,
      claudeSeeds.map(({ bytes }) => bytes),
    ),
    modules: {
      [framing]: "framing",
      "/src/modules/claude/messages.ts": "messages",
      "/src/modules/claude/requests.ts": "requests",
    },
  });
