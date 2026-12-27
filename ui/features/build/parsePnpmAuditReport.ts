import { z } from "zod";

const severityLevels = ["critical", "high", "moderate", "low", "info"] as const;
const count = z.int().nonnegative();
const metadataSchema = z.object({
  vulnerabilities: z.object({
    critical: count,
    high: count,
    moderate: count,
    low: count,
    info: count,
  }),
  dependencies: count,
  devDependencies: count,
  optionalDependencies: count,
  totalDependencies: count,
});
const packageName = /^(?:@[a-z0-9._~-]+\/)?[a-z0-9._~-]+$/i;
const advisorySchema = z.object({
  id: z.union([
    z.number().nonnegative().refine(Number.isInteger),
    z.string().min(1),
  ]),
  module_name: z.string().max(214).regex(packageName),
  severity: z.enum(severityLevels),
  github_advisory_id: z.string().optional(),
  vulnerable_versions: z.string(),
  patched_versions: z.string().nullable(),
  patched_versions_unpublished: z.boolean().optional(),
  findings: z
    .array(
      z.object({
        version: z
          .string()
          .max(255)
          .regex(/^\d+\.\d+\.\d+[a-z0-9.+-]*$/i),
        paths: z.array(z.string()),
      }),
    )
    .min(1),
});

export type PnpmAuditAdvisory = {
  moduleName: string;
  severity: (typeof severityLevels)[number];
  identifier: string | undefined;
  affectedRange: string | undefined;
  fix: { range: string } | "unpublished" | "unknown";
  findings: { version: string; paths: (string | null)[] }[];
};

export type PnpmAuditReportResult =
  | { advisories: PnpmAuditAdvisory[]; countMismatch: boolean }
  | { error: "invalid" | "auditFailed" | "tooLarge" };

// Bound JSON parsing and validation separately. Short paths can produce many records
// even in a file that is well within the general editor read limit.
const MAX_REPORT_CODE_UNITS = 1024 * 1024;
const MAX_REPORT_RECORDS = 2_000;

const versionRange = /^[a-z0-9 .+^~<>=*|-]+$/i;
const unsafeImporterCharacters = /[\p{C}:%?#\\]/u;
const githubAdvisory =
  /^GHSA-[23456789cfghjmpqrvwx]{4}(?:-[23456789cfghjmpqrvwx]{4}){2}$/i;

function displayRange(range: string | null) {
  return range && range.length <= 255 && versionRange.test(range)
    ? range
    : undefined;
}

function readablePath(path: string, moduleName: string) {
  if (path.length > 2_048) return null;
  const segments = path.split(">");
  if (segments.at(-1) !== moduleName) return null;
  if (segments.length === 1) return path;

  const [importer, ...packages] = segments;
  // pnpm uses the workspace importer ID for the first segment. It can contain
  // punctuation that npm package names reject.
  if (
    !importer ||
    unsafeImporterCharacters.test(importer) ||
    importer.split("/").some((part) => !part || part === "..") ||
    !packages.every((name) => packageName.test(name))
  )
    return null;
  return path;
}

function toAdvisory(
  advisory: z.infer<typeof advisorySchema>,
): PnpmAuditAdvisory {
  const patchRange = displayRange(advisory.patched_versions);
  const githubId = advisory.github_advisory_id;
  // pnpm accepts u64 registry IDs. JSON.parse cannot preserve every u64 exactly.
  const registryId =
    typeof advisory.id === "string" || Number.isSafeInteger(advisory.id)
      ? String(advisory.id)
      : undefined;
  let identifier: string | undefined;
  if (githubId && githubAdvisory.test(githubId)) identifier = githubId;
  else if (registryId && /^\d{1,20}$/.test(registryId)) identifier = registryId;

  let fix: PnpmAuditAdvisory["fix"] = "unknown";
  if (patchRange) fix = { range: patchRange };
  else if (
    advisory.patched_versions === null &&
    advisory.patched_versions_unpublished
  )
    fix = "unpublished";

  return {
    moduleName: advisory.module_name,
    severity: advisory.severity,
    identifier,
    affectedRange: displayRange(advisory.vulnerable_versions),
    fix,
    findings: advisory.findings.map(({ version, paths }) => ({
      version,
      paths: paths.map((path) => readablePath(path, advisory.module_name)),
    })),
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exceedsRecordLimit(advisories: unknown[]) {
  let records = advisories.length;
  if (records > MAX_REPORT_RECORDS) return true;
  for (const advisory of advisories) {
    if (!isObject(advisory) || !Array.isArray(advisory.findings)) continue;
    records += advisory.findings.length;
    if (records > MAX_REPORT_RECORDS) return true;
    for (const finding of advisory.findings) {
      if (isObject(finding) && Array.isArray(finding.paths)) {
        records += finding.paths.length;
        if (records > MAX_REPORT_RECORDS) return true;
      }
    }
  }
  return false;
}

export function parsePnpmAuditReport(text: string): PnpmAuditReportResult {
  if (text.length > MAX_REPORT_CODE_UNITS) return { error: "tooLarge" };
  let json: unknown;
  try {
    json = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    return { error: "invalid" };
  }

  if (!isObject(json)) return { error: "invalid" };
  if (Object.hasOwn(json, "error")) return { error: "auditFailed" };
  if (!isObject(json.advisories)) return { error: "invalid" };
  const metadata = metadataSchema.safeParse(json.metadata);
  if (!metadata.success) return { error: "invalid" };
  const rawAdvisories = Object.values(json.advisories);
  if (exceedsRecordLimit(rawAdvisories)) return { error: "tooLarge" };

  const advisories: PnpmAuditAdvisory[] = [];
  for (const rawAdvisory of rawAdvisories) {
    const advisory = advisorySchema.safeParse(rawAdvisory);
    if (!advisory.success) return { error: "invalid" };
    advisories.push(toAdvisory(advisory.data));
  }
  const counts = metadata.data.vulnerabilities;
  const countMismatch = severityLevels.some(
    (severity) =>
      advisories.filter((advisory) => advisory.severity === severity).length !==
      counts[severity],
  );
  advisories.sort(
    (left, right) =>
      severityLevels.indexOf(left.severity) -
      severityLevels.indexOf(right.severity),
  );
  return { advisories, countMismatch };
}
