import { expect, it } from "vitest";
import { fc, test } from "@fast-check/vitest";
import { propertySettings } from "../../../test/properties/settings.ts";
import { restoreBindings, shortcuts } from "./keyboard.ts";

const reserved = ["Ctrl+S", "Alt+C", "Ctrl+Tab", "Ctrl+Shift+Tab"];
const commands = Object.keys(shortcuts);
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
    expect(Object.keys(restored)).toEqual(commands);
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

it("既定キーがない検索操作は個別に復元し、衝突したキーは一つの操作にだけ残す", () => {
  const saved = {
    "Find in worktree": "Ctrl+Alt+Y",
    "TODO & FIXME": "Ctrl+Shift+L",
  };
  expect(restoreBindings(saved)).toMatchObject(saved);
  expect(
    restoreBindings({ ...saved, "Find in worktree": "Ctrl+Shift+L" }),
  ).toMatchObject({ "Find in worktree": "", "TODO & FIXME": "Ctrl+Shift+L" });
});
