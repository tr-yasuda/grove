import { expect, it } from "vitest";
import { createClock } from "./time.ts";
it.each(["ja-JP", "en-GB"] as const)(
  "%sで現地の午前0時を24時表記にせず表示する",
  (locale) => {
    const clock = createClock(locale, "Asia/Tokyo");
    const midnight = Date.parse("2026-12-31T15:00:00Z");
    expect(clock(midnight - 1)).toBe("23:59:59");
    expect(clock(midnight)).toBe("00:00:00");
  },
);
it("夏時間への切り替えを時刻表示に反映する", () => {
  const clock = createClock("en-GB", "Europe/London");
  expect(clock(Date.parse("2026-03-29T00:59:59Z"))).toBe("00:59:59");
  expect(clock(Date.parse("2026-03-29T01:00:00Z"))).toBe("02:00:00");
});
