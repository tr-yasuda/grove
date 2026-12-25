// Display local wall time, retain UTC epoch milliseconds in persistence.
export function createClock(locale: "en-GB" | "ja-JP", timeZone?: string) {
  const formatter = new Intl.DateTimeFormat(locale, {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  return (epochMillis: number) => formatter.format(epochMillis);
}
