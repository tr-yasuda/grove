import { basename } from "node:path";
import { normalizedVersion, numericFlywayVersion } from "./names.ts";
import { FlywayReviewInputError } from "./reviewInput.ts";
import type {
  FlywayChange,
  FlywayCollision,
  FlywayMigration,
  FlywayReviewResult,
  FlywayScript,
  FlywaySource,
} from "./reviewContract.ts";

type IdentifiedScript = { migration: FlywayMigration; script: FlywayScript };

// Flyway maps the decimal Long.MAX_VALUE to its internal LATEST marker.
const FLYWAY_LATEST_MARKER = "9223372036854775807";

export function reviewScripts(sources: Map<string, FlywaySource>) {
  const scripts: IdentifiedScript[] = [];
  for (const [path, sql] of sources) {
    if (path.endsWith(".conf")) {
      if (!sources.has(path.slice(0, -".conf".length)))
        throw new FlywayReviewInputError("unsupported", path);
      continue;
    }
    const name = basename(path).slice(0, -".sql".length);
    const config = sources.get(`${path}.conf`);
    const separator = name.indexOf("__", 1);
    const prefixAndVersion = separator < 0 ? name : name.slice(0, separator);
    const description =
      separator < 0 ? "" : name.slice(separator + 2).replaceAll("_", " ");
    const prefix = prefixAndVersion[0];
    const version = prefixAndVersion.slice(1);
    const script = { description, sql, ...(config && { config }) };
    if (
      prefix === "V" &&
      numericFlywayVersion.test(version) &&
      version !== FLYWAY_LATEST_MARKER
    ) {
      scripts.push({
        migration: { kind: "versioned", version: normalizedVersion(version) },
        script,
      });
    } else if (prefix === "R" && !version) {
      scripts.push({ migration: { kind: "repeatable", description }, script });
    } else {
      throw new FlywayReviewInputError("unsupported", path);
    }
  }
  return scripts;
}

function compareText(left: string, right: string) {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function compareMigrations(left: FlywayMigration, right: FlywayMigration) {
  if (left.kind === "repeatable")
    return right.kind === "repeatable"
      ? compareText(left.description, right.description)
      : 1;
  if (right.kind === "repeatable") return -1;
  const leftParts = left.version.split(".").map(BigInt);
  const rightParts = right.version.split(".").map(BigInt);
  for (let i = 0; i < Math.max(leftParts.length, rightParts.length); i++) {
    const leftPart = leftParts[i] ?? 0n;
    const rightPart = rightParts[i] ?? 0n;
    if (leftPart !== rightPart) return leftPart < rightPart ? -1 : 1;
  }
  return 0;
}

export function compareFlywayScripts(
  before: IdentifiedScript[],
  after: IdentifiedScript[],
): FlywayReviewResult {
  const groups = new Map<string, FlywayCollision>();
  for (const [side, scripts] of [
    ["before", before],
    ["after", after],
  ] as const) {
    for (const { migration, script } of scripts) {
      const key =
        migration.kind === "versioned"
          ? `V${migration.version}`
          : `R${migration.description}`;
      const group = groups.get(key) ?? { migration, before: [], after: [] };
      group[side].push(script);
      groups.set(key, group);
    }
  }
  const changes: FlywayChange[] = [];
  const collisions: FlywayCollision[] = [];
  const comparePaths = (left: FlywayScript, right: FlywayScript) =>
    compareText(left.sql.path, right.sql.path);
  for (const group of [...groups.values()].sort((left, right) =>
    compareMigrations(left.migration, right.migration),
  )) {
    const {
      migration,
      before: [oldScript],
      after: [newScript],
    } = group;
    if (group.before.length > 1 || group.after.length > 1) {
      group.before.sort(comparePaths);
      group.after.sort(comparePaths);
      collisions.push(group);
    } else if (!oldScript) {
      changes.push({ migration, status: "added", after: newScript });
    } else if (!newScript) {
      changes.push({ migration, status: "removed", before: oldScript });
    } else {
      const renamed = oldScript.sql.path !== newScript.sql.path;
      const sqlChanged = oldScript.sql.text !== newScript.sql.text;
      const configChanged = oldScript.config?.text !== newScript.config?.text;
      if (renamed || sqlChanged || configChanged)
        changes.push({
          migration,
          status: renamed ? "renamed" : "modified",
          before: oldScript,
          after: newScript,
          sqlChanged,
          configChanged,
        });
    }
  }
  return { kind: "compared", changes, collisions };
}
