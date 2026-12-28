import { randomUUID } from "node:crypto";
import {
  accessSync,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import type { Session } from "../sessions/session.ts";
import { assertOwner } from "../git/worktrees.ts";
import type { LanguageServerConfig } from "./contracts.ts";
import { z } from "zod";

export async function verifyCheckout({ cwd, repo, archived }: Session) {
  if (archived) throw Error("Worktree unavailable");
  await assertOwner(cwd, repo);
  return checkoutIdentity(cwd);
}

export function checkoutIdentity(cwd: string) {
  const real = realpathSync(cwd);
  const stats = lstatSync(real, { bigint: true });
  if (real !== resolve(cwd) || !stats.isDirectory())
    throw Error("Worktree changed");
  return [stats.dev, stats.ino, stats.birthtimeNs].join(":");
}

export function executableIdentity(executable: string) {
  const file = fileIdentity(executable);
  accessSync(file.path, constants.X_OK);
  return file;
}

function fileIdentity(path: string) {
  const real = realpathSync(path);
  const stats = lstatSync(real, { bigint: true });
  if (!stats.isFile()) throw Error("File unavailable");
  return {
    source: path,
    path: real,
    identity: [
      stats.dev,
      stats.ino,
      stats.mode,
      stats.size,
      stats.mtimeNs,
      stats.ctimeNs,
    ].join(":"),
  };
}

export type Approval = {
  token: string;
  cwd: string;
  checkout: string;
  requestedExecutable: string;
  executableVersion: string;
  vueTypeScript?: {
    requested: NonNullable<LanguageServerConfig["vueTypeScript"]>;
    config: NonNullable<LanguageServerConfig["vueTypeScript"]>;
    executableVersion: string;
    installation: ReturnType<typeof inspectVueTypeScript>;
  };
  angularProject?: { cwd: string; identity: string };
  tailwindStylesheet?: ReturnType<typeof fileIdentity>;
  config: LanguageServerConfig;
  expires: number;
};

const APPROVAL_LIFETIME_MS = 120_000;

export async function prepareApproval(
  session: Session,
  config: LanguageServerConfig,
): Promise<Approval> {
  const checkout = await verifyCheckout(session);
  const executable = executableIdentity(config.executable);
  const vueTypeScript = config.vueTypeScript
    ? prepareVueTypeScript(config.vueTypeScript)
    : undefined;
  const project =
    config.angularProject && resolve(session.cwd, config.angularProject);
  const tailwindStylesheet = config.tailwindStylesheet
    ? selectedTailwindStylesheet(join(session.cwd, config.tailwindStylesheet))
    : undefined;
  return {
    tailwindStylesheet,
    ...(project && {
      angularProject: { cwd: project, identity: checkoutIdentity(project) },
    }),
    token: randomUUID(),
    cwd: session.cwd,
    checkout,
    requestedExecutable: config.executable,
    executableVersion: executable.identity,
    vueTypeScript,
    config: {
      ...config,
      executable: executable.path,
      ...(vueTypeScript && { vueTypeScript: vueTypeScript.config }),
    },
    expires: Date.now() + APPROVAL_LIFETIME_MS,
  };
}

export async function verifyApproval(session: Session, approval: Approval) {
  if (
    approval.cwd !== session.cwd ||
    Date.now() > approval.expires ||
    (await verifyCheckout(session)) !== approval.checkout
  )
    throw Error("Worktree changed");
  verifyExecutable(approval);
  verifyLanguageServerProject(approval);
}

export function verifyExecutable(approval: Approval) {
  const executable = executableIdentity(approval.requestedExecutable);
  if (
    executable.path !== approval.config.executable ||
    executable.identity !== approval.executableVersion
  )
    throw Error("Executable changed");
  const vue = approval.vueTypeScript;
  if (!vue) return;
  const typescript = executableIdentity(vue.requested.executable);
  const pluginLocation = realpathSync(vue.requested.pluginLocation);
  const { serverDirectory, runtimePaths, pluginRoot, files } = vue.installation;
  const currentRuntimePaths = typeScriptRuntimePaths(serverDirectory);
  if (
    typescript.path !== vue.config.executable ||
    typescript.identity !== vue.executableVersion ||
    pluginLocation !== vue.config.pluginLocation ||
    vuePluginRoot(pluginLocation) !== pluginRoot ||
    currentRuntimePaths.length !== runtimePaths.length ||
    currentRuntimePaths.some((path, index) => path !== runtimePaths[index]) ||
    files.some((file) => !sameFile(file, fileIdentity(file.source)))
  )
    throw Error("Vue TypeScript server or plugin changed");
}

function prepareVueTypeScript(
  requested: NonNullable<LanguageServerConfig["vueTypeScript"]>,
): NonNullable<Approval["vueTypeScript"]> {
  const executable = executableIdentity(requested.executable);
  const pluginLocation = realpathSync(requested.pluginLocation);
  const installation = inspectVueTypeScript(requested.tsserver, pluginLocation);
  return {
    requested,
    config: {
      ...requested,
      executable: executable.path,
      pluginLocation,
      tsserver: installation.server.path,
    },
    executableVersion: executable.identity,
    installation,
  };
}

const vuePlugin = "@vue/typescript-plugin";
const typeScriptPackage = z.object({
  version: z.string().regex(/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$/),
});
const vuePluginPackage = z.object({
  name: z.literal(vuePlugin),
  main: z.string().optional(),
});

function inspectVueTypeScript(tsserver: string, pluginLocation: string) {
  const server = fileIdentity(tsserver);
  if (basename(server.path) !== "tsserver.js")
    throw Error("Select the TypeScript package's tsserver.js");
  const serverDirectory = dirname(server.path);
  const tsManifest = fileIdentity(join(serverDirectory, "../package.json"));
  typeScriptPackage.parse(readPackageManifest(tsManifest));

  const pluginRoot = vuePluginRoot(pluginLocation);
  const pluginManifest = fileIdentity(join(pluginRoot, "package.json"));
  const { main } = vuePluginPackage.parse(readPackageManifest(pluginManifest));
  const pluginEntry = fileIdentity(resolve(pluginRoot, main ?? "index.js"));
  const runtimePaths = typeScriptRuntimePaths(serverDirectory);
  return {
    server,
    serverDirectory,
    pluginRoot,
    runtimePaths,
    files: [
      server,
      tsManifest,
      pluginManifest,
      pluginEntry,
      ...runtimePaths.map(fileIdentity),
    ],
  };
}

function typeScriptRuntimePaths(directory: string) {
  // TypeScript 5.9's tsserver.js delegates to _tsserver.js and typescript.js.
  return readdirSync(directory, { withFileTypes: true })
    .filter(
      (entry) =>
        (entry.isFile() || entry.isSymbolicLink()) &&
        entry.name !== "tsserver.js" &&
        /\.[cm]?js$/.test(entry.name),
    )
    .map(({ name }) => join(directory, name))
    .sort();
}

function vuePluginRoot(pluginLocation: string) {
  // TypeScript Language Server joins probe directories with commas.
  if (pluginLocation.includes(",") || !lstatSync(pluginLocation).isDirectory())
    throw Error("Vue TypeScript plugin directory unavailable");
  const require = createRequire(join(pluginLocation, "package.json"));
  const pluginRoot = require.resolve
    .paths(vuePlugin)
    ?.map((directory) => join(directory, vuePlugin))
    .find((directory) =>
      statSync(directory, { throwIfNoEntry: false })?.isDirectory(),
    );
  if (!pluginRoot) throw Error("Vue TypeScript plugin unavailable");
  return pluginRoot;
}

const MAX_PACKAGE_MANIFEST_BYTES = 64 * 1024;

function sameFile(
  before: ReturnType<typeof fileIdentity>,
  after: ReturnType<typeof fileIdentity>,
) {
  return before.path === after.path && before.identity === after.identity;
}

function readPackageManifest(file: ReturnType<typeof fileIdentity>): unknown {
  const fd = openSync(file.path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_PACKAGE_MANIFEST_BYTES)
      throw Error("Invalid language tool package manifest size or type");
    const buffer = Buffer.alloc(MAX_PACKAGE_MANIFEST_BYTES + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const read = readSync(fd, buffer, offset, buffer.length - offset, null);
      if (read === 0) break;
      offset += read;
    }
    if (
      offset > MAX_PACKAGE_MANIFEST_BYTES ||
      !sameFile(file, fileIdentity(file.source))
    )
      throw Error("Language tool package manifest changed during approval");
    return JSON.parse(buffer.toString("utf8", 0, offset));
  } finally {
    closeSync(fd);
  }
}

function selectedTailwindStylesheet(path: string) {
  const stylesheet = fileIdentity(path);
  if (stylesheet.path !== path)
    throw Error("Tailwind stylesheet must be inside the worktree");
  return stylesheet;
}

export function verifyLanguageServerProject({
  angularProject,
  tailwindStylesheet,
}: Approval) {
  if (
    angularProject &&
    checkoutIdentity(angularProject.cwd) !== angularProject.identity
  )
    throw Error("Angular project changed");
  if (
    tailwindStylesheet &&
    !sameFile(
      tailwindStylesheet,
      selectedTailwindStylesheet(tailwindStylesheet.source),
    )
  )
    throw Error("Tailwind stylesheet changed");
}
