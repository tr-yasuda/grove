import { errorWithMessage } from "../../../test/errorWithMessage.ts";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { gitReadLocalText } from "../git/cli.ts";
import {
  BundleChangedError,
  snapshotProperties,
  worktreeProperties,
} from "./sources.ts";

it("定義を読み込んだ後に対象ファイルまたはロケール候補が変われば比較を破棄する", async ({
  onTestFinished,
}) => {
  const cwd = await realpath(
    await mkdtemp(join(tmpdir(), "grove-bundle-consistency-")),
  );
  onTestFinished(() => rm(cwd, { recursive: true, force: true }));
  const base = "messages.properties";
  const french = "messages_fr.properties";
  await writeFile(join(cwd, base), "key=Base");
  const source = await worktreeProperties(cwd, ".");
  expect(source.names).toEqual(new Set([base]));
  expect((await source.read(base, 1_024)).toString()).toBe("key=Base");
  const selected = new Set([base, french]);
  await writeFile(join(cwd, "unrelated.properties"), "key=Unrelated");
  await expect(source.verify(selected)).resolves.toBeUndefined();
  await writeFile(join(cwd, french), "key=Bonjour");
  await expect(source.verify(selected)).rejects.toBeInstanceOf(
    BundleChangedError,
  );
  await rm(join(cwd, french));
  await writeFile(join(cwd, base), "key=Changed");
  await expect(source.verify(selected)).rejects.toBeInstanceOf(
    BundleChangedError,
  );
});

it("フォルダーが読み取りの途中でリンクに置き換われば置き換え先を比較に使わない", async ({
  onTestFinished,
}) => {
  const cwd = await realpath(
    await mkdtemp(join(tmpdir(), "grove-bundle-consistency-")),
  );
  onTestFinished(() => rm(cwd, { recursive: true, force: true }));
  const folder = join(cwd, "translations");
  await mkdir(folder);
  const base = "messages.properties";
  await writeFile(join(folder, base), "key=Base");
  const source = await worktreeProperties(cwd, "translations");
  await source.read(base, 1_024);
  await rename(folder, join(cwd, "other"));
  await symlink("other", folder);
  await expect(source.verify(new Set([base]))).rejects.toThrow(
    errorWithMessage("Directory moved"),
  );
});

it("UTF-8 で読めないファイル名が同じ Git ツリーにあっても、読める定義は確認できる", async ({
  onTestFinished,
}) => {
  const cwd = await realpath(
    await mkdtemp(join(tmpdir(), "grove-bundle-invalid-filename-")),
  );
  onTestFinished(() => rm(cwd, { recursive: true, force: true }));
  await gitReadLocalText(cwd, ["init", "-q"]);
  const valid = "messages.properties";
  await writeFile(join(cwd, valid), "key=Valid");
  await gitReadLocalText(cwd, ["add", "-A"]);
  const object = await gitReadLocalText(cwd, ["hash-object", valid]);
  execFileSync("git", ["update-index", "-z", "--index-info"], {
    cwd,
    input: Buffer.concat([
      Buffer.from(`100644 ${object}\tmessages_`),
      Buffer.from([0xff]),
      Buffer.from(".properties\0"),
    ]),
  });
  const tree = await gitReadLocalText(cwd, ["write-tree"]);
  const source = await snapshotProperties(cwd, tree, ".");
  expect(source.names).toEqual(new Set([valid]));
  expect((await source.read(valid, 1_024)).toString()).toBe("key=Valid");
});
