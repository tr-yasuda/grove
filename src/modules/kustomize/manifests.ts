import { isDeepStrictEqual } from "node:util";
import { parseAllDocuments } from "yaml";
import { text } from "../git/validation.ts";
import type { KustomizeResult, ResourceChange } from "./contract.ts";

const MAX_COMPARISON_BYTES = 512 * 1024;
const MAX_CHANGED_RESOURCES = 300;
const MAX_FIELDS_PER_RESOURCE = 100;

type Identity = Pick<
  ResourceChange,
  "apiVersion" | "kind" | "namespace" | "name"
>;
type Resource = { identity: Identity; body: Record<string, unknown> };

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function resourceIdentity(value: Record<string, unknown>): Identity {
  const { apiVersion, kind, metadata } = value;
  if (!object(metadata)) throw Error("Missing resource metadata");
  const { name, namespace } = metadata;
  if (
    typeof apiVersion !== "string" ||
    apiVersion.length === 0 ||
    typeof kind !== "string" ||
    kind.length === 0 ||
    typeof name !== "string" ||
    name.length === 0 ||
    (namespace !== undefined && typeof namespace !== "string")
  )
    throw Error("Invalid Kubernetes resource identity");
  return { apiVersion, kind, name, namespace: namespace ?? "" };
}

function resources(output: Buffer) {
  const found = new Map<string, Resource>();
  for (const document of parseAllDocuments(text(output), {
    intAsBigInt: true,
  })) {
    if (document.errors.length) throw Error("Invalid generated YAML");
    const body: unknown = document.toJS({ maxAliasCount: 0 });
    if (body === null) continue;
    if (!object(body)) throw Error("Invalid Kubernetes resource");
    const identity = resourceIdentity(body);
    const key = JSON.stringify([
      identity.apiVersion,
      identity.kind,
      identity.namespace,
      identity.name,
    ]);
    if (found.has(key)) throw Error("Duplicate Kubernetes resource");
    found.set(key, { identity, body });
  }
  return found;
}

function changedFields(
  before: Resource,
  after: Resource,
  remainingBytes: number,
) {
  const pending: { path: string; before: unknown; after: unknown }[] = [
    { path: "", before: before.body, after: after.body },
  ];
  const fields: string[] = [];
  while (pending.length) {
    const { path, before: left, after: right } = pending.pop()!;
    if (isDeepStrictEqual(left, right)) continue;
    // Keep credential key names and embedded values out of the renderer.
    const secretData =
      after.identity.kind === "Secret" &&
      ["/data", "/stringData"].includes(path);
    const canDescend =
      (object(left) && object(right)) ||
      (Array.isArray(left) && Array.isArray(right));
    if (!secretData && canDescend) {
      const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
      for (const key of keys) {
        pending.push({
          path: path + "/" + key.replaceAll("~", "~0").replaceAll("/", "~1"),
          before: Object.getOwnPropertyDescriptor(left, key)?.value,
          after: Object.getOwnPropertyDescriptor(right, key)?.value,
        });
      }
    } else {
      remainingBytes -=
        Buffer.byteLength(JSON.stringify(path)) + Number(fields.length > 0);
      if (remainingBytes < 0 || fields.length === MAX_FIELDS_PER_RESOURCE)
        return;
      fields.push(path);
    }
  }
  return fields.sort();
}

export function compareKustomizeManifests(
  before: Buffer,
  after: Buffer,
): KustomizeResult {
  let left: ReturnType<typeof resources>;
  try {
    left = resources(before);
  } catch {
    return { kind: "failed", side: "base" };
  }
  let right: ReturnType<typeof resources>;
  try {
    right = resources(after);
  } catch {
    return { kind: "failed", side: "worktree" };
  }
  const changes: ResourceChange[] = [];
  const result = { kind: "compared" as const, changes };
  let remainingBytes =
    MAX_COMPARISON_BYTES - Buffer.byteLength(JSON.stringify(result));
  for (const key of new Set([...left.keys(), ...right.keys()])) {
    const previous = left.get(key);
    const next = right.get(key);
    let change: ResourceChange | undefined;
    if (previous && next) {
      const fields = changedFields(previous, next, remainingBytes);
      if (!fields) return { kind: "comparisonLimit" };
      if (fields.length)
        change = { ...next.identity, status: "changed", fields };
    } else if (previous) {
      change = { ...previous.identity, status: "removed", fields: [] };
    } else if (next) {
      change = { ...next.identity, status: "added", fields: [] };
    }
    if (!change) continue;
    remainingBytes -=
      Buffer.byteLength(JSON.stringify(change)) + Number(changes.length > 0);
    if (remainingBytes < 0 || changes.length === MAX_CHANGED_RESOURCES)
      return { kind: "comparisonLimit" };
    changes.push(change);
  }
  return result;
}
