import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { replacementSession } from "./fixtures/replacement.ts";

it("長い行の表示を制限しても行全体の一致箇所を置換する", async (context) => {
  const {
    service,
    session: { id, cwd },
  } = await replacementSession(context);
  const name = "dense.txt";
  const path = join(cwd, name);
  const count = 1024 * 1024;
  writeFileSync(path, "x".repeat(count) + "\r\n終わり");
  const { matches } = await service.api.searchText(id, "x");
  const plan = await service.api.previewTextReplacement(id, {
    query: "x",
    replacement: "y",
    rows: matches.map(({ path, line, version, identity }) => ({
      path,
      line,
      version,
      identity,
    })),
  });
  const [change] = plan.files[0].changes;
  expect(change).toMatchObject({ line: 1, count, excerpt: true });
  expect(change.before.length).toBeLessThan(1100);
  expect(change.after.length).toBeLessThan(1100);
  await service.api.applyTextReplacement(id, plan.key);
  expect(readFileSync(path, "utf8")).toBe("y".repeat(count) + "\r\n終わり");
});
