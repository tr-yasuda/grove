import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const app = resolve(process.argv[2]);
const { findAngularJsControllers, findCustomElementRegistrations } =
  await import(
    pathToFileURL(join(app, "out/modules/editor/htmlRegistrationSearch.js"))
      .href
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
  const angularSource = '<main data-ng-controller="&#79;rders as vm"></main>';
  await writeFile(
    join(cwd, "orders.js"),
    'var app = angular.module("orders");\napp.controller("Orders", Orders);\n',
  );
  const angular = await findAngularJsControllers(
    cwd,
    "stage",
    {
      path: "index.html",
      version: "0".repeat(64),
      source: angularSource,
      cursor: angularSource.indexOf("&#79;") + 1,
    },
    AbortSignal.timeout(10_000),
  );
  assert.equal(angular.kind, "matches");
  assert.equal(angular.incomplete, false);
  assert.deepEqual(
    angular.locations.map(({ path, line, column }) => [path, line, column]),
    [["orders.js", 2, 1]],
  );
  process.stdout.write("PASS 配布版のワーカーで HTML が参照する登録先を検索\n");
} finally {
  await rm(cwd, { recursive: true, force: true });
}
