import { nextMatchingSecond } from "./nextMatch.ts";
import { parseCron } from "./parseCron.ts";
import {
  formatUtcOffset,
  millisecondsPerSecond,
  parseReferenceInstant,
  createZoneOffsetLookup,
} from "./zonedTime.ts";

type CronMatch = { instant: string; localTime: string };
type CronStatus =
  | "expressionTooLong"
  | "disabled"
  | "runtimeExpression"
  | "invalidExpression"
  | "unsupportedExpression"
  | "skippedDate"
  | "unsupportedOffsetChange"
  | "unsupportedFirstWeekday"
  | "noMatch";
export type CronPreview =
  | { kind: "match"; matches: CronMatch[] }
  | { kind: CronStatus };

type PreviewReport =
  | { kind: "invalidZone" | "invalidReference" }
  | { kind: "results"; after: CronPreview; before?: CronPreview };
const previewMatchCount = 3;
// Accommodates explicitly listing every value in all six fields while bounding
// the work from repeated entries in an expression pasted into the renderer.
const maxCronExpressionCharacters = 2048;

function previewExpression(
  expression: string,
  offsetAt: (seconds: number) => number,
  referenceMillis: number,
): CronPreview {
  if (expression.length > maxCronExpressionCharacters)
    return { kind: "expressionTooLong" };
  if (expression === "-") return { kind: "disabled" };
  if (/\$\{|#\{/.test(expression)) return { kind: "runtimeExpression" };
  const schedule = parseCron(expression);
  if (typeof schedule === "string") return { kind: schedule };

  const matches: CronMatch[] = [];
  let afterMillis = referenceMillis;
  for (let index = 0; index < previewMatchCount; index++) {
    const match = nextMatchingSecond(schedule, afterMillis, offsetAt);
    if (typeof match === "string") return { kind: match };
    if (match === undefined) break;
    const offset = offsetAt(match);
    afterMillis = match * millisecondsPerSecond;
    const instant = new Date(afterMillis).toISOString().replace(".000Z", "Z");
    const localTime = new Date((match + offset) * millisecondsPerSecond)
      .toISOString()
      .replace("T", " ")
      .replace(".000Z", " " + formatUtcOffset(offset));
    matches.push({ instant, localTime });
  }
  return matches.length ? { kind: "match", matches } : { kind: "noMatch" };
}

export function previewSpringCron(
  expressions: { after: string; before?: string },
  zone: string,
  reference: string,
): PreviewReport {
  const offsetAt = createZoneOffsetLookup(zone);
  if (!offsetAt) return { kind: "invalidZone" };
  const referenceMillis = parseReferenceInstant(reference);
  if (referenceMillis === undefined) return { kind: "invalidReference" };
  return {
    kind: "results",
    after: previewExpression(expressions.after, offsetAt, referenceMillis),
    before:
      expressions.before === undefined
        ? undefined
        : previewExpression(expressions.before, offsetAt, referenceMillis),
  };
}
