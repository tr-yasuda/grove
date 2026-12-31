import { expect, it } from "vitest";
import { authorDayFormatter, inAuthorDateRange } from "./historyDates.ts";

it("日付をまたいで時計が戻っても、画面と同じ著者日を選ぶ", () => {
  const zone = authorDayFormatter("America/Goose_Bay");
  const times = ["2009-11-01T03:00Z", "2009-11-01T03:05Z", "2009-11-01T04:00Z"];
  const on = (day: string) =>
    times.filter((time) => inAuthorDateRange(time, zone, day, day));
  expect(on("2009-11-01")).toEqual([times[0], times[2]]);
  expect(on("2009-10-31")).toEqual([times[1]]);
});

it("日付が飛んだ現地の一日を指定しても前後の日を含めない", () => {
  const zone = authorDayFormatter("Pacific/Apia");
  const before = "2011-12-30T09:59:59Z";
  const after = "2011-12-30T10:00:00Z";
  expect(inAuthorDateRange(before, zone, "2011-12-30", "")).toBe(false);
  expect(inAuthorDateRange(after, zone, "", "2011-12-30")).toBe(false);
  expect(inAuthorDateRange(after, zone, "2011-12-31", "")).toBe(true);
  expect(inAuthorDateRange(before, zone, "", "2011-12-29")).toBe(true);
  expect(inAuthorDateRange("unknown", zone, "", "2011-12-29")).toBe(false);
});

it("23時間と25時間のどちらの暦日でも、最後の秒までを含める", () => {
  const zone = authorDayFormatter("America/New_York");
  for (const [day, first, last, next] of [
    [
      "2024-03-10",
      "2024-03-10T05:00Z",
      "2024-03-11T03:59:59Z",
      "2024-03-11T04:00Z",
    ],
    [
      "2024-11-03",
      "2024-11-03T04:00Z",
      "2024-11-04T04:59:59Z",
      "2024-11-04T05:00Z",
    ],
  ]) {
    expect(
      [first, last, next].filter((time) =>
        inAuthorDateRange(time, zone, day, day),
      ),
    ).toEqual([first, last]);
  }
});

it("4桁に満たない年と5桁の年を暦順に扱う", () => {
  const zone = authorDayFormatter("UTC");
  expect(inAuthorDateRange("0999-10-01T00:00Z", zone, "1000-01-01", "")).toBe(
    false,
  );
  expect(
    inAuthorDateRange("9999-12-31T23:59:59-07:00", zone, "", "9999-12-31"),
  ).toBe(false);
});
