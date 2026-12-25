// Leave the seed random in CI. Reproduce a counterexample by running only
// the failing property with the seed and shrink path printed by fast-check.
export function propertySettings(numRuns: number) {
  const { FC_SEED, FC_PATH } = process.env;
  if (FC_SEED === undefined) {
    if (FC_PATH !== undefined) throw Error("FC_PATH requires FC_SEED");
    return { numRuns };
  }
  const seed = Number(FC_SEED);
  if (!/^-?\d+$/.test(FC_SEED) || !Number.isSafeInteger(seed))
    throw Error("Invalid FC_SEED");
  return FC_PATH === undefined
    ? { seed, numRuns }
    : { seed, path: FC_PATH, numRuns: 1, endOnFailure: true };
}
