import { realpathSync } from "node:fs";
import { join, sep } from "node:path";
import { z } from "zod";
import { openForRead, readExactBytes } from "../git/files.ts";
import { assertEditorSize } from "../git/validation.ts";
import { buildModuleVersion, isUnavailableBuildPath } from "./moduleTarget.ts";

const manifest = z.object({ name: z.string(), version: z.string() });

function installationIdentity(cwd: string) {
  const dependencies = join(cwd, "node_modules");
  try {
    const launcher = realpathSync(join(dependencies, "vitest", "vitest.mjs"));
    const vitestManifest = realpathSync(
      join(dependencies, "vitest", "package.json"),
    );
    const coverageManifest = realpathSync(
      join(dependencies, "@vitest", "coverage-v8", "package.json"),
    );
    const files = [launcher, vitestManifest, coverageManifest];
    if (files.some((file) => !file.startsWith(dependencies + sep))) return;
    const versions = files.map((file) => buildModuleVersion(cwd, [], file));
    if (versions.some((version) => !version)) return;
    return {
      launcher,
      vitestManifest,
      coverageManifest,
      identity: JSON.stringify([files, versions]),
    };
  } catch (error) {
    if (!isUnavailableBuildPath(error)) throw error;
  }
}

async function readManifest(path: string) {
  const file = await openForRead(path);
  try {
    const stat = await file.stat();
    if (!stat.isFile())
      throw Error("Vitest のパッケージ情報を確認できません。");
    assertEditorSize(stat.size);
    const bytes = await readExactBytes(file, stat.size, () =>
      Error("Vitest のパッケージ情報が変更されました。"),
    );
    return manifest.parse(JSON.parse(bytes.toString("utf8")));
  } finally {
    await file.close();
  }
}

export async function installedVitestCoverage(cwd: string) {
  const installation = installationIdentity(cwd);
  if (!installation) return { kind: "unavailable" } as const;
  const metadata = await Promise.all([
    readManifest(installation.vitestManifest),
    readManifest(installation.coverageManifest),
  ]).catch(() => undefined);
  if (!metadata) return { kind: "unavailable" } as const;
  const [vitest, provider] = metadata;
  const version = /^([45])\.(\d+)\.\d+$/.exec(vitest.version);
  if (
    vitest.name !== "vitest" ||
    provider.name !== "@vitest/coverage-v8" ||
    provider.version !== vitest.version ||
    !version ||
    (version[1] === "4" && Number(version[2]) === 0)
  )
    return { kind: "unsupportedVersion" } as const;
  return {
    kind: "ready",
    launcher: installation.launcher,
    identity: installation.identity,
  } as const;
}

export function sameVitestCoverageInstallation(cwd: string, identity: string) {
  return installationIdentity(cwd)?.identity === identity;
}
