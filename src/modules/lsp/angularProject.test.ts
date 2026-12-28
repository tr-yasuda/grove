import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "vitest";
import { angularTemplateOwner } from "./angularProject.ts";
import { languageForDocument } from "./documentLanguage.ts";
import { languageServerConfiguration } from "./contracts.ts";

const angular = {
  executable: resolve("ngserver"),
  args: ["--stdio"],
  language: "typescript",
  suffix: ".ts",
  angularProject: "client",
};

test("Angular の対象は指定した相対ディレクトリーと TypeScript・HTML に限る", () => {
  for (const angularProject of [".", "client", "apps/日本語"])
    expect(
      languageServerConfiguration.safeParse({ ...angular, angularProject })
        .success,
    ).toBe(true);
  for (const angularProject of [
    "",
    "../client",
    "client/../other",
    resolve("client"),
    "client\n",
  ])
    expect(
      languageServerConfiguration.safeParse({ ...angular, angularProject })
        .success,
    ).toBe(false);
  expect(
    languageServerConfiguration.safeParse({ ...angular, language: "go" })
      .success,
  ).toBe(false);
  expect(languageForDocument(angular, "client/src/view.html")).toBe("html");
  expect(languageForDocument(angular, "client/src/view.ts")).toBe("typescript");
  expect(languageForDocument(angular, "client/src/view.css")).toBeUndefined();
  expect(
    languageForDocument(angular, "client-other/src/view.html"),
  ).toBeUndefined();
});

test.skipIf(process.platform === "win32")(
  "作業ツリー外やリンクの使用元と、中止された照合を受理しない",
  async (context) => {
    const cwd = await mkdtemp(join(tmpdir(), "grove-angular-owner-"));
    context.onTestFinished(() => rm(cwd, { recursive: true, force: true }));
    const project = join(cwd, "client");
    await mkdir(project);
    const path = join(project, "widget.ts");
    const linked = join(project, "linked.ts");
    await writeFile(path, "export class Widget {}");
    await symlink(path, linked);
    const position = { line: 0, character: 0 };
    const location = (file: string) => ({
      uri: pathToFileURL(file).href,
      range: { start: position, end: position },
    });
    const signal = new AbortController().signal;
    const invalid = [
      location(join(cwd, "..", "outside.ts")),
      location(join(cwd, "sibling.ts")),
      location(linked),
    ];
    await expect(
      angularTemplateOwner(invalid, cwd, "client", Date.now(), signal),
    ).resolves.toBeUndefined();
    await expect(
      angularTemplateOwner(
        [location(path)],
        cwd,
        "client",
        Date.now(),
        AbortSignal.abort(),
      ),
    ).resolves.toBeUndefined();
    await expect(
      angularTemplateOwner(
        [location(path)],
        cwd,
        "client",
        Date.now() + 1000,
        signal,
      ),
    ).resolves.toBeUndefined();
  },
);
