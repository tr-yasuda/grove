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
    expect(fitted.width).toBeGreaterThanOrEqual(fitted.minWidth);
    expect(fitted.height).toBeGreaterThanOrEqual(fitted.minHeight);
    expect(fitted.minWidth).toBeGreaterThan(0);
    expect(fitted.minHeight).toBeGreaterThan(0);
    expect(fitted.x).toBeGreaterThanOrEqual(area.x);
    expect(fitted.y).toBeGreaterThanOrEqual(area.y);
    expect(fitted.x + fitted.width).toBeLessThanOrEqual(area.x + area.width);
    expect(fitted.y + fitted.height).toBeLessThanOrEqual(area.y + area.height);
    expect(fitWindow(area, [], fitted)).toEqual(fitted);
  },
);

test.prop(
  [
    coordinate,
    coordinate,
    fc.integer({ min: 1020, max: 3840 }),
    fc.integer({ min: 660, max: 2160 }),
    fc.boolean(),
  ],
  propertySettings(100),
)(
  "外部画面に収まるウィンドウを移動せず、外した後は同じ寸法でメイン画面に戻す",
  (x, y, width, height, left) => {
    const primary = { x, y, width: width * 2, height: height * 2 };
    const secondary = { ...primary, x: x + (left ? -1 : 1) * primary.width };
    const frame = { x: secondary.x + 1, y: secondary.y + 1, width, height };
    expect(fitWindow(primary, [primary, secondary], frame)).toMatchObject(
      frame,
    );
    expect(fitWindow(primary, [primary], frame)).toMatchObject({
      x: x + Math.floor(width / 2),
      y: y + Math.floor(height / 2),
      width,
      height,
    });
  },
);
