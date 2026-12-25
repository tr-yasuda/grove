import { expect, it } from "vitest";
import { FileSlots } from "./fileSlots.ts";
it("変化のないスナップショットは再送せず、削除・置換されたパスは選択できない", () => {
  const slots = new FileSlots();
  const alpha = ["a"],
    bravo = ["b"];
  const initial = slots.select(alpha);
  const second = slots.select(bravo);
  expect(initial.slot).not.toBe(second.slot);
  expect(slots.select(alpha)).toEqual({ slot: initial.slot });
  expect(slots.select(bravo)).toEqual({ slot: second.slot });
  const updated = slots.select(["c"]);
  expect(updated.files).toEqual(["c"]);
  expect(slots.select(alpha).files).toEqual(["a"]);
});
