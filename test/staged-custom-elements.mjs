import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const app = resolve(process.argv[2]);
const { findCustomElementRegistrations } = await import(
  pathToFileURL(join(app, "out/modules/editor/customElementSearch.js")).href
);
const cwd = await mkdtemp(
  join(await realpath(tmpdir()), "grove-staged-custom-elements-"),
);
try {
  execFileSync("git", ["init", "-q"], { cwd });
  const source = "<x-card></x-card>";
  await writeFile(join(cwd, "index.html"), source);
  await writeFile(
    join(cwd, "card.ts"),
    'class Card extends HTMLElement {}\ncustomElements.define("x-card", Card);\n',
  );
  execFileSync("git", ["add", "--force", "--", "card.ts"], { cwd });
  const result = await findCustomElementRegistrations(
    cwd,
    "stage",
    { path: "index.html", version: "0".repeat(64), source, cursor: 3 },
    AbortSignal.timeout(10_000),
  );
  assert.equal(result.kind, "matches");
  assert.equal(result.incomplete, false);
  assert.deepEqual(
    result.locations.map(({ path, line, column }) => [path, line, column]),
    [["card.ts", 2, 1]],
  );
  process.stdout.write("PASS 配布版のワーカーでカスタム要素の登録を検索\n");
} finally {
  await rm(cwd, { recursive: true, force: true });
}
