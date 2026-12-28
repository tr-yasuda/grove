import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
} from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { z } from "zod";
import { nodeRuntime, worktreeIdentity } from "../nodeRun/target.ts";

export class UnsupportedViteVersion extends Error {}
export class ViteTargetChanged extends Error {}

const MAX_VITE_MANIFEST_BYTES = 128 * 1024;
const viteManifestSchema = z.object({
  name: z.literal("vite"),
  version: z.string(),
  exports: z.object({ ".": z.string().startsWith("./") }),
});

const viteConfigurations = [
  "vite.config.js",
  "vite.config.mjs",
  "vite.config.cjs",
  "vite.config.ts",
  "vite.config.mts",
  "vite.config.cts",
];

function inside(parent: string, file: string) {
  const difference = relative(parent, file);
  return (
    difference !== "" &&
    difference !== ".." &&
    !difference.startsWith(`..${sep}`) &&
    !isAbsolute(difference)
  );
}

function fileIdentity(file: string, stat = lstatSync(file, { bigint: true })) {
  if (!stat.isFile() || realpathSync(file) !== file)
    throw Error("Vite の起動対象ファイルが移動しました。");
  return [file, stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(
    ":",
  );
}

function readViteManifest(file: string) {
  const initial = lstatSync(file, { bigint: true });
  if (!initial.isFile() || initial.size > MAX_VITE_MANIFEST_BYTES)
    throw new ViteTargetChanged();
  const descriptor = openSync(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = fstatSync(descriptor, { bigint: true });
    if (!stat.isFile() || stat.size > MAX_VITE_MANIFEST_BYTES)
      throw Error(
        "Vite の package.json は上限内の通常ファイルである必要があります。",
      );
    const identity = fileIdentity(file, stat);
    const bytes = Buffer.alloc(Number(stat.size));
    if (
      readSync(descriptor, bytes) !== bytes.length ||
      fileIdentity(file) !== identity
    )
      throw new ViteTargetChanged();
    return {
      metadata: viteManifestSchema.parse(JSON.parse(bytes.toString("utf8"))),
      identity,
    };
  } finally {
    closeSync(descriptor);
  }
}

export function vitePreviewTarget(cwd: string) {
  const runtime = nodeRuntime();
  if (!runtime) return;
  const rootIdentity = worktreeIdentity(cwd);
  const manifest = join(cwd, "package.json");
  const modules = join(cwd, "node_modules");
  let vitePackage: string;
  try {
    vitePackage = realpathSync(join(modules, "vite"));
  } catch {
    return;
  }
  if (!inside(modules, vitePackage)) return;
  const viteManifest = join(vitePackage, "package.json");
  const { metadata, identity: manifestIdentity } =
    readViteManifest(viteManifest);
  const minor = /^8\.(\d+)\.\d+$/.exec(metadata.version)?.[1];
  // Vite 8.1 から server.ws.server で既存の HTTP サーバーを共有できる。
  if (minor === undefined || Number(minor) < 1)
    throw new UnsupportedViteVersion();
  // Vite 8 の公開 exports を参照し、main では Node のパッケージ探索を実行しない。
  const vite = realpathSync(join(vitePackage, metadata.exports["."]));
  if (
    !inside(vitePackage, vite) ||
    fileIdentity(viteManifest) !== manifestIdentity
  )
    throw new ViteTargetChanged();
  const configuration = viteConfigurations
    .map((name) => join(cwd, name))
    .filter((file) => existsSync(file))
    .map((file) => fileIdentity(file));

  return {
    cwd,
    vite,
    node: runtime.executable,
    rootIdentity,
    identity: JSON.stringify([
      rootIdentity,
      runtime.version,
      fileIdentity(vite),
      manifestIdentity,
      existsSync(manifest) ? fileIdentity(manifest) : null,
      configuration,
    ]),
  };
}

export type VitePreviewTarget = NonNullable<
  ReturnType<typeof vitePreviewTarget>
>;

export function recheckViteTarget(
  cwd: string,
  identity: string,
): VitePreviewTarget {
  let target: ReturnType<typeof vitePreviewTarget>;
  try {
    target = vitePreviewTarget(cwd);
  } catch {
    throw new ViteTargetChanged();
  }
  if (!target || target.identity !== identity) throw new ViteTargetChanged();
  return target;
}
