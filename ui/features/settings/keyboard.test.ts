import { expect, it } from "vitest";
import { restoreBindings } from "./keyboard.ts";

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

it("周辺のファイルを開くキーは既存の割り当てを保ったまま追加できる", () => {
  expect(restoreBindings(null)["Open nearby files"]).toBe("");
  const restored = restoreBindings({ Review: "Ctrl+Alt+O" });
  expect(restored.Review).toBe("Ctrl+Alt+O");
  expect(restored["Open nearby files"]).toBe("");
  expect(restoreBindings(restored)).toEqual(restored);

  const reassigned = { ...restored, "Open nearby files": "Ctrl+Alt+B" };
  expect(restoreBindings(reassigned)).toEqual(reassigned);
});
