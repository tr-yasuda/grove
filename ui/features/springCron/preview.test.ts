import { expect, test } from "vitest";
import { previewSpringCron } from "./preview.ts";

const utcReference = "2026-12-01T00:00:00Z";

function preview(expression: string, zone: string, reference: string) {
  const result = previewSpringCron({ after: expression }, zone, reference);
  return result.kind === "results" ? result.after : result;
}

// Expected values were checked against Spring Framework 6.2.19 CronExpression.next.
test.each([
  [
    "0 0 0 13 * FRI",
    "UTC",
    utcReference,
    "2027-08-13T00:00:00Z",
    "2027-08-13 00:00:00 UTC+00:00",
  ],
  [
    "0 0 0 ? * 0",
    "UTC",
    utcReference,
    "2026-12-06T00:00:00Z",
    "2026-12-06 00:00:00 UTC+00:00",
  ],
  [
    "0 0 0 ? * 7",
    "UTC",
    utcReference,
    "2026-12-06T00:00:00Z",
    "2026-12-06 00:00:00 UTC+00:00",
  ],
  [
    "0 0 0 * * */2",
    "UTC",
    utcReference,
    "2026-12-02T00:00:00Z",
    "2026-12-02 00:00:00 UTC+00:00",
  ],
  [
    "0 0 0 * * 0/2",
    "UTC",
    utcReference,
    "2026-12-03T00:00:00Z",
    "2026-12-03 00:00:00 UTC+00:00",
  ],
  [
    "@MONTHLY",
    "Asia/Tokyo",
    "2026-11-30T15:00:00Z",
    "2026-12-31T15:00:00Z",
    "2027-01-01 00:00:00 UTC+09:00",
  ],
  [
    "0 0 0 13 * FRI",
    "Asia/Tokyo",
    "2026-12-01T09:00:00+09:00",
    "2027-08-12T15:00:00Z",
    "2027-08-13 00:00:00 UTC+09:00",
  ],
  [
    "@daily",
    "GMT+05:30",
    utcReference,
    "2026-12-01T18:30:00Z",
    "2026-12-02 00:00:00 UTC+05:30",
  ],
  [
    "@daily",
    "GMT+18:00",
    utcReference,
    "2026-12-01T06:00:00Z",
    "2026-12-02 00:00:00 UTC+18:00",
  ],
  [
    "@daily",
    "Asia/Kolkata",
    utcReference,
    "2026-12-01T18:30:00Z",
    "2026-12-02 00:00:00 UTC+05:30",
  ],
  [
    "@daily",
    "Europe/Kyiv",
    utcReference,
    "2026-12-01T22:00:00Z",
    "2026-12-02 00:00:00 UTC+02:00",
  ],
  [
    "@daily",
    "America/Nuuk",
    utcReference,
    "2026-12-01T02:00:00Z",
    "2026-12-01 00:00:00 UTC-02:00",
  ],
  [
    "@daily",
    "Etc/UTC",
    utcReference,
    "2026-12-02T00:00:00Z",
    "2026-12-02 00:00:00 UTC+00:00",
  ],
  [
    "0 30 2 * * *",
    "America/New_York",
    "2026-03-07T07:30:00Z",
    "2026-03-09T06:30:00Z",
    "2026-03-09 02:30:00 UTC-04:00",
  ],
  [
    "0 30 1 * * *",
    "America/New_York",
    "2026-11-01T05:29:59Z",
    "2026-11-01T05:30:00Z",
    "2026-11-01 01:30:00 UTC-04:00",
  ],
  [
    "0 30 1 * * *",
    "America/New_York",
    "2026-11-01T05:30:00Z",
    "2026-11-01T06:30:00Z",
    "2026-11-01 01:30:00 UTC-05:00",
  ],
  [
    "0 0 0 * * *",
    "Pacific/Apia",
    "2011-12-29T10:00:00Z",
    "2011-12-30T10:00:00Z",
    "2011-12-31 00:00:00 UTC+14:00",
  ],
  [
    "* * * * * *",
    "UTC",
    "2026-12-01T00:00:00.999999999Z",
    "2026-12-01T00:00:01Z",
    "2026-12-01 00:00:01 UTC+00:00",
  ],
])(
  "式 %s とタイムゾーン %s から %s より後の時刻を得る",
  (expression, zone, reference, instant, localTime) => {
    const result = preview(expression, zone, reference);
    expect(result.kind === "match" && result.matches[0]).toEqual({
      instant,
      localTime,
    });
  },
);

test.each([
  ["-", "disabled"],
  [" - ", "invalidExpression"],
  ["${jobs.daily}", "runtimeExpression"],
  ["#{@job.schedule}", "runtimeExpression"],
  ["0 0 * * *", "unsupportedExpression"],
  ["0 0 0 1 1 ? 2028", "unsupportedExpression"],
  ["@reboot", "unsupportedExpression"],
  ["1/2147483647 * * * * *", "unsupportedExpression"],
  ["0 0 0 * * MON/2147483647", "unsupportedExpression"],
  ["0 0 0 * * /2147483647", "invalidExpression"],
  ["0 0 0 31 FEB *", "noMatch"],
  ["0 0 24 * * *", "invalidExpression"],
  ["0 0 0 * * FRI-MON", "invalidExpression"],
  ["0 0 0 * * */0", "invalidExpression"],
  ["0 0 0 *-3 * *", "invalidExpression"],
  ["0 0 0 0 * *", "invalidExpression"],
  ["0 0 0 L-0 * *", "invalidExpression"],
  ["0 0 0 0W * *", "invalidExpression"],
  ["0 0 0 32W * *", "invalidExpression"],
  ["0 0 0 ? * 8L", "invalidExpression"],
  ["0 0 0 ? * 8#1", "invalidExpression"],
  ["0 0 0 ? * MON#0", "invalidExpression"],
  ["0 0 0 ? * MON#2147483648", "invalidExpression"],
  ["0 0 0 ? * FUNDAY", "invalidExpression"],
  ["0 0 0 ? 3/2147483648 *", "invalidExpression"],
])("式 %s の状態を %s と判定する", (expression, kind) => {
  expect(preview(expression, "UTC", utcReference)).toEqual({ kind });
});

test.each([
  "",
  "EST",
  "america/new_york",
  "asia/kolkata",
  "Mars/Olympus",
  "GMT+18:01",
  "GMT-23:59",
])("タイムゾーン %s で次の一致を表示しない", (zone) => {
  expect(preview("@daily", zone, utcReference)).toEqual({
    kind: "invalidZone",
  });
});

test.each([
  "",
  "2026-02-30T00:00:00Z",
  "2026-11-01T01:30:00",
  "2026-12-01T00:00:00+18:01",
])("基準時刻 %s を実行環境のタイムゾーンで補わない", (reference) => {
  expect(preview("@daily", "America/New_York", reference)).toEqual({
    kind: "invalidReference",
  });
});

test.each([
  ["0 0 0 L * *", "2028-01-31T00:00:00Z", "2028-02-29T00:00:00Z"],
  ["0 0 0 L-3 * *", "2028-01-31T00:00:00Z", "2028-02-26T00:00:00Z"],
  ["0 0 0 LW * *", "2026-01-01T00:00:00Z", "2026-01-30T00:00:00Z"],
  ["0 0 0 1W * *", "2026-02-01T00:00:00Z", "2026-02-02T00:00:00Z"],
  ["0 0 0 8W * *", "2026-08-01T00:00:00Z", "2026-08-07T00:00:00Z"],
  ["0 0 0 LW * *", "2026-05-01T00:00:00Z", "2026-05-29T00:00:00Z"],
  ["0 0 0 ? FEB 7-2", "2026-02-01T00:00:00Z", "2026-02-02T00:00:00Z"],
  ["0 0 0 29 FEB *", "1999-01-01T00:00:00Z", "2000-02-29T00:00:00Z"],
  ["0 0 0 * * FRIL", "2026-01-01T00:00:00Z", "2026-01-30T00:00:00Z"],
  ["0 0 0 ? * MON#5", "2026-01-01T00:00:00Z", "2026-03-30T00:00:00Z"],
  ["0 0 0 L * FRI", "2026-01-01T00:00:00Z", "2026-07-31T00:00:00Z"],
  ["0 0 0 13 * FRI#2", "2026-01-01T00:00:00Z", "2026-02-13T00:00:00Z"],
  ["0 0 0 L,1 * *", "2026-01-01T00:00:00Z", "2026-01-31T00:00:00Z"],
  ["0 0 0 * * FRIL,MON#1", "2026-01-01T00:00:00Z", "2026-01-05T00:00:00Z"],
])("日付指定 %s を %s より後で評価する", (expression, reference, instant) => {
  const result = preview(expression, "UTC", reference);
  expect(result.kind === "match" && result.matches[0]?.instant).toBe(instant);
});

test.each(["0 0 0 L-28 * *", "0 0 0 31W * *", "0 0 0 * * MON#6"])(
  "Grove が扱わない月境界の指定 %s で一致を表示しない",
  (expression) => {
    expect(preview(expression, "UTC", utcReference)).toEqual({
      kind: "unsupportedExpression",
    });
  },
);

test("タイムゾーン変更で日付が消えた場合に特殊な日付指定の一致を表示しない", () => {
  expect(
    preview("0 0 0 LW * *", "Pacific/Apia", "2011-12-30T06:00:00Z"),
  ).toEqual({
    kind: "skippedDate",
  });
});

test("同じ基準とタイムゾーンで変更前後を求め、二重になる現地時刻を区別する", () => {
  const report = previewSpringCron(
    { before: "-", after: "0 30 1 * * *" },
    "America/New_York",
    "2026-11-01T05:29:59Z",
  );
  expect(report).toEqual({
    kind: "results",
    before: { kind: "disabled" },
    after: {
      kind: "match",
      matches: [
        {
          instant: "2026-11-01T05:30:00Z",
          localTime: "2026-11-01 01:30:00 UTC-04:00",
        },
        {
          instant: "2026-11-01T06:30:00Z",
          localTime: "2026-11-01 01:30:00 UTC-05:00",
        },
        {
          instant: "2026-11-02T06:30:00Z",
          localTime: "2026-11-02 01:30:00 UTC-05:00",
        },
      ],
    },
  });
});

test.each([
  ["0 30 1 * * *", "Australia/Lord_Howe", "2026-04-04T14:44:59Z"],
  ["0 0 1 * * *", "Australia/Lord_Howe", "2026-04-04T14:14:59Z"],
  ["0 30 * * * *", "Australia/Lord_Howe", "2026-10-03T15:00:00Z"],
  ["0 45 3 * * *", "Pacific/Chatham", "2026-09-26T13:14:59Z"],
  ["0 30 0 * * *", "America/Havana", "2025-11-01T04:59:59Z"],
])(
  "式 %s を %s の未対応のオフセット変更日に計算しない",
  (expression, zone, reference) => {
    expect(preview(expression, zone, reference)).toEqual({
      kind: "unsupportedOffsetChange",
    });
  },
);

test("大きな式を評価する前に入力の上限を返す", () => {
  expect(
    preview(
      "0 0 0 " + "31,".repeat(50_000) + "L-27 FEB *",
      "UTC",
      utcReference,
    ),
  ).toEqual({
    kind: "expressionTooLong",
  });
});

test.each([
  ["0 0 0 1W * *", "2026-08-02T00:00:00Z"],
  ["0 0 0 1W * SUN,MON", "2026-08-01T00:00:00Z"],
  ["0 0 0 1W AUG SUN,MON", "2026-07-31T00:00:00Z"],
])(
  "式 %s の 1W が土曜に始まる月の3日なら一致を表示しない",
  (expression, reference) => {
    expect(preview(expression, "UTC", reference)).toEqual({
      kind: "unsupportedFirstWeekday",
    });
  },
);
