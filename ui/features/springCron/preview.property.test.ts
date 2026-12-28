import { fc, test } from "@fast-check/vitest";
import { expect } from "vitest";
import { propertySettings } from "../../../test/properties/settings.ts";
import { previewSpringCron } from "./preview.ts";

test.prop(
  [
    fc.uniqueArray(fc.integer({ min: 0, max: 59 }), {
      minLength: 1,
      maxLength: 8,
    }),
    fc.integer({ min: -1_080, max: 1_080 }),
    fc.integer({ min: -86_400_000, max: 86_400_000 }),
  ],
  propertySettings(100),
)(
  "列挙した秒にだけ実行し、タイムゾーンを反映した基準時刻の直後3件を表示する",
  (allowedSeconds, offsetMinutes, referenceDelta) => {
    const base = Date.UTC(2026, 11, 31, 23, 59, 30);
    const reference = base + referenceDelta;
    const offsetMagnitude = Math.abs(offsetMinutes);
    const hours = String(Math.floor(offsetMagnitude / 60)).padStart(2, "0");
    const minutes = String(offsetMagnitude % 60).padStart(2, "0");
    const offset = (offsetMinutes < 0 ? "-" : "+") + hours + ":" + minutes;
    const toInstant = (epoch: number) =>
      new Date(epoch).toISOString().replace(".000Z", "Z");
    const expected = [];
    for (
      let candidate = Math.floor(reference / 1_000) * 1_000 + 1_000;
      expected.length < 3;
      candidate += 1_000
    ) {
      const local = new Date(candidate + offsetMinutes * 60_000);
      if (allowedSeconds.includes(local.getUTCSeconds()))
        expected.push({
          instant: toInstant(candidate),
          localTime:
            local.toISOString().slice(0, 19).replace("T", " ") +
            " UTC" +
            offset,
        });
    }
    const result = previewSpringCron(
      { after: allowedSeconds.join(",") + " * * * * *" },
      "GMT" + offset,
      toInstant(reference),
    );
    expect(result).toEqual({
      kind: "results",
      after: { kind: "match", matches: expected },
    });
  },
);
