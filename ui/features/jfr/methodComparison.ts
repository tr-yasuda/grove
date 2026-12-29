import type { JfrProfile } from "../../../src/modules/jfr/profile.ts";

type MethodKey = { name: string; descriptor: string };
type MethodSamples = MethodKey & { self: number; inclusive: number };
type SampleSet = Pick<JfrProfile, "samples" | "missingStacks"> & {
  methods: MethodSamples[];
};

export type ComparisonMetric = "self" | "inclusive";

export type ComparedMethod = MethodKey & {
  baselineCount: number | null;
  comparisonCount: number | null;
  shareChange: number;
};

export function compareJfrMethods(
  baseline: SampleSet,
  comparison: SampleSet,
  metric: ComparisonMetric,
): ComparedMethod[] | undefined {
  if (
    baseline.samples <= baseline.missingStacks ||
    comparison.samples <= comparison.missingStacks
  )
    return undefined;

  const methods = new Map<string, Omit<ComparedMethod, "shareChange">>();
  for (const { name, descriptor, [metric]: count } of baseline.methods) {
    methods.set(JSON.stringify([name, descriptor]), {
      name,
      descriptor,
      baselineCount: count,
      comparisonCount: null,
    });
  }
  for (const { name, descriptor, [metric]: count } of comparison.methods) {
    const key = JSON.stringify([name, descriptor]);
    const matched = methods.get(key);
    if (matched) matched.comparisonCount = count;
    else
      methods.set(key, {
        name,
        descriptor,
        baselineCount: null,
        comparisonCount: count,
      });
  }
  const denominator = baseline.samples * comparison.samples;
  return [...methods.values()]
    .map((method) => ({
      ...method,
      shareChange:
        ((method.comparisonCount ?? 0) * baseline.samples -
          (method.baselineCount ?? 0) * comparison.samples) /
        denominator,
    }))
    .sort((a, b) => Math.abs(b.shareChange) - Math.abs(a.shareChange));
}
