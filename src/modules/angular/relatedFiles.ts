import { once } from "node:events";
import { Worker } from "node:worker_threads";
import { gitReadLocalPreview, nulFields } from "../git/cli.ts";
import { checked, readCheckedBytes } from "../git/files.ts";
import { text } from "../git/validation.ts";
import {
  fileTextVersion,
  isTextEditorPath,
  type WorktreeLocation,
} from "../editor/location.ts";
import type {
  AngularSyntaxRequest,
  AngularSyntaxResponse,
} from "./componentWorker.ts";

const angularSource = /\.(?:[cm]?[jt]s|[jt]sx)$/i;
const componentWorker = new URL(
  import.meta.url.endsWith(".ts")
    ? "./componentWorker.ts"
    : "./componentWorker.js",
  import.meta.url,
);
type ParseComponents = (
  path: string,
  content: string,
) => Promise<AngularSyntaxResponse>;

const MAX_COMPONENT_SOURCE_BYTES = 512 * 1024;
const MAX_SCAN_BYTES = 8 * 1024 * 1024;
const MAX_SCAN_SOURCES = 1024;
const MAX_SOURCE_LIST_BYTES = 1024 * 1024;
const MAX_RELATED_FILES = 100;

export type AngularRelatedFile = {
  kind: "template" | "style" | "component";
  component: string;
  location: WorktreeLocation;
};

type RelatedResults = {
  kind: "results";
  files: AngularRelatedFile[];
  incomplete: boolean;
};
export type AngularRelatedFiles = { kind: "stale" } | RelatedResults;

function componentPosition(content: string, offset: number) {
  const lines = content.slice(0, offset).split(/\r\n|\r|\n/);
  const lastLine = lines.at(-1) ?? "";
  const bom = lines.length === 1 && lastLine.charCodeAt(0) === 0xfeff ? 1 : 0;
  return { line: lines.length, column: lastLine.length + 1 - bom };
}

type Origin = { session: string; path: string; version: string };

async function findResources(
  cwd: string,
  origin: Origin,
  content: string,
  parseComponents: ParseComponents,
  signal?: AbortSignal,
): Promise<RelatedResults> {
  const result: RelatedResults = {
    kind: "results",
    files: [],
    incomplete: false,
  };
  let filesRead = 0;
  let bytesRead = 0;
  const components = await parseComponents(origin.path, content);
  if (!components) return { ...result, incomplete: true };
  for (const component of components) {
    result.incomplete ||= component.unresolved;
    for (const resource of component.resources) {
      signal?.throwIfAborted();
      if (++filesRead > MAX_RELATED_FILES)
        return { ...result, incomplete: true };
      if (!isTextEditorPath(resource.path)) {
        result.incomplete = true;
        continue;
      }
      try {
        const target = await checked(cwd, resource.path);
        bytesRead += target.stat.size;
        if (bytesRead > MAX_SCAN_BYTES) return { ...result, incomplete: true };
        const resourceText = text(await readCheckedBytes(target));
        result.files.push({
          component: component.name,
          kind: resource.kind,
          location: {
            session: origin.session,
            path: resource.path,
            line: 1,
            version: fileTextVersion(resourceText),
            sourceFile: { path: origin.path, version: origin.version },
          },
        });
      } catch {
        result.incomplete = true;
      }
    }
  }
  return result;
}

async function findComponents(
  cwd: string,
  origin: Origin,
  parseComponents: ParseComponents,
  signal?: AbortSignal,
): Promise<RelatedResults> {
  const result: RelatedResults = {
    kind: "results",
    files: [],
    incomplete: false,
  };
  const listing = await gitReadLocalPreview(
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
      ...["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"].map(
        (extension) => `:(icase)*.${extension}`,
      ),
      ":(exclude,glob)**/node_modules/**",
    ],
    MAX_SOURCE_LIST_BYTES,
    signal,
  );
  const lastCompletePath = listing.stdout.lastIndexOf(0);
  const sources = nulFields(listing.stdout.subarray(0, lastCompletePath + 1));
  let bytesRead = 0;
  result.incomplete = listing.truncated || sources.length > MAX_SCAN_SOURCES;
  for (const path of sources.slice(0, MAX_SCAN_SOURCES)) {
    signal?.throwIfAborted();
    let source: string;
    try {
      const sourceFile = await checked(cwd, path);
      if (sourceFile.stat.size > MAX_COMPONENT_SOURCE_BYTES) {
        result.incomplete = true;
        continue;
      }
      bytesRead += sourceFile.stat.size;
      if (bytesRead > MAX_SCAN_BYTES) return { ...result, incomplete: true };
      source = text(await readCheckedBytes(sourceFile));
    } catch {
      result.incomplete = true;
      continue;
    }
    const components = await parseComponents(path, source);
    if (!components) {
      result.incomplete = true;
      continue;
    }
    for (const component of components) {
      result.incomplete ||= component.unresolved;
      if (
        !component.resources.some((resource) => resource.path === origin.path)
      )
        continue;
      if (result.files.length === MAX_RELATED_FILES)
        return { ...result, incomplete: true };
      result.files.push({
        component: component.name,
        kind: "component",
        location: {
          session: origin.session,
          path,
          ...componentPosition(source, component.offset),
          version: fileTextVersion(source),
          sourceFile: { path: origin.path, version: origin.version },
        },
      });
    }
  }
  return result;
}

export async function angularRelatedFiles(
  cwd: string,
  session: string,
  path: string,
  expected: string,
  signal?: AbortSignal,
): Promise<AngularRelatedFiles> {
  signal?.throwIfAborted();
  const origin = await checked(cwd, path);
  const isScript = angularSource.test(path);
  if (isScript && origin.stat.size > MAX_COMPONENT_SOURCE_BYTES)
    return { kind: "results", files: [], incomplete: true };
  const content = text(await readCheckedBytes(origin));
  if (fileTextVersion(content) !== expected) return { kind: "stale" };
  const location = { session, path, version: expected };
  let worker: Worker | undefined;
  const parseComponents: ParseComponents = async (path, content) => {
    signal?.throwIfAborted();
    const parser = (worker ??= new Worker(componentWorker));
    const response = once(parser, "message", { signal });
    parser.postMessage({ path, content } satisfies AngularSyntaxRequest);
    const [components] = (await response) as [AngularSyntaxResponse];
    return components;
  };
  try {
    const related = isScript
      ? await findResources(cwd, location, content, parseComponents, signal)
      : await findComponents(cwd, location, parseComponents, signal);
    signal?.throwIfAborted();
    return related;
  } finally {
    await worker?.terminate();
  }
}
