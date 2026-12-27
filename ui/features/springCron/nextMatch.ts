import { matchesDate } from "./matchesDate.ts";
import type { CronSchedule } from "./parseCron.ts";
import {
  millisecondsPerSecond,
  secondsPerDay,
  secondsPerHour,
} from "./zonedTime.ts";

// The Gregorian calendar repeats every 400 years, including leap days and weekdays.
const gregorianCycleDays = 146_097;
// Offset transitions in the reference JDK's IANA database are more than 6 hours apart.
const offsetSampleSeconds = 6 * secondsPerHour;

function nextTimeOnDate(schedule: CronSchedule, earliestSecond: number) {
  for (const hour of schedule.hours) {
    const hourStart = hour * secondsPerHour;
    if (hourStart + secondsPerHour <= earliestSecond) continue;
    for (const minute of schedule.minutes) {
      const minuteStart = hourStart + minute * 60;
      if (minuteStart + 60 <= earliestSecond) continue;
      for (const second of schedule.seconds) {
        if (minuteStart + second >= earliestSecond) return minuteStart + second;
      }
    }
  }
}

function offsetChange(
  start: number,
  limit: number,
  offset: number,
  offsetAt: (seconds: number) => number,
) {
  while (limit - start > 1) {
    const middle = Math.floor((start + limit) / 2);
    if (offsetAt(middle) === offset) start = middle;
    else limit = middle;
  }
  return limit;
}

function nextMatchOnDate(
  schedule: CronSchedule,
  day: number,
  firstEligibleInstant: number,
  best: number,
  offsetAt: (seconds: number) => number,
) {
  // All IANA offsets are within ±24 hours of UTC, including date-line changes.
  const dayEnd = day + secondsPerDay;
  const limit = dayEnd + secondsPerDay;
  let firstMatch = best;
  let start = Math.max(
    day - secondsPerDay,
    firstEligibleInstant - secondsPerDay,
  );
  while (start < limit) {
    const offset = offsetAt(start);
    // Intersect the local date with a constant-offset interval. A gap has no
    // interval for its wall times and a fold has two, in instant order.
    let end = Math.min(start + offsetSampleSeconds, limit);
    if (offsetAt(end) !== offset) {
      end = offsetChange(start, end, offset, offsetAt);
      const nextOffset = offsetAt(end);
      const localBefore = end + offset;
      const localAfter = end + nextOffset;
      if (
        end < best &&
        firstEligibleInstant < dayEnd - Math.min(offset, nextOffset) &&
        Math.min(localBefore, localAfter) < dayEnd &&
        Math.max(localBefore, localAfter) > day
      ) {
        if (localBefore === day && localAfter === dayEnd) {
          if (
            schedule.monthDays.some((rule) => rule.kind !== "values") ||
            schedule.weekdays.some((rule) => rule.kind !== "values")
          )
            return "skippedDate";
        } else if (
          Math.abs(nextOffset - offset) !== secondsPerHour ||
          localBefore % secondsPerHour !== 0 ||
          localAfter % secondsPerHour !== 0 ||
          localBefore % secondsPerDay === 0 ||
          localAfter % secondsPerDay === 0
        ) {
          // Spring can skip matches or even return an earlier instant across
          // these transitions. Inspect the whole date before returning a match.
          return "unsupportedOffsetChange";
        }
      }
    }

    const wallSecond = Math.max(
      0,
      Math.max(start, firstEligibleInstant) + offset - day,
    );
    if (start < firstMatch) {
      const candidate = nextTimeOnDate(schedule, wallSecond);
      if (candidate !== undefined) {
        const instant = day + candidate - offset;
        if (instant < end) firstMatch = Math.min(firstMatch, instant);
      }
    }
    start = end;
  }
  return firstMatch;
}

export function nextMatchingSecond(
  schedule: CronSchedule,
  referenceMillis: number,
  offsetAt: (seconds: number) => number,
):
  | number
  | undefined
  | "skippedDate"
  | "unsupportedOffsetChange"
  | "unsupportedFirstWeekday" {
  const firstEligibleInstant =
    Math.floor(referenceMillis / millisecondsPerSecond) + 1;
  const firstDay =
    (Math.floor(firstEligibleInstant / secondsPerDay) - 1) * secondsPerDay;
  // Allow both UTC offsets at the ends of the local-calendar search window.
  const endOfSearch = firstDay + (gregorianCycleDays + 3) * secondsPerDay;
  let best = Number.POSITIVE_INFINITY;
  for (
    let day = firstDay;
    day < endOfSearch && day - secondsPerDay < best;
    day += secondsPerDay
  ) {
    const date = new Date(day * millisecondsPerSecond);
    if (matchesDate(schedule, date)) {
      const candidate = nextMatchOnDate(
        schedule,
        day,
        firstEligibleInstant,
        best,
        offsetAt,
      );
      if (typeof candidate === "string") return candidate;
      // Spring can skip Monday 3rd for 1W when it starts evaluating the
      // day-of-month field on Sunday 2nd, including after adjusting weekdays.
      if (
        candidate < best &&
        date.getUTCDate() === 3 &&
        date.getUTCDay() === 1 &&
        schedule.monthDays.some(
          (rule) => rule.kind === "nearestWeekday" && rule.day === 1,
        )
      )
        return "unsupportedFirstWeekday";
      best = candidate;
    }
  }
  return Number.isFinite(best) ? best : undefined;
}
