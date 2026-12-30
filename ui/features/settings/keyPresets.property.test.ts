import { fc, test } from "@fast-check/vitest";
import { expect } from "vitest";
import { propertySettings } from "../../../test/properties/settings.ts";
import { restoreBindings, shortcuts } from "./keyboard.ts";
import { restorePresetAliases } from "./keyPresets.ts";

const options = [
  { action: "Commands", binding: "Ctrl+3" },
  { action: "Search everywhere", binding: "Ctrl+T" },
  { action: "Find in worktree", binding: "Ctrl+Shift+F" },
] as const;
const actions = fc.constantFrom(...Object.keys(shortcuts));
const keys = fc.constantFrom(
  ...options.map((option) => option.binding),
  "Ctrl+Q",
  "Ctrl+S",
  "Ctrl+Shift+R",
  "Ctrl+K",
  "Alt+C",
  "",
);
const savedAlias = fc.oneof(
  fc.constantFrom(...options),
  fc.record({ action: actions, binding: keys }),
  fc.jsonValue(),
);

test.prop(
  [fc.dictionary(actions, keys), fc.array(savedAlias)],
  propertySettings(200),
)(
  "保存した追加キーが重複・破損しても元の設定を優先し、本人が追加した有効な候補だけを一度ずつ復元する",
  (saved, aliases) => {
    const primary = restoreBindings(saved);
    const before = { ...primary };
    const expected = options.filter(
      ({ action, binding }) =>
        !Object.values(primary).includes(binding) &&
        aliases.some(
          (value) =>
            value !== null &&
            typeof value === "object" &&
            "action" in value &&
            "binding" in value &&
            value.action === action &&
            value.binding === binding,
        ),
    );
    const restored = restorePresetAliases(aliases, primary);
    expect(primary).toEqual(before);
    expect(restored).toHaveLength(expected.length);
    expect(restored).toEqual(expect.arrayContaining(expected));
    expect(restorePresetAliases(restored, primary)).toEqual(restored);
  },
);
