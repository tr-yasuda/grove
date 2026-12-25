import { expect } from "vitest";
import { fc, test } from "@fast-check/vitest";
import { fitWindow } from "./windowBounds.ts";
import { propertySettings } from "../../test/properties/settings.ts";
const coordinate = fc.integer({ min: -20000, max: 20000 });
const length = fc.integer({ min: 1, max: 16384 });
const rectangle = fc.record({
  x: coordinate,
  y: coordinate,
  width: length,
  height: length,
});
test.prop([rectangle, rectangle], propertySettings(100))(
  "画面の原点、解像度、保存時の位置が変わっても画面内に収まり、補正を繰り返しても動かない",
  (area, previous) => {
    const fitted = fitWindow(area, [], previous);
    expect(fitted.x).toBeGreaterThanOrEqual(area.x);
    expect(fitted.y).toBeGreaterThanOrEqual(area.y);
    expect(fitted.x + fitted.width).toBeLessThanOrEqual(area.x + area.width);
    expect(fitted.y + fitted.height).toBeLessThanOrEqual(area.y + area.height);
    expect(fitWindow(area, [], fitted)).toEqual(fitted);
  },
);
