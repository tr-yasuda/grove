import { posix } from "node:path";
import { z } from "zod";
import { gitReadLocalPreview } from "../git/cli.ts";
import { pathFields } from "../git/pathFields.ts";
import { checked, checkoutEntryStat, readCheckedBytes } from "../git/files.ts";
import { text } from "../git/validation.ts";
import { fileTextVersion, type WorktreeLocation } from "../editor/location.ts";

const MAX_FILE_LIST_BYTES = 1024 * 1024;
const MAX_ROUTE_FILES = 256;
const MAX_TOTAL_SOURCE_BYTES = 8 * 1024 * 1024;
const routeFile = /^(page|route)\.(?:js|jsx|ts|tsx)$/;
const specialSegment = /^(?:[_@]|\(\.{1,3}\))/;
const dependencies = z.record(z.string(), z.string()).optional();
const manifest = z.object({
  dependencies,
  devDependencies: dependencies,
  optionalDependencies: dependencies,
});

export type NextRoute = {
  pattern: string;
  kind: "page" | "route";
  location: WorktreeLocation;
};

type NextProject = {
  root: "app" | "src/app";
  version: string;
};

function* possibleProjects(directories: string[]) {
  for (let index = directories.length - 1; index >= 0; index--) {
    if (directories[index] !== "app") continue;
    yield {
      root: "app",
      project: directories.slice(0, index).join("/"),
      index,
    };
    if (directories[index - 1] === "src") {
      yield {
        root: "src/app",
        project: directories.slice(0, index - 1).join("/"),
        index,
      };
    }
  }
}

export async function nextRoutes(
  cwd: string,
  session: string,
  signal: AbortSignal,
) {
  const listed = await gitReadLocalPreview(
    cwd,
    [
      "--no-literal-pathspecs",
      "ls-files",
      "--cached",
      "--others",
      "--exclude-standard",
      "--deduplicate",
      "-z",
      "--",
      ":(glob)**/package.json",
      ...["js", "jsx", "ts", "tsx"].flatMap((extension) =>
        ["page", "route"].map(
          (kind) => `:(glob)**/app/**/${kind}.${extension}`,
        ),
      ),
      ":(exclude,glob)**/node_modules/**",
      ":(exclude,glob)**/.next/**",
    ],
    MAX_FILE_LIST_BYTES,
    signal,
  );
  const fields = pathFields(
    listed.stdout.subarray(0, listed.stdout.lastIndexOf(0) + 1),
  );
  const paths = fields.filter((field) => typeof field === "string");
  const manifests = new Set(
    paths.filter((path) => posix.basename(path) === "package.json"),
  );
  const projects = new Map<string, NextProject | undefined>();
  const routes: NextRoute[] = [];
  let incomplete = listed.truncated || paths.length !== fields.length;
  let examined = 0;
  let remainingBytes = MAX_TOTAL_SOURCE_BYTES;
  async function readSource(path: string) {
    const source = await checked(cwd, path);
    if (source.stat.size > remainingBytes) throw Error("Source byte limit");
    remainingBytes -= source.stat.size;
    return text(await readCheckedBytes(source));
  }
  async function readProject(project: string, manifestPath: string) {
    if (!projects.has(project)) {
      projects.set(project, undefined);
      if (await checkoutEntryStat(cwd, manifestPath)) {
        const manifestText = await readSource(manifestPath);
        const config = manifest.parse(
          JSON.parse(manifestText.replace(/^\uFEFF/, "")),
        );
        if (
          [
            config.dependencies,
            config.devDependencies,
            config.optionalDependencies,
          ].some((values) => values && Object.hasOwn(values, "next"))
        ) {
          const app = await checkoutEntryStat(cwd, posix.join(project, "app"));
          if (app?.isSymbolicLink()) {
            incomplete = true;
            return undefined;
          }
          projects.set(project, {
            root: app ? "app" : "src/app",
            version: fileTextVersion(manifestText),
          });
        }
      }
    }
    return projects.get(project);
  }
  routePaths: for (const path of paths) {
    signal.throwIfAborted();
    const match = routeFile.exec(posix.basename(path));
    if (!match) continue;
    const directories = path.split("/").slice(0, -1);
    for (const { project, root, index } of possibleProjects(directories)) {
      const manifestPath = posix.join(project, "package.json");
      if (!manifests.has(manifestPath)) continue;
      const segments = directories.slice(index + 1);
      if (segments.some((segment) => specialSegment.test(segment))) continue;
      try {
        const info = await readProject(project, manifestPath);
        if (info?.root !== root) continue;
        if (++examined > MAX_ROUTE_FILES) {
          incomplete = true;
          break routePaths;
        }
        const visibleSegments = segments
          .filter(
            (segment) => !(segment.startsWith("(") && segment.endsWith(")")),
          )
          .map((segment) => segment.replaceAll("%5F", "_"));
        routes.push({
          pattern: "/" + visibleSegments.join("/"),
          kind: match[1] === "page" ? "page" : "route",
          location: {
            session,
            path,
            line: 1,
            version: fileTextVersion(await readSource(path)),
            sourceFile: { path: manifestPath, version: info.version },
            ...(info.root === "src/app" && {
              absentPath: posix.join(project, "app"),
            }),
          },
        });
        break;
      } catch {
        incomplete = true;
      }
    }
  }
  signal.throwIfAborted();
  return { routes, incomplete };
}
