import { posix } from "node:path";
import { fileTextVersion } from "../editor/location.ts";
import {
  EditorFileTooLargeError,
  utf8,
  validatePath,
} from "../git/validation.ts";
import type {
  BundleChoices,
  BundleFile,
  BundleIssue,
  BundleReport,
  BundleRequest,
  BundleRow,
  BundleValue,
} from "./contracts.ts";
import { localeCandidates, parseBundleLocale } from "./locales.ts";
import {
  parseProperties,
  PropertyDefinitionLimit,
  PropertySyntaxError,
} from "./properties.ts";
import {
  BundleChangedError,
  BundleSizeError,
  propertiesSuffix,
  snapshotProperties,
  worktreeProperties,
} from "./sources.ts";

// Count all definitions before building rows so one repeatedly defined key
// cannot create an unbounded response or an unbounded set of definition links.
const MAX_BUNDLE_BYTES = 8 * 1024 * 1024;
const MAX_BUNDLE_DEFINITIONS = 25_000;

function localesFor(root: string, names: Iterable<string>) {
  const prefix = `${root.slice(0, -propertiesSuffix.length)}_`;
  const locales: string[] = [];
  for (const file of names) {
    if (!file.startsWith(prefix)) continue;
    const suffix = file.slice(prefix.length, -propertiesSuffix.length);
    if (parseBundleLocale(suffix)) locales.push(suffix);
  }
  return locales.sort();
}

function localeRoots(seed: string) {
  const stem = seed.slice(0, -propertiesSuffix.length);
  const inferred: string[] = [];
  for (
    let split = stem.lastIndexOf("_");
    split > 0;
    split = stem.lastIndexOf("_", split - 1)
  ) {
    if (parseBundleLocale(stem.slice(split + 1)))
      inferred.push(stem.slice(0, split) + propertiesSuffix);
  }
  return inferred;
}

function preferredRoots(seed: string, names: ReadonlySet<string>) {
  const inferred = localeRoots(seed);
  const existing = inferred.filter((root) => names.has(root));
  const preferred =
    localesFor(seed, names).length > 0
      ? seed
      : (existing[0] ?? inferred[0] ?? seed);
  return [...new Set([preferred, seed, ...inferred])];
}

function previousRoot(
  seed: string,
  root: string,
  oldSeed: string,
  oldNames: ReadonlySet<string>,
) {
  if (!oldSeed.endsWith(propertiesSuffix)) return;
  if (seed === oldSeed) return root;
  if (seed === root) return oldSeed;
  const possibleRoots = localeRoots(oldSeed);
  if (possibleRoots.includes(root)) return root;
  const existingRoots = possibleRoots.filter((name) => oldNames.has(name));
  if (existingRoots.length === 1) return existingRoots[0];
  const suffix = seed.slice(root.length - propertiesSuffix.length);
  return (
    existingRoots.find(
      (name) => oldSeed === name.slice(0, -propertiesSuffix.length) + suffix,
    ) ?? (possibleRoots.length === 1 ? possibleRoots[0] : undefined)
  );
}

function decodeBundle(bytes: Buffer) {
  try {
    return { content: utf8(bytes), encoding: "utf-8" as const };
  } catch {
    // WHATWG TextDecoder aliases ISO-8859-1 to Windows-1252. Java uses Latin-1.
    return {
      content: bytes.toString("latin1"),
      encoding: "iso-8859-1" as const,
    };
  }
}

class UnreadablePropertyFile extends Error {
  readonly failure: BundleIssue;

  constructor(path: string, error: unknown) {
    super("Could not read translation comparison", { cause: error });
    this.failure =
      error instanceof PropertySyntaxError
        ? { issue: "invalid", path, line: error.line }
        : {
            issue:
              error instanceof BundleSizeError ||
              error instanceof EditorFileTooLargeError ||
              error instanceof PropertyDefinitionLimit
                ? "limit"
                : "unreadable",
            path,
          };
  }
}

type PropertyFile = { file: BundleFile; values: Map<string, BundleValue> };
type BundleSource = Awaited<
  ReturnType<typeof worktreeProperties | typeof snapshotProperties>
>;

export async function resourceBundleReport(
  cwd: string,
  request: BundleRequest,
): Promise<BundleReport | BundleIssue> {
  validatePath(request.path);
  if (!request.path.endsWith(propertiesSuffix))
    throw Error("対象は .properties です。");
  const folder = posix.dirname(request.path);
  const seed = posix.basename(request.path);
  const { review, reference } = request;
  let remainingBytes = MAX_BUNDLE_BYTES;
  let remainingDefinitions = MAX_BUNDLE_DEFINITIONS;
  let choices: BundleChoices | undefined;
  try {
    const after = review
      ? await snapshotProperties(cwd, review.target, folder)
      : await worktreeProperties(cwd, folder, !!reference);
    const oldPath = review?.oldPath ?? request.path;
    validatePath(oldPath);
    const oldFolder = posix.dirname(oldPath);
    const oldSeed = posix.basename(oldPath);
    const before =
      review && (await snapshotProperties(cwd, review.base, oldFolder));
    if (!reference && !after.names.has(seed) && !before?.names.has(oldSeed))
      return { issue: "changed", path: request.path };
    const possibleNames =
      seed === oldSeed
        ? new Set([...after.names, ...(before?.names ?? [])])
        : after.names;
    const roots = reference ? [seed] : preferredRoots(seed, possibleNames);
    const root = request.root ?? roots[0];
    if (!roots.includes(root))
      throw Error(
        "基準バンドルは開いているファイルと同じフォルダーから選んでください。",
      );
    const rootStem = root.slice(0, -propertiesSuffix.length);
    const seedSuffix = seed.slice(rootStem.length);
    const oldRoot = before && previousRoot(seed, root, oldSeed, before.names);
    const locales = [
      ...new Set([
        ...localesFor(root, after.names),
        ...(before && oldRoot ? localesFor(oldRoot, before.names) : []),
      ]),
    ].sort();
    const seedLocale =
      seed === root ? "" : seedSuffix.slice(1, -propertiesSuffix.length);
    const locale =
      request.locale ??
      (locales.includes(seedLocale) ? seedLocale : locales[0]);
    const availableLocales =
      locale && !locales.includes(locale)
        ? [...locales, locale].sort()
        : locales;
    choices = { root, roots, locale, locales: availableLocales };
    const selectedLocale = locale ? parseBundleLocale(locale) : undefined;
    if (locale && !selectedLocale) throw Error("ロケール名が無効です。");
    const localeGroups = selectedLocale ? localeCandidates(selectedLocale) : [];
    const current = await load(after, folder, root);
    const previous =
      before && oldRoot ? await load(before, oldFolder, oldRoot) : undefined;
    if ("verify" in after) await after.verify(current.selected);
    const keys = reference
      ? [reference.key]
      : [
          ...new Set(
            current.files
              .flatMap(({ values }) => [...values.keys()])
              .concat(
                previous
                  ? previous.files.flatMap(({ values }) => [...values.keys()])
                  : [],
              ),
          ),
        ].sort();
    const rows = keys.map((key): BundleRow => {
      const base = current.base?.values.get(key);
      const explicit = current.explicit?.values.get(key);
      const effective = current.candidates
        .find(({ values }) => values.has(key))
        ?.values.get(key);
      const priorBase = previous?.base?.values.get(key);
      const oldEffective = previous?.candidates
        .find(({ values }) => values.has(key))
        ?.values.get(key);
      const baseChanged = !!review && priorBase?.value !== base?.value;
      return {
        key,
        base,
        explicit,
        effective,
        ...(baseChanged && {
          priorBase,
          translationUnchanged: !!(
            base &&
            priorBase &&
            effective &&
            oldEffective &&
            effective.file !== current.base?.file &&
            oldEffective.file !== previous?.base?.file &&
            effective.value === oldEffective.value
          ),
        }),
        otherDuplicates: current.files.flatMap(({ values }) => {
          const value = values.get(key);
          return value &&
            value !== base &&
            value !== explicit &&
            value !== effective &&
            value.definitions.length > 1
            ? [value]
            : [];
        }),
      };
    });
    const selectedFile = current.explicit?.file;
    const selectedPosition = current.candidates.findIndex(
      ({ file }) => file === selectedFile,
    );
    const precedingDefinition =
      reference && selectedPosition > 0
        ? current.candidates
            .slice(0, selectedPosition)
            .find(({ values }) => values.has(reference.key))?.file.path
        : undefined;
    const localeShadowedBy =
      reference && (current.aliasPath ?? precedingDefinition);
    return {
      ...choices,
      rootPresent: !!current.base,
      localePresent: !!current.explicit,
      ...(reference && selectedFile && { localeFile: selectedFile }),
      ...(localeShadowedBy && { localeShadowedBy }),
      rows,
    };

    async function load(
      source: BundleSource,
      directory: string,
      baseName: string,
    ) {
      const stem = baseName.slice(0, -propertiesSuffix.length);
      const filename = (suffix: string) =>
        suffix ? `${stem}_${suffix}${propertiesSuffix}` : baseName;
      const exact = locale && filename(locale);
      const candidateGroups = localeGroups.map((aliases) =>
        aliases.map(filename),
      );
      const selected = new Set([
        baseName,
        ...(exact ? [exact] : []),
        ...candidateGroups.flat(),
      ]);
      const candidateNames = candidateGroups.flatMap((aliases) => {
        const available = aliases.find((name) => source.names.has(name));
        return available ? [available] : [];
      });
      const exactAlias =
        exact &&
        candidateGroups
          .find((aliases) => aliases.includes(exact))
          ?.find((name) => source.names.has(name));
      const files = new Map<string, PropertyFile>();
      for (const name of new Set([
        baseName,
        ...(exact ? [exact] : []),
        ...candidateNames,
      ])) {
        if (!source.names.has(name)) continue;
        const path = posix.join(directory, name);
        try {
          const bytes = await source.read(name, remainingBytes);
          remainingBytes -= bytes.length;
          const { content, encoding } = decodeBundle(bytes);
          const file: BundleFile = {
            path,
            encoding,
            revision: source.revision,
            version: fileTextVersion(content),
            editorCompatible: encoding === "utf-8" && !content.includes("\0"),
          };
          const values = new Map<string, BundleValue>();
          for (const [key, definitions] of parseProperties(
            content,
            remainingDefinitions,
          )) {
            remainingDefinitions -= definitions.length;
            const definition = definitions.at(-1);
            if (definition)
              values.set(key, { file, definitions, value: definition.value });
          }
          files.set(name, { file, values });
        } catch (error) {
          throw new UnreadablePropertyFile(path, error);
        }
      }
      return {
        selected,
        base: files.get(baseName),
        explicit: exact ? files.get(exact) : undefined,
        aliasPath:
          exactAlias && exactAlias !== exact
            ? posix.join(directory, exactAlias)
            : undefined,
        candidates: candidateNames.flatMap((name) => {
          const file = files.get(name);
          return file ? [file] : [];
        }),
        files: [...files.values()],
      };
    }
  } catch (error) {
    if (error instanceof UnreadablePropertyFile)
      return { choices, ...error.failure };
    if (error instanceof BundleChangedError)
      return { choices, issue: "changed", path: request.path };
    return { choices, issue: "unreadable", path: request.path };
  }
}
