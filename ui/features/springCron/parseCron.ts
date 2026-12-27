const macros = new Map([
  ["@yearly", "0 0 0 1 1 *"],
  ["@annually", "0 0 0 1 1 *"],
  ["@monthly", "0 0 0 1 * *"],
  ["@weekly", "0 0 0 * * 0"],
  ["@daily", "0 0 0 * * *"],
  ["@midnight", "0 0 0 * * *"],
  ["@hourly", "0 0 * * * *"],
]);

export type DayFieldError = "invalidExpression" | "unsupportedExpression";

export type MonthDayRule =
  | { kind: "values"; days: number[] }
  | { kind: "lastDay"; offset: number }
  | { kind: "lastWeekday" }
  | { kind: "nearestWeekday"; day: number };
export type WeekdayRule =
  | { kind: "values"; weekdays: number[] }
  | { kind: "last"; weekday: number }
  | { kind: "nth"; weekday: number; ordinal: number };

export type CronSchedule = {
  months: readonly number[];
  monthDays: readonly MonthDayRule[];
  weekdays: readonly WeekdayRule[];
  hours: readonly number[];
  minutes: readonly number[];
  seconds: readonly number[];
};

const monthNames = "JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC";
const weekdayNames = "MON|TUE|WED|THU|FRI|SAT|SUN";

function replaceNames(field: string, names: string) {
  const values = names.split("|");
  return field
    .toUpperCase()
    .replace(new RegExp(names, "g"), (name) =>
      String(values.indexOf(name) + 1),
    );
}

const javaIntegerMax = 2_147_483_647;
const parts = /^(\*|\+?\d+)(?:-(\+?\d+))?(?:\/(\+?\d+))?$/;

function fieldValues(
  field: string,
  min: number,
  max: number,
  weekday = false,
): number[] | undefined {
  const values = new Set<number>();
  for (const item of field.split(",")) {
    const match = parts.exec(item);
    if (!match) return;
    const [, start, end, increment] = match;
    if (start === "*" && end) return;
    let first = start === "*" ? min : Number(start);
    const last = end ? Number(end) : start === "*" || increment ? max : first;
    const step = increment ? Number(increment) : 1;
    if (weekday && end && first === 7) first = 0;
    if (
      first < (weekday ? 0 : min) ||
      last > max ||
      first > last ||
      step < 1 ||
      step > javaIntegerMax
    )
      return;
    for (let value = first; value <= last; value += step) {
      values.add(weekday ? value % 7 : value);
    }
  }
  return [...values].sort((left, right) => left - right);
}

function parseMonthDays(field: string): MonthDayRule[] | DayFieldError {
  const rules: MonthDayRule[] = [];
  const special = /[LW]/.test(field);
  for (const part of special ? new Set(field.split(",")) : [field]) {
    const last = /^L(?:-(\d+))?$/.exec(part);
    const nearest = /^(\+?\d+)W$/.exec(part);
    if (last) {
      const offset = Number(last[1] ?? 0);
      if (last[1] && (offset === 0 || offset > javaIntegerMax))
        return "invalidExpression";
      // These offsets can cross into the previous month in February.
      if (offset >= 28) return "unsupportedExpression";
      rules.push({ kind: "lastDay", offset });
    } else if (part === "LW") {
      rules.push({ kind: "lastWeekday" });
    } else if (nearest) {
      const day = Number(nearest[1]);
      if (day < 1 || day > 31) return "invalidExpression";
      // Spring can skip a month or return different days depending on the seed
      // when the requested day is absent or the weekday lies in the next month.
      if (day >= 28) return "unsupportedExpression";
      rules.push({ kind: "nearestWeekday", day });
    } else {
      const days = fieldValues(part === "?" ? "*" : part, 1, 31);
      if (!days) return "invalidExpression";
      rules.push({ kind: "values", days });
    }
  }
  return rules;
}

function parseWeekdays(field: string): WeekdayRule[] | DayFieldError {
  const rules: WeekdayRule[] = [];
  const special = /[L#]/.test(field);
  for (const part of special ? new Set(field.split(",")) : [field]) {
    const last = /^(\+?\d+)L$/.exec(part);
    const nth = /^(\+?\d+)#(\+?\d+)$/.exec(part);
    if (last) {
      const weekday = Number(last[1]);
      if (weekday > 7) return "invalidExpression";
      rules.push({ kind: "last", weekday: weekday % 7 });
    } else if (nth) {
      const weekday = Number(nth[1]);
      const ordinal = Number(nth[2]);
      if (weekday > 7 || ordinal < 1 || ordinal > javaIntegerMax)
        return "invalidExpression";
      if (ordinal > 5) return "unsupportedExpression";
      rules.push({ kind: "nth", weekday: weekday % 7, ordinal });
    } else {
      const weekdays = fieldValues(part === "?" ? "*" : part, 1, 7, true);
      if (!weekdays) return "invalidExpression";
      rules.push({ kind: "values", weekdays });
    }
  }
  return rules;
}

export function parseCron(input: string): CronSchedule | DayFieldError {
  const text = input.trim();
  const expression = macros.get(text.toLowerCase()) ?? text;
  const fields = expression.split(/ +/).map((field) => field.trim());
  if (
    fields.length === 5 ||
    fields.length === 7 ||
    /^@[a-z]+$/i.test(expression)
  )
    return "unsupportedExpression";
  if (fields.length !== 6) return "invalidExpression";

  const [second, minute, hour, monthDay, monthName, weekdayName] = fields;
  const month = replaceNames(monthName, monthNames);
  const weekday = replaceNames(weekdayName, weekdayNames);
  // Spring adds the step to a field value as a signed int. Overflow can set
  // additional bits instead of stopping at the end of the range.
  for (const field of [second, minute, hour, monthDay, month, weekday]) {
    for (const item of field.split(",")) {
      const step = Number(parts.exec(item)?.[3]);
      if (step > javaIntegerMax - 59 && step <= javaIntegerMax)
        return "unsupportedExpression";
    }
  }

  const seconds = fieldValues(second, 0, 59);
  const minutes = fieldValues(minute, 0, 59);
  const hours = fieldValues(hour, 0, 23);
  const months = fieldValues(month, 1, 12);
  if (!seconds || !minutes || !hours || !months) return "invalidExpression";
  const monthDays = parseMonthDays(monthDay);
  if (typeof monthDays === "string") return monthDays;
  const weekdays = parseWeekdays(weekday);
  if (typeof weekdays === "string") return weekdays;
  return { seconds, minutes, hours, monthDays, months, weekdays };
}
