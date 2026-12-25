import assert from "node:assert/strict";
import { createMutator, seeds, expectedSeedMessages } from "./corpus.ts";
import { CodexCoverage } from "./coverage.ts";
import { exercise } from "./target.ts";
const batchSize = 32;
const maximumCorpus = 1024;
const iterations = Number(process.env.FUZZ_RUNS ?? 10000);
const seed = Number(process.env.FUZZ_SEED ?? 42);
assert(
  Number.isInteger(iterations) && iterations >= 1 && iterations <= 1_000_000,
);
assert(Number.isSafeInteger(seed));
const corpus: Buffer[] = [...seeds];
const mutate = createMutator(seed);
const coverage = new CodexCoverage();
const counts = {
  inputs: 0,
  acceptedMessages: 0,
  rejectedLines: 0,
  invalidFrames: 0,
  expandedBatches: 0,
};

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
function reduceFailure(bytes: Buffer, failure: unknown) {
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
        exercise(shorter);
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
function probe(bytes: Buffer) {
  try {
    const { accepted, rejected, frameError } = exercise(bytes);
    counts.inputs++;
    counts.acceptedMessages += accepted;
    counts.rejectedLines += rejected;
    if (frameError) counts.invalidFrames++;
  } catch (error) {
    const reduced = reduceFailure(bytes, error);
    throw new Error(
      `seed=${seed} input=${counts.inputs} replay: FUZZ_CASE=${reduced.toString("base64")} pnpm run fuzz`,
      { cause: error },
    );
  }
}
if (process.env.FUZZ_CASE !== undefined) {
  probe(Buffer.from(process.env.FUZZ_CASE, "base64"));
  process.stdout.write(`${JSON.stringify(counts)}\n`);
} else {
  await coverage.start();
  try {
    for (const sample of seeds) probe(sample);
    await coverage.foundNewRange();
    assert.equal(
      counts.acceptedMessages,
      expectedSeedMessages,
      "valid seed rejected by decoder",
    );
    const initialRanges = Object.fromEntries(coverage.hitRanges);
    for (let index = 0; index < iterations;) {
      const batch: Buffer[] = [];
      while (batch.length < batchSize && index < iterations) {
        const sample = mutate(corpus);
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
          corpus.splice(seeds.length, corpus.length - maximumCorpus);
      }
    }
    assert.equal(
      coverage.hitRanges.size,
      4,
      "missing coverage for Codex modules",
    );
    assert(
      counts.acceptedMessages > 0 &&
        counts.invalidFrames > 0 &&
        counts.rejectedLines > 0,
      "degenerate corpus",
    );
    process.stdout.write(
      `${JSON.stringify({
        seed,
        iterations,
        ...counts,
        corpus: corpus.length,
        initialRanges,
        hitRanges: Object.fromEntries(coverage.hitRanges),
      })}\n`,
    );
  } finally {
    await coverage.close();
  }
}
