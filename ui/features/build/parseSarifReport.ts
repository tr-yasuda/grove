import { sarifArtifacts, type SarifArtifact } from "./sarifArtifacts.ts";
import { sarifObject } from "./sarifValues.ts";

const MAX_REPORT_BYTES = 8 * 1024 * 1024;
const MAX_RUNS = 100;
const MAX_FINDINGS = 10_000;
const MAX_LOCATIONS = 25_000;
const MAX_LOCATIONS_PER_FINDING = 100;
const MAX_ARTIFACTS_PER_RUN = 50_000;
const MAX_REPOSITORIES_PER_RUN = 100;
const MAX_URI_BASES_PER_RUN = 512;
const MAX_COMPONENTS_PER_RUN = 100;
const MAX_INVOCATIONS_PER_RUN = 512;
const MAX_RULES_PER_COMPONENT = 20_000;
const MAX_TEXT_CHARS = 4_096;

export const sarifLevels = ["error", "warning", "note", "none"] as const;
function level(value: unknown) {
  return sarifLevels.find((level) => value === level);
}

export type SarifColumns = "unicodeCodePoints" | "utf16CodeUnits";
export type SarifRegion = {
  startLine: number;
  startColumn?: number;
  endLine: number;
  endColumn?: number;
  charOffset?: number;
  charLength?: number;
  byteOffset?: number;
  byteLength?: number;
  snippet?: string;
};
export type SarifLocation = SarifArtifact & {
  region?: SarifRegion;
  reportedLine?: number;
  reportedColumn?: number;
};
export type SarifFinding = {
  id: number;
  tool: string;
  rule?: string;
  severity: ReturnType<typeof level>;
  baselineOnly: boolean;
  suppressionAccepted: boolean;
  message: string;
  locations: SarifLocation[];
  columns?: SarifColumns;
  newlines?: string[];
};

export type SarifReport = {
  findings: SarifFinding[];
  incomplete: boolean;
};
type ParseResult = SarifReport | { error: "invalid" | "tooLarge" };

function positiveInteger(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : undefined;
}

function nonnegativeInteger(value: unknown) {
  return value === 0 ? 0 : positiveInteger(value);
}

function regionOf(value: Record<string, unknown>): SarifRegion | undefined {
  const startLine = positiveInteger(value.startLine);
  const endLine = positiveInteger(
    value.endLine === undefined ? value.startLine : value.endLine,
  );
  const startColumn = positiveInteger(value.startColumn);
  const endColumn = positiveInteger(value.endColumn);
  const charOffset = nonnegativeInteger(value.charOffset);
  const charLength = nonnegativeInteger(value.charLength);
  const byteOffset = nonnegativeInteger(value.byteOffset);
  const byteLength = nonnegativeInteger(value.byteLength);
  const snippet = sarifObject(value.snippet).text;
  if (
    !startLine ||
    !endLine ||
    endLine < startLine ||
    (value.startColumn !== undefined && !startColumn) ||
    (value.endColumn !== undefined && !endColumn) ||
    (value.charOffset !== undefined &&
      value.charOffset !== -1 &&
      charOffset === undefined) ||
    (value.charLength !== undefined && charLength === undefined) ||
    (value.byteOffset !== undefined &&
      value.byteOffset !== -1 &&
      byteOffset === undefined) ||
    (value.byteLength !== undefined && byteLength === undefined) ||
    (startLine === endLine &&
      endColumn !== undefined &&
      endColumn < (startColumn ?? 1))
  )
    return;
  return {
    startLine,
    startColumn,
    endLine,
    endColumn,
    charOffset,
    charLength,
    byteOffset,
    byteLength,
    snippet: typeof snippet === "string" ? snippet : undefined,
  };
}

function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function string(value: unknown) {
  return typeof value === "string" ? value.slice(0, MAX_TEXT_CHARS) : undefined;
}

function textOf(value: Record<string, unknown>) {
  return string(value.text) ?? string(value.markdown);
}

function ruleReferences(tool: Record<string, unknown>) {
  const components = [
    sarifObject(tool.driver),
    ...array(tool.extensions).map(sarifObject),
  ].map((component) => {
    const descriptors = array(component.rules).map(sarifObject);
    return {
      component,
      descriptors,
      byId: new Map(
        descriptors.map((descriptor) => [descriptor.id, descriptor]),
      ),
    };
  });
  return (
    reference: Record<string, unknown>,
    id = string(reference.id),
    index = reference.index,
  ) => {
    const {
      index: componentIndex,
      name,
      guid,
    } = sarifObject(reference.toolComponent);
    const selection =
      typeof componentIndex === "number" && componentIndex >= 0
        ? components[componentIndex + 1]
        : typeof name === "string" || typeof guid === "string"
          ? components.find(
              ({ component }) =>
                (name === undefined || component.name === name) &&
                (guid === undefined || component.guid === guid),
            )
          : components[0];
    const descriptor =
      typeof index === "number" && index >= 0
        ? selection?.descriptors[index]
        : selection?.byId.get(id);
    return { component: selection?.component, descriptor };
  };
}

function findingMessage(
  value: unknown,
  descriptor?: Record<string, unknown>,
  component?: Record<string, unknown>,
) {
  const message = sarifObject(value);
  const id = typeof message.id === "string" ? message.id : undefined;
  const ruleMessages = sarifObject(descriptor?.messageStrings);
  const globalMessages = sarifObject(component?.globalMessageStrings);
  const template =
    textOf(message) ??
    (id && textOf(sarifObject(ruleMessages[id] ?? globalMessages[id]))) ??
    "";
  const args = array(message.arguments);
  return template
    .replace(/\{\{|\}\}|\{(\d+)\}/g, (placeholder, index: string | undefined) =>
      index === undefined
        ? placeholder[0]
        : (string(args[Number(index)])?.slice(0, 256) ?? placeholder),
    )
    .slice(0, MAX_TEXT_CHARS);
}

export function parseSarifReport(input: string): ParseResult {
  if (
    input.length > MAX_REPORT_BYTES ||
    new TextEncoder().encode(input).length > MAX_REPORT_BYTES
  )
    return { error: "tooLarge" };
  let document: Record<string, unknown>;
  try {
    document = sarifObject(JSON.parse(input.replace(/^\uFEFF/, "")));
  } catch {
    return { error: "invalid" };
  }
  if (
    document.version !== "2.1.0" ||
    (!Array.isArray(document.runs) && document.runs !== null)
  )
    return { error: "invalid" };
  const runs = array(document.runs);
  if (runs.length > MAX_RUNS) return { error: "tooLarge" };
  const findings: SarifFinding[] = [];
  let locationsCount = 0;
  let incomplete =
    document.runs === null ||
    array(document.inlineExternalProperties).length > 0;
  for (const value of runs) {
    const run = sarifObject(value);
    const tool = sarifObject(run.tool);
    const driver = sarifObject(tool.driver);
    const name = string(driver.name);
    const hasResults = run.results !== undefined && run.results !== null;
    if (!name || (hasResults && !Array.isArray(run.results)))
      return { error: "invalid" };
    const results = array(run.results);
    const extensions = array(tool.extensions);
    const invocations = array(run.invocations);
    if (
      findings.length + results.length > MAX_FINDINGS ||
      array(run.artifacts).length > MAX_ARTIFACTS_PER_RUN ||
      array(run.versionControlProvenance).length > MAX_REPOSITORIES_PER_RUN ||
      extensions.length > MAX_COMPONENTS_PER_RUN ||
      invocations.length > MAX_INVOCATIONS_PER_RUN ||
      [driver, ...extensions.map(sarifObject)].some(
        (component) => array(component.rules).length > MAX_RULES_PER_COMPONENT,
      ) ||
      Object.keys(sarifObject(run.originalUriBaseIds)).length >
        MAX_URI_BASES_PER_RUN
    )
      return { error: "tooLarge" };
    incomplete ||=
      !hasResults ||
      run.externalPropertyFileReferences !== undefined ||
      invocations.some(
        (invocation) => sarifObject(invocation).executionSuccessful === false,
      );
    const artifact = sarifArtifacts(run);
    const columns =
      run.columnKind === "unicodeCodePoints" ||
      run.columnKind === "utf16CodeUnits"
        ? run.columnKind
        : undefined;
    const newlines =
      run.newlineSequences === undefined
        ? undefined
        : Array.isArray(run.newlineSequences) &&
            run.newlineSequences.every(
              (value): value is string => typeof value === "string",
            )
          ? run.newlineSequences
          : [];
    const resolveRule = ruleReferences(tool);
    const overrides = invocations.map((invocation) => {
      const entries = new Map<
        Record<string, unknown>,
        NonNullable<ReturnType<typeof level>>
      >();
      for (const value of array(
        sarifObject(invocation).ruleConfigurationOverrides,
      )) {
        const override = sarifObject(value);
        const { descriptor } = resolveRule(sarifObject(override.descriptor));
        const severity = level(sarifObject(override.configuration).level);
        if (descriptor && severity) entries.set(descriptor, severity);
      }
      return entries;
    });
    for (const value of results) {
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        incomplete = true;
        continue;
      }
      const result = sarifObject(value);
      const baselineOnly = result.baselineState === "absent";
      const reference = sarifObject(result.rule);
      const ruleId = string(result.ruleId) ?? string(reference.id);
      const { descriptor, component } = resolveRule(
        reference,
        ruleId,
        reference.index ?? result.ruleIndex,
      );
      const recordedInvocation = sarifObject(result.provenance).invocationIndex;
      const invocation =
        result.provenance !== undefined &&
        recordedInvocation === undefined &&
        overrides.length === 1
          ? 0
          : recordedInvocation;
      const override =
        typeof invocation === "number" && descriptor
          ? overrides[invocation]?.get(descriptor)
          : undefined;
      const locations = array(result.locations);
      locationsCount += locations.length;
      if (
        locations.length > MAX_LOCATIONS_PER_FINDING ||
        locationsCount > MAX_LOCATIONS
      )
        return { error: "tooLarge" };
      findings.push({
        id: findings.length,
        tool: name,
        rule: ruleId ?? string(descriptor?.id),
        severity:
          result.level === undefined
            ? result.kind && result.kind !== "fail"
              ? "none"
              : (override ??
                level(sarifObject(descriptor?.defaultConfiguration).level) ??
                "warning")
            : level(result.level),
        message: findingMessage(result.message, descriptor, component),
        baselineOnly,
        suppressionAccepted: array(result.suppressions).some((suppression) => {
          const { kind, status } = sarifObject(suppression);
          return (
            status === "accepted" &&
            (kind === "inSource" || kind === "external")
          );
        }),
        locations: locations.map((value): SarifLocation => {
          const physical = sarifObject(sarifObject(value).physicalLocation);
          const region = sarifObject(physical.region);
          const { path, source } = artifact(physical.artifactLocation);
          return {
            path,
            source: baselineOnly ? undefined : source,
            region: regionOf(region),
            reportedLine: positiveInteger(region.startLine),
            reportedColumn: positiveInteger(region.startColumn),
          };
        }),
        columns,
        newlines,
      });
    }
  }
  return { findings, incomplete };
}
