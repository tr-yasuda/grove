import type { CronSchedule } from "./parseCron.ts";

const daysInMonth = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function monthLength(year: number, month: number) {
  if (month === 1 && year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0))
    return 29;
  return daysInMonth[month];
}

function nearestWeekday(day: number, weekday: number) {
  if (weekday === 0) return day + 1;
  if (weekday === 6) return day === 1 ? day + 2 : day - 1;
  return day;
}

export function matchesDate(schedule: CronSchedule, date: Date) {
  const month = date.getUTCMonth();
  if (!schedule.months.includes(month + 1)) return false;
  const day = date.getUTCDate();
  const weekday = date.getUTCDay();
  const lastDay = monthLength(date.getUTCFullYear(), month);
  const matchesMonthDay = schedule.monthDays.some((rule) => {
    switch (rule.kind) {
      case "values":
        return rule.days.includes(day);
      case "lastDay":
        return day === lastDay - rule.offset;
      case "lastWeekday": {
        const lastWeekday = (weekday + lastDay - day) % 7;
        const daysBack = lastWeekday === 0 ? 2 : lastWeekday === 6 ? 1 : 0;
        return day === lastDay - daysBack;
      }
      case "nearestWeekday": {
        const firstWeekday = (weekday + 7 - ((day - 1) % 7)) % 7;
        const requestedWeekday = (firstWeekday + rule.day - 1) % 7;
        return day === nearestWeekday(rule.day, requestedWeekday);
      }
    }
  });
  return (
    matchesMonthDay &&
    schedule.weekdays.some((rule) => {
      switch (rule.kind) {
        case "values":
          return rule.weekdays.includes(weekday);
        case "last":
          return weekday === rule.weekday && day + 7 > lastDay;
        case "nth":
          return (
            weekday === rule.weekday && Math.ceil(day / 7) === rule.ordinal
          );
      }
    })
  );
}
