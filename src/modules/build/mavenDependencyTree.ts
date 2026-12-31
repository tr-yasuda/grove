import { z } from "zod";

const MAX_DEPENDENCY_NODES = 2_048;
const MAX_DEPENDENCY_DEPTH = 64;
// History can load 150 job results per page. Bound both the report and its expanded representation.
const MAX_REPORT_UTF16 = 128 * 1_024;

const MAVEN_ID = /^[A-Za-z0-9_.-]+$/u;
const COORDINATE_PART = /^[^:\s\p{Cc}\p{Cf}\p{Cs}\uFFFD]+$/u;
const NOTE_PREFIXES = [
  "version managed from ",
  "scope managed from ",
  "scope updated from ",
  "scope not updated to ",
];

function isDependencyNote(note: string): boolean {
  if (note === "optional") return true;
  let previousPrefix = -1;
  for (const item of note.split("; ")) {
    const index = NOTE_PREFIXES.findIndex((prefix) => item.startsWith(prefix));
    if (index <= previousPrefix) return false;
    const value = item.slice(NOTE_PREFIXES[index].length);
    // The premanaged version may be a range containing spaces, e.g. "[1, 2)".
    if (index === 0) {
      if (
        !value ||
        value !== value.trim() ||
        /[:\p{Cc}\p{Cf}\p{Cs}\uFFFD]/u.test(value)
      )
        return false;
    } else if (!MAVEN_ID.test(value)) {
      return false;
    }
    previousPrefix = index;
  }
  return true;
}

function isRootCoordinate(root: string): boolean {
  const parts = root.split(":");
  return (
    (parts.length === 4 || parts.length === 5) &&
    MAVEN_ID.test(parts[0]) &&
    MAVEN_ID.test(parts[1]) &&
    parts.slice(2).every((part) => COORDINATE_PART.test(part))
  );
}

const dependencyNodeSchema = z
  .object({
    depth: z.int().min(1).max(MAX_DEPENDENCY_DEPTH),
    groupId: z.string().regex(MAVEN_ID),
    artifactId: z.string().regex(MAVEN_ID),
    type: z.string().regex(COORDINATE_PART),
    classifier: z.string().regex(COORDINATE_PART).optional(),
    version: z.string().regex(COORDINATE_PART),
    scope: z.string().regex(MAVEN_ID),
    omitted: z.enum(["conflict", "duplicate", "cycle"]).optional(),
    winner: z.string().regex(COORDINATE_PART).optional(),
    note: z.string().refine(isDependencyNote).optional(),
  })
  .refine(
    ({ omitted, winner }) =>
      (omitted === "conflict") === (winner !== undefined),
  );

const nodeFields = Object.keys(dependencyNodeSchema.shape);
export const mavenDependencyTreeSchema = z
  .custom<object>((value) => {
    if (!value || typeof value !== "object") return false;
    const root: unknown = Reflect.get(value, "root");
    const nodes: unknown = Reflect.get(value, "nodes");
    if (
      typeof root !== "string" ||
      root.length > MAX_REPORT_UTF16 ||
      !Array.isArray(nodes) ||
      nodes.length > MAX_DEPENDENCY_NODES
    )
      return false;

    let textLength = root.length;
    for (const node of nodes) {
      if (!node || typeof node !== "object") return false;
      for (const field of nodeFields) {
        const entry: unknown = Reflect.get(node, field);
        if (typeof entry === "string") textLength += entry.length;
      }
      if (textLength > MAX_REPORT_UTF16) return false;
    }
    return true;
  })
  .pipe(
    z
      .object({
        root: z.string().refine(isRootCoordinate),
        nodes: z.array(dependencyNodeSchema),
      })
      .refine(({ nodes }) => {
        let previousDepth = 0;
        let previousOmitted = false;
        for (const node of nodes) {
          if (
            node.depth > previousDepth + 1 ||
            (previousOmitted && node.depth > previousDepth)
          ) {
            return false;
          }
          previousDepth = node.depth;
          previousOmitted = node.omitted !== undefined;
        }
        return true;
      }),
  );

export type MavenDependencyTree = z.infer<typeof mavenDependencyTreeSchema>;
type MavenDependencyNode = MavenDependencyTree["nodes"][number];

function parseDependencyNode(
  description: string,
  depth: number,
): MavenDependencyNode | undefined {
  const isOmitted = description.startsWith("(");
  const separator = isOmitted ? " - " : " (";
  const noteStart = description.indexOf(separator);
  if (isOmitted && noteStart < 0) return;
  if (noteStart >= 0 && !description.endsWith(")")) return;
  const coordinate = description.slice(
    isOmitted ? 1 : 0,
    noteStart < 0 ? undefined : noteStart,
  );
  const parts = coordinate.split(":");
  if (parts.length !== 5 && parts.length !== 6) return;
  const [groupId, artifactId, type] = parts;
  const [version, scope] = parts.slice(-2);
  const node: MavenDependencyNode = {
    depth,
    groupId,
    artifactId,
    type,
    version,
    scope,
  };
  if (parts.length === 6) node.classifier = parts[3];

  if (noteStart >= 0) {
    const annotation = description.slice(noteStart + separator.length, -1);
    if (isOmitted) {
      const notes = annotation.split("; ");
      const reason = notes.pop();
      if (reason === "omitted for duplicate") {
        node.omitted = "duplicate";
      } else if (reason === "omitted for cycle") {
        node.omitted = "cycle";
      } else {
        const conflict = /^omitted for conflict with (\S+)$/u.exec(
          reason ?? "",
        );
        if (!conflict) return;
        node.omitted = "conflict";
        node.winner = conflict[1];
      }
      if (notes.length) node.note = notes.join("; ");
    } else {
      node.note = annotation;
    }
  }
  return node;
}

export function parseMavenDependencyTree(
  text: string,
): MavenDependencyTree | undefined {
  if (text.length > MAX_REPORT_UTF16) return;
  const [root, ...lines] = text.split(/\r?\n/u);
  // Maven writes every node with println, including the root of an empty tree.
  if (!root || lines.pop() !== "" || lines.length > MAX_DEPENDENCY_NODES)
    return;

  const nodes: MavenDependencyNode[] = [];
  const branchFills: string[] = [];
  for (const line of lines) {
    const branch = /^(?:\|  |   )*([+\\])- /u.exec(line);
    if (!branch) return;
    const depth = branch[0].length / 3;
    if (depth > MAX_DEPENDENCY_DEPTH || depth > branchFills.length + 1) return;
    if (branchFills[depth - 1] === "   ") return;
    for (let index = depth; index < branchFills.length; index++) {
      if (branchFills[index] === "|  ") return;
    }
    const ancestry = branchFills.slice(0, depth - 1).join("");
    if (!line.startsWith(ancestry)) return;

    const node = parseDependencyNode(line.slice(branch[0].length), depth);
    if (!node) return;
    nodes.push(node);
    branchFills.length = depth - 1;
    branchFills.push(branch[1] === "+" ? "|  " : "   ");
  }
  if (branchFills.includes("|  ")) return;
  return mavenDependencyTreeSchema.safeParse({ root, nodes }).data;
}
