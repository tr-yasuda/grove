const hoursPerDay = 24;
export const secondsPerHour = 3600;
export const secondsPerDay = hoursPerDay * secondsPerHour;
export const millisecondsPerSecond = 1000;
const maxJavaOffsetSeconds = 18 * secondsPerHour;

// IANA zone.tab (2026f) names that Node 24's ICU reports under older aliases.
// Compare exact spellings because Java rejects a change in letter case.
const regionNamesWithLegacyAliases = new Set([
  "Africa/Asmara",
  "America/Argentina/Buenos_Aires",
  "America/Argentina/Catamarca",
  "America/Argentina/Cordoba",
  "America/Argentina/Jujuy",
  "America/Argentina/Mendoza",
  "America/Atikokan",
  "America/Indiana/Indianapolis",
  "America/Kentucky/Louisville",
  "America/Nuuk",
  "Asia/Ho_Chi_Minh",
  "Asia/Kathmandu",
  "Asia/Kolkata",
  "Asia/Yangon",
  "Atlantic/Faroe",
  "Europe/Kyiv",
  "Pacific/Chuuk",
  "Pacific/Kanton",
  "Pacific/Pohnpei",
]);

function validOffsetSeconds(hours: string, minutes: string) {
  const seconds = Number(hours) * secondsPerHour + Number(minutes) * 60;
  if (Number(minutes) <= 59 && seconds <= maxJavaOffsetSeconds) return seconds;
}

export function parseReferenceInstant(text: string): number | undefined {
  const match =
    /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d{1,9})?(?:Z|[+-](\d{2}):(\d{2}))$/.exec(
      text,
    );
  if (!match) return;
  if (match[2] && validOffsetSeconds(match[2], match[3]) === undefined) return;
  const localStamp = Date.parse(match[1] + "Z");
  const instant = Date.parse(text);
  if (
    Number.isFinite(instant) &&
    Number.isFinite(localStamp) &&
    new Date(localStamp).toISOString().slice(0, 19) === match[1]
  )
    return instant;
}

export function createZoneOffsetLookup(
  zone: string,
): ((epochSeconds: number) => number) | undefined {
  if (
    zone === "UTC" ||
    zone === "GMT" ||
    zone === "Etc/UTC" ||
    zone === "Etc/GMT"
  )
    return () => 0;
  const fixed = /^GMT([+-])(\d\d):(\d\d)$/.exec(zone);
  if (fixed) {
    const [, sign, hours, minutes] = fixed;
    const seconds = validOffsetSeconds(hours, minutes);
    if (seconds === undefined) return;
    return () => (sign === "-" ? -seconds : seconds);
  }
  // Short IDs can mean different offsets in ICU and Java's TimeZone.
  if (!/^[\w+-]+(?:\/[\w+-]+)+$/.test(zone)) return;
  try {
    const format = new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      timeZoneName: "longOffset",
    });
    // Intl folds case for zone IDs, but Spring's TimeZone lookup does not.
    if (
      format.resolvedOptions().timeZone !== zone &&
      !Intl.supportedValuesOf("timeZone").includes(zone) &&
      !regionNamesWithLegacyAliases.has(zone)
    )
      return;
    return (epochSeconds) => {
      const offset = format
        .formatToParts(epochSeconds * millisecondsPerSecond)
        .find((part) => part.type === "timeZoneName")?.value;
      if (offset === "GMT") return 0;
      const match = /^GMT([+-])(\d\d):(\d\d)(?::(\d\d))?$/.exec(offset ?? "");
      if (!match) throw new RangeError("Unexpected Intl time-zone offset");
      const [, sign, hour, minute, second] = match;
      return (
        (sign === "-" ? -1 : 1) *
        (Number(hour) * secondsPerHour +
          Number(minute) * 60 +
          Number(second ?? 0))
      );
    };
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
  }
}

export function formatUtcOffset(offsetSeconds: number) {
  const stamp = new Date(Math.abs(offsetSeconds) * millisecondsPerSecond)
    .toISOString()
    .split("T")[1];
  return (
    "UTC" +
    (offsetSeconds < 0 ? "-" : "+") +
    stamp.slice(0, offsetSeconds % 60 === 0 ? 5 : 8)
  );
}
