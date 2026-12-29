import { posix } from "node:path";
import { z } from "zod";
import { fileTextVersion } from "../editor/location.ts";
import { checked, fileIdentity, readCheckedBytes } from "../git/files.ts";
import { utf8, validatePath } from "../git/validation.ts";
import { inspectJavaExternalization } from "../java/java.ts";
import { MAX_JAVA_BUNDLE_SOURCE_BYTES } from "../java/javaBundleReferenceParser.ts";
import {
  javaBundlePath,
  javaResourceRoot,
} from "../resourceBundles/javaReference.ts";
import { parseProperties } from "../resourceBundles/properties.ts";
import { worktreeBundleNames } from "../resourceBundles/sources.ts";
import {
  assertSearchScope,
  fileFingerprint,
  MAX_PREVIEW_LINE_UNITS,
  readReplacementFile,
  staleReplacement,
  type PlannedReplacement,
} from "./replacementPlan.ts";

const MAX_BUNDLE_FILES = 100;
const MAX_BUNDLE_BYTES = 2 * 1024 * 1024;
export const javaExternalizationRequest = z
  .strictObject({
    path: z
      .string()
      .max(4096)
      .transform((path) => {
        validatePath(path);
        return path;
      }),
    version: fileFingerprint,
    start: z.int().nonnegative().max(MAX_JAVA_BUNDLE_SOURCE_BYTES),
    end: z.int().positive().max(MAX_JAVA_BUNDLE_SOURCE_BYTES),
    key: z
      .string()
      .max(128)
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/),
  })
  .refine(({ start, end }) => start < end);
export type JavaExternalizationRequest = z.infer<
  typeof javaExternalizationRequest
>;

type Rejection =
  | "none"
  | "syntax"
  | "jdk"
  | "layout"
  | "limit"
  | "missingBundle"
  | "bundleClass"
  | "duplicateKey"
  | "unreadable";

export class JavaExternalizationRejected extends Error {
  readonly status: Rejection;

  constructor(status: Rejection) {
    super(status);
    this.status = status;
  }
}

async function inspectBundleFiles(
  cwd: string,
  root: string,
  path: string,
  key: string,
) {
  const localFolder = posix.relative(root, posix.dirname(path));
  const stem = posix.basename(path, ".properties");
  const outerClass = stem.split("$")[0];
  const resourceRoots = root.endsWith("/test/resources")
    ? [root, root.replace(/test\/resources$/, "main/resources")]
    : [root];
  const variants: string[] = [];
  const isBundleName = (name: string) =>
    name === stem || name.startsWith(stem + "_");
  for (const resourceRoot of resourceRoots) {
    const resources = posix.join(resourceRoot, localFolder);
    const java = posix.join(
      resourceRoot.replace(/resources$/, "java"),
      localFolder,
    );
    const javaNames = await worktreeBundleNames(cwd, java, true);
    const resourceNames = await worktreeBundleNames(cwd, resources, true);
    for (const name of [...javaNames, ...resourceNames]) {
      const suffix = posix.extname(name);
      const baseName = posix.basename(name, suffix);
      if (
        (suffix === ".java" || suffix === ".class") &&
        (isBundleName(baseName) || baseName === outerClass)
      )
        throw new JavaExternalizationRejected("bundleClass");
    }
    for (const name of resourceNames) {
      const candidate = posix.join(resources, name);
      if (
        candidate !== path &&
        name.endsWith(".properties") &&
        isBundleName(posix.basename(name, ".properties"))
      )
        variants.push(candidate);
    }
  }
  variants.sort();
  if (variants.length > MAX_BUNDLE_FILES)
    throw new JavaExternalizationRejected("limit");
  let remainingBytes = MAX_BUNDLE_BYTES;
  const identities: string[] = [];
  for (const variant of variants) {
    const entry = await checked(cwd, variant);
    remainingBytes -= entry.stat.size;
    if (remainingBytes < 0) throw new JavaExternalizationRejected("limit");
    const bytes = await readCheckedBytes(entry);
    let source: string;
    try {
      source = utf8(bytes);
    } catch {
      source = bytes.toString("latin1");
    }
    if (parseProperties(source).has(key))
      throw new JavaExternalizationRejected("duplicateKey");
    identities.push(fileIdentity(entry.stat));
  }
  return {
    variants,
    version: fileTextVersion(JSON.stringify([variants, identities])),
  };
}

function escapePropertyValue(value: string) {
  // Encoding UTF-16 code units keeps the value portable to ISO-8859-1 loaders.
  return value.replace(
    /[ \\]|[^\x20-\x7e]/g,
    (unit) => "\\u" + unit.charCodeAt(0).toString(16).padStart(4, "0"),
  );
}

function insertProperty(before: string, entry: string) {
  const rows = before.split(/(\r\n|\r|\n)/);
  const endedWithNewline = rows.length > 1 && rows.at(-1) === "";
  const lastLine = rows.length - (endedWithNewline ? 3 : 1);
  const newline = rows[lastLine + 1] ?? rows[lastLine - 1] ?? "\n";
  const continues = (row: string) =>
    (/\\+$/.exec(row)?.[0].length ?? 0) % 2 === 1;
  const dangling = continues(rows[lastLine]);
  if (dangling) {
    // Changing the end of an unfinished logical line can change its value,
    // including the empty key. Keep the entire continuation at EOF.
    let insertAt = lastLine;
    while (insertAt > 0 && continues(rows[insertAt - 2])) insertAt -= 2;
    if (insertAt > 0 || !before.startsWith("\uFEFF")) {
      const prefix = rows.slice(0, insertAt).join("");
      return {
        after: prefix + entry + newline + before.slice(prefix.length),
        line: insertAt / 2 + 1,
        inserted: entry,
      };
    }
  }
  const continuation = dangling ? newline : "";
  const separator = before && !endedWithNewline ? newline : "";
  return {
    after: before + separator + continuation + entry + newline,
    line: before ? lastLine / 2 + 2 + Number(!!continuation) : 1,
    inserted: continuation + entry,
  };
}

function replaceLiteral(
  source: string,
  start: number,
  end: number,
  expression: string,
) {
  const prefix = source.slice(0, start);
  const suffix = source.slice(end);
  const rows = prefix.split(/\r\n|\r|\n/);
  const left = rows[rows.length - 1];
  const right = suffix.split(/\r\n|\r|\n/, 1)[0];
  const before = left + source.slice(start, end) + right;
  const after = left + expression + right;
  if (Math.max(before.length, after.length) > MAX_PREVIEW_LINE_UNITS)
    throw new JavaExternalizationRejected("limit");
  return {
    after: prefix + expression + suffix,
    changes: [{ line: rows.length, before, after, count: 1 }],
  };
}

export async function prepareJavaExternalization(
  snapshot: <T>(read: (cwd: string) => Promise<T>) => Promise<T>,
  input: JavaExternalizationRequest,
  signal: AbortSignal,
) {
  const { path, version, start, end, key } =
    javaExternalizationRequest.parse(input);
  const root = javaResourceRoot(path);
  if (!root) throw new JavaExternalizationRejected("layout");
  const java = await snapshot(async (cwd) => {
    await assertSearchScope(cwd, [path]);
    const source = await readReplacementFile(cwd, path);
    if (fileTextVersion(source.content) !== version)
      throw staleReplacement(path);
    return source;
  });
  const javaIdentity = fileIdentity(java.stat);
  const candidate = await inspectJavaExternalization(
    java.content,
    posix.basename(path),
    start,
    end,
    signal,
  );
  if (candidate.kind !== "literal")
    throw new JavaExternalizationRejected(candidate.kind);
  const basePath = javaBundlePath(root, candidate.baseName);
  if (!basePath) throw new JavaExternalizationRejected("layout");
  return snapshot(async (cwd) => {
    const current = await readReplacementFile(cwd, path);
    if (
      fileIdentity(current.stat) !== javaIdentity ||
      current.content !== java.content
    )
      throw staleReplacement(path);
    const base = await readReplacementFile(cwd, basePath).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT")
          throw new JavaExternalizationRejected("missingBundle");
        throw error;
      },
    );
    await assertSearchScope(cwd, [basePath]);
    if (base.stat.size > MAX_BUNDLE_BYTES)
      throw new JavaExternalizationRejected("limit");
    if (parseProperties(base.content).has(key))
      throw new JavaExternalizationRejected("duplicateKey");
    const bundle = await inspectBundleFiles(cwd, root, basePath, key);
    const entry = key + "=" + escapePropertyValue(candidate.value);
    if (entry.length > MAX_PREVIEW_LINE_UNITS)
      throw new JavaExternalizationRejected("limit");
    const updated = insertProperty(base.content, entry);
    const changedSource = replaceLiteral(
      java.content,
      start,
      end,
      `${candidate.field}.getString("${key}").intern()`,
    );
    const files: PlannedReplacement[] = [
      {
        path: basePath,
        before: base.content,
        after: updated.after,
        original: fileIdentity(base.stat),
        changes: [
          {
            line: updated.line,
            before: "",
            after: updated.inserted,
            count: 1,
          },
        ],
      },
      {
        path,
        before: java.content,
        original: javaIdentity,
        ...changedSource,
      },
    ];
    return {
      kind: "java-externalization" as const,
      files,
      inspected: bundle.variants,
      async verify(cwd: string) {
        const current = await inspectBundleFiles(
          cwd,
          root,
          basePath,
          key,
        ).catch(() => undefined);
        if (current?.version !== bundle.version)
          throw staleReplacement(basePath);
      },
    };
  });
}
