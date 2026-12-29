import { z } from "zod";

// Redgate lists these case-sensitive SQL callback names at
// https://documentation.red-gate.com/flyway/reference/callback-events.
export const flywayCallbackEvents = [
  "beforeMigrate",
  "beforeRepeatables",
  "beforeEachMigrate",
  "beforeEachMigrateStatement",
  "afterEachMigrateStatement",
  "afterEachMigrateStatementError",
  "afterEachMigrate",
  "afterEachMigrateError",
  "afterMigrate",
  "afterMigrateApplied",
  "afterVersioned",
  "afterMigrateError",
  "beforeUndo",
  "beforeEachUndo",
  "beforeEachUndoStatement",
  "afterEachUndoStatement",
  "afterEachUndoStatementError",
  "afterEachUndo",
  "afterEachUndoError",
  "afterUndo",
  "afterUndoError",
  "beforeDeploy",
  "afterDeploy",
  "afterDeployError",
  "beforeClean",
  "afterClean",
  "afterCleanError",
  "beforeInfo",
  "afterInfo",
  "afterInfoError",
  "beforeValidate",
  "afterValidate",
  "afterValidateError",
  "beforeBaseline",
  "afterBaseline",
  "afterBaselineError",
  "beforeRepair",
  "afterRepair",
  "afterRepairError",
  "createSchema",
  "beforeCreateSchema",
  "beforeConnect",
  "afterConnect",
];

const MAX_FILENAME_BYTES = 255;
export const numericFlywayVersion = /^\d+(?:[._]\d+)*$/u;
const invalidFilenameCharacter = /[<>:"/\\|?*\p{Cc}\p{Cs}]/u;
const filenamePart = z.string().max(MAX_FILENAME_BYTES);
const common = z.strictObject({
  folder: z.string().min(1).max(4096),
  description: filenamePart,
  naming: z
    .strictObject({
      prefix: filenamePart,
      separator: filenamePart,
      suffixes: z.array(filenamePart).min(1).max(32),
    })
    .optional(),
});

export const flywaySqlRequest = z.discriminatedUnion("kind", [
  common.extend({ kind: z.literal("versioned"), version: filenamePart }),
  common.extend({ kind: z.literal("repeatable") }),
  common.extend({ kind: z.literal("callback"), event: filenamePart }),
]);

export type FlywaySqlRequest = z.infer<typeof flywaySqlRequest>;

export function normalizedVersion(version: string) {
  return version
    .split(/[._]/u)
    .map((part) => part.replace(/^0+(?=\d)/u, ""))
    .join(".")
    .replace(/(?:\.0)+$/u, "");
}

function migrationBody(existing: string, prefix: string, suffixes: string[]) {
  if (!existing.startsWith(prefix)) return;
  const suffix = suffixes.find((suffix) =>
    existing.toLowerCase().endsWith(suffix.toLowerCase()),
  );
  if (suffix) return existing.slice(prefix.length, -suffix.length);
}

export function flywaySqlName(request: FlywaySqlRequest) {
  const { kind } = request;
  const naming = request.naming ?? {
    prefix: kind === "versioned" ? "V" : "R",
    separator: "__",
    suffixes: [".sql"],
  };
  const { separator, suffixes } = naming;
  if (
    !separator ||
    suffixes.some(
      (suffix) =>
        !suffix.startsWith(".") || suffix.length < 2 || /\s/u.test(suffix),
    ) ||
    [naming.prefix, separator, ...suffixes, request.description].some((part) =>
      invalidFilenameCharacter.test(part),
    )
  )
    return;

  const description = request.description.trim().replace(/\s+/gu, "_");
  if (
    kind === "callback"
      ? !flywayCallbackEvents.includes(request.event)
      : !description
  )
    return;
  const version = kind === "versioned" ? request.version : "";
  if (kind === "versioned" && !numericFlywayVersion.test(version)) return;
  const prefix = kind === "callback" ? request.event : naming.prefix;
  const body =
    kind === "callback" && !description
      ? ""
      : `${version}${separator}${description}`;
  if (kind === "versioned" && body.indexOf(separator) !== version.length)
    return;
  const filename = `${prefix}${body}${suffixes[0]}`;
  if (
    filename.startsWith(".") ||
    Buffer.byteLength(filename) > MAX_FILENAME_BYTES
  )
    return;

  const expectedVersion = normalizedVersion(version);
  const title = description.replaceAll("_", " ");
  return {
    filename,
    conflictsWith(existing: string) {
      const found = migrationBody(existing, prefix, suffixes);
      if (found === undefined) return false;
      const split = found.indexOf(separator);
      const existingVersion = split < 0 ? found : found.slice(0, split);
      if (kind === "versioned")
        return (
          numericFlywayVersion.test(existingVersion) &&
          normalizedVersion(existingVersion) === expectedVersion
        );
      const existingTitle =
        split < 0
          ? ""
          : found.slice(split + separator.length).replaceAll("_", " ");
      return !existingVersion && existingTitle === title;
    },
  };
}
