import { expect } from "vitest";
import { fc, test } from "@fast-check/vitest";
import { propertySettings } from "../../../test/properties/settings.ts";
import { restoreBindings, shortcuts, type Action } from "./keyboard.ts";

const reserved = ["Ctrl+S", "Alt+C", "Ctrl+Tab", "Ctrl+Shift+Tab"];
const commands = Object.keys(shortcuts) as Action[];
const savedBinding = fc.constantFrom(
  ...reserved,
  ...Object.values(shortcuts),
  "Ctrl+Alt+Y",
  "Ctrl+Shift+L",
);
test.prop(
  [fc.dictionary(fc.constantFrom(...commands), savedBinding)],
  propertySettings(200),
)(
  "以前の設定に予約キーや重複が混ざっていても復元後の割り当ては一意で再起動しても変わらない",
  (saved) => {
    const restored = restoreBindings(saved);
    expect(new Set(Object.keys(restored))).toEqual(new Set(commands));
    for (const [action, binding] of Object.entries(shortcuts))
      if (binding)
        expect(restored).toHaveProperty(
          action,
          expect.stringMatching(/^(Ctrl|Alt)\+./),
        );
    const assigned = Object.values(restored).filter(Boolean);
    expect(new Set(assigned).size).toBe(assigned.length);
    expect(assigned.filter((binding) => reserved.includes(binding))).toEqual(
      [],
    );
    expect(restoreBindings(restored)).toEqual(restored);
    const expected = {
      ...shortcuts,
      ...Object.fromEntries(
        Object.entries(saved).filter(([, binding]) => binding !== ""),
      ),
    };
    const requested = Object.values(expected).filter(Boolean);
    if (
      new Set(requested).size === requested.length &&
      Object.values(saved).every((binding) => !reserved.includes(binding))
    )
      expect(restored).toEqual(expected);
  },
);

test.prop(
  [
    fc.shuffledSubarray(
      commands.filter((command) => shortcuts[command] !== ""),
      { minLength: 4, maxLength: 4 },
    ),
    fc.constantFrom(...reserved, "Enter", "Shift+Y"),
  ],
  propertySettings(100),
)(
  "予約キーや無効な割り当てを戻すとき、連鎖して競合する操作の既定値と無関係なカスタムキーを保つ",
  ([first, second, third, unrelated], invalid) => {
    const custom = "Ctrl+Alt+Y";
    const saved = {
      [first]: invalid,
      [second]: shortcuts[first],
      [third]: shortcuts[second],
      [unrelated]: custom,
    };
    expect(restoreBindings(saved)).toEqual({
      ...shortcuts,
      [unrelated]: custom,
    });
  },
);
