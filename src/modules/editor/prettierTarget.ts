import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
} from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { readBytes } from "../git/files.ts";

const CONFIG_NAMES = [
  "package.json",
  "package.yaml",
  ".prettierrc",
  ".prettierrc.json",
  ".prettierrc.yaml",
  ".prettierrc.yml",
  ".prettierrc.json5",
  ".prettierrc.js",
  ".prettierrc.ts",
  ".prettierrc.mjs",
  ".prettierrc.mts",
  ".prettierrc.cjs",
  ".prettierrc.cts",
  "prettier.config.js",
  "prettier.config.ts",
  "prettier.config.mjs",
  "prettier.config.mts",
  "prettier.config.cjs",
  "prettier.config.cts",
  ".prettierrc.toml",
];
const ROOT_IGNORE_NAMES = [".gitignore", ".prettierignore"];
const CONFIG_METADATA_MAX_BYTES = 1024 * 1024;
export class PrettierMetadataLimit extends Error {}
export class UnsupportedPrettierVersion extends Error {}

function readManifest(file: string) {
  const fd = openSync(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stats = fstatSync(fd);
    if (!stats.isFile())
      throw Error("設定には通常ファイルを使用してください。");
    if (stats.size > CONFIG_METADATA_MAX_BYTES)
      throw new PrettierMetadataLimit();
    const bytes = Buffer.alloc(stats.size);
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (!count) throw Error("設定の読み込み中にファイルが変わりました。");
      offset += count;
    }
    const after = fstatSync(fd);
    if (stats.size !== after.size || stats.ctimeMs !== after.ctimeMs)
      throw Error("設定の読み込み中にファイルが変わりました。");
    return bytes.toString("utf8").replace(/^\uFEFF/, "");
  } finally {
    closeSync(fd);
  }
}

const manifestSchema = z.object({
  name: z.literal("prettier"),
  version: z.string().max(100),
});
const versionFields = (path: string) => {
  const { dev, ino, mode, size, mtimeNs, ctimeNs } = lstatSync(path, {
    bigint: true,
  });
  return [dev, ino, mode, size, mtimeNs, ctimeNs].join(":");
};

function inside(directory: string, path: string) {
  const localPath = relative(directory, path);
  return (
    localPath !== "" &&
    localPath !== ".." &&
    !localPath.startsWith(`..${sep}`) &&
    !isAbsolute(localPath)
  );
}

export function installedPrettier(cwd: string) {
  const modules = join(cwd, "node_modules");
  const directory = realpathSync(join(modules, "prettier"));
  if (!inside(modules, directory))
    throw Error("作業ツリー内の Prettier が必要です。");
  const manifest = join(directory, "package.json");
  if (realpathSync(manifest) !== manifest || !lstatSync(manifest).isFile())
    throw Error("Prettier の package.json を読み込めません。");
  const metadata = manifestSchema.parse(JSON.parse(readManifest(manifest)));
  const minor = /^3\.(\d+)\.\d+$/.exec(metadata.version)?.[1];
  // Before 3.2, resolving the config path can execute a configuration during lookup.
  if (minor === undefined || Number(minor) < 2)
    throw new UnsupportedPrettierVersion();
  const entry = realpathSync(createRequire(manifest).resolve("prettier"));
  if (!inside(directory, entry) || !lstatSync(entry).isFile())
    throw Error("Prettier の実行ファイルを確認できません。");
  return {
    entry,
    version: metadata.version,
    identity: `${versionFields(manifest)}:${versionFields(entry)}`,
  };
}

function configurationVersion(file: string) {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat || stat.isDirectory()) return;
  if (!stat.isFile() || stat.nlink !== 1 || realpathSync(file) !== file)
    throw Error("設定には作業ツリー内の通常ファイルを使用してください。");
  return { version: versionFields(file), size: stat.size };
}

function manifestHasConfig(file: string) {
  const source = readManifest(file);
  try {
    const manifest: unknown = file.endsWith(".json")
      ? JSON.parse(source)
      : parseYaml(source);
    return Boolean(
      manifest &&
      typeof manifest === "object" &&
      "prettier" in manifest &&
      manifest.prettier,
    );
  } catch {
    return false;
  }
}

export function prettierConfiguration(cwd: string, filename: string) {
  if (!inside(cwd, filename))
    throw Error("作業ツリー外の設定は確認できません。");
  const versions: [string, string][] = [];
  function recordVersion(file: string) {
    const fileVersion = configurationVersion(file);
    if (fileVersion) versions.push([file, fileVersion.version]);
    return fileVersion;
  }
  const ignorePaths = ROOT_IGNORE_NAMES.map((name) => join(cwd, name)).filter(
    recordVersion,
  );
  const configPaths: string[] = [];
  const editorConfigPaths: string[] = [];
  let editorConfigBytes = 0;
  for (let directory = dirname(filename); ; directory = dirname(directory)) {
    const editorConfig = join(directory, ".editorconfig");
    const info = recordVersion(editorConfig);
    if (info) {
      editorConfigBytes += info.size;
      if (editorConfigBytes > CONFIG_METADATA_MAX_BYTES)
        throw new PrettierMetadataLimit();
      editorConfigPaths.push(editorConfig);
    }
    for (const name of CONFIG_NAMES) {
      const file = join(directory, name);
      if (!recordVersion(file)) continue;
      if (
        (name === "package.json" || name === "package.yaml") &&
        !manifestHasConfig(file)
      )
        continue;
      configPaths.push(file);
    }
    if (directory === cwd) break;
  }
  return {
    configPaths,
    ignorePaths,
    editorConfigPaths,
    identity: JSON.stringify(versions),
  };
}

export async function snapshotPrettierEditorConfigs(
  cwd: string,
  path: string,
  files: string[],
) {
  if (!files.length) return;
  const root = await mkdtemp(join(tmpdir(), "grove-prettier-config-"));
  const filename = join(root, path);
  const emptyConfig = join(root, ".prettierrc.json");
  try {
    // Older Prettier releases only recognize a .git directory as an EditorConfig search boundary.
    await mkdir(join(root, ".git"));
    await mkdir(dirname(filename), { recursive: true });
    await writeFile(emptyConfig, "{}");
    let bytes = 0;
    for (const file of files) {
      const local = relative(cwd, file);
      const contents = await readBytes(cwd, local);
      bytes += contents.length;
      if (bytes > CONFIG_METADATA_MAX_BYTES) throw new PrettierMetadataLimit();
      const copy = join(root, local);
      await mkdir(dirname(copy), { recursive: true });
      await writeFile(copy, contents);
    }
    return { root, filename, emptyConfig };
  } catch (error) {
    await rm(root, { force: true, recursive: true });
    throw error;
  }
}
