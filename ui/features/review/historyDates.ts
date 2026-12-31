export function authorDayFormatter(timeZone: string) {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
}

export function inAuthorDateRange(
  timestamp: string,
  format: Intl.DateTimeFormat,
  from: string,
  through: string,
) {
  const ms = Date.parse(timestamp);
  if (!Number.isFinite(ms)) return false;
  const day = Number(format.format(ms).replaceAll("-", ""));
  return (
    day >= Number(from.replaceAll("-", "")) &&
    (!through || day <= Number(through.replaceAll("-", "")))
  );
}
