import { isScalar, parseAllDocuments, visit } from "yaml";
import type { HelmResourceChange, HelmResourceIdentity } from "./contract.ts";
import { utf8 } from "../git/validation.ts";

const MAX_RESOURCE_NODES = 100_000;
const MAX_RESOURCE_DEPTH = 64;
const mergeKey = Symbol("YAML merge key");

type Resource = { identity: HelmResourceIdentity; content: string };
type Manifest =
  | { kind: "resources"; resources: Map<string, Resource> }
  | { kind: "invalidManifest" | "duplicateResource" };

class ManifestError extends Error {}

function object(value: unknown): Map<unknown, unknown> {
  if (!(value instanceof Map)) throw new ManifestError();
  return value;
}

function jsonKey(value: unknown): string {
  if (
    typeof value === "string" ||
    typeof value === "boolean" ||
    typeof value === "bigint"
  )
    return String(value);
  throw new ManifestError();
}

function identifier(value: unknown, pattern: RegExp, limit: number) {
  if (typeof value !== "string" || value.length > limit || !pattern.test(value))
    throw new ManifestError();
  return value;
}

const apiVersion =
  /^(?:[a-z0-9][a-z0-9.-]*\/)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const kindName = /^[A-Za-z][A-Za-z0-9]*$/;
const metadataName = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/;

export function helmResources(manifest: Uint8Array): Manifest {
  try {
    const documents = parseAllDocuments(
      utf8(
        Buffer.from(manifest.buffer, manifest.byteOffset, manifest.byteLength),
      ),
      {
        schema: "yaml-1.1",
        intAsBigInt: true,
        uniqueKeys: false,
        // Kubernetes' YAML loader keeps dates and base-60 numbers as strings.
        customTags: (tags) =>
          tags.filter((tag) =>
            typeof tag === "string"
              ? !["timestamp", "intTime", "floatTime"].includes(tag)
              : tag.tag !== "tag:yaml.org,2002:timestamp" &&
                tag.format !== "TIME",
          ),
      },
    );
    const resources = new Map<string, Resource>();
    let nodes = 0;
    function canonical(value: unknown, depth: number): unknown {
      if (++nodes > MAX_RESOURCE_NODES || depth > MAX_RESOURCE_DEPTH)
        throw new ManifestError();
      if (
        value === null ||
        typeof value === "string" ||
        typeof value === "boolean"
      )
        return value;
      if (typeof value === "bigint") return ["integer", String(value)];
      if (typeof value === "number" && Number.isFinite(value)) return value;
      if (Array.isArray(value))
        return ["array", value.map((item) => canonical(item, depth + 1))];
      const properties = new Map<string, unknown>();
      for (const [key, valueToCompare] of object(value)) {
        const property = jsonKey(key);
        if (properties.has(property)) throw new ManifestError();
        properties.set(property, valueToCompare);
      }
      return [
        "object",
        [...properties.keys()]
          .sort()
          .map((key) => [key, canonical(properties.get(key), depth + 1)]),
      ];
    }

    function collect(value: unknown, depth: number): boolean {
      if (++nodes > MAX_RESOURCE_NODES || depth > MAX_RESOURCE_DEPTH)
        throw new ManifestError();
      const resource = object(value);
      const version = identifier(resource.get("apiVersion"), apiVersion, 316);
      const group = version.includes("/") ? version.split("/")[0] : "";
      const kind = identifier(resource.get("kind"), kindName, 63);
      if (version === "v1" && kind === "List") {
        const children: unknown = resource.get("items");
        if (!Array.isArray(children)) throw new ManifestError();
        return children.every((child) => collect(child, depth + 1));
      }
      const metadata = object(resource.get("metadata"));
      const name = identifier(metadata.get("name"), metadataName, 253);
      const namespace = metadata.has("namespace")
        ? identifier(metadata.get("namespace"), metadataName, 63)
        : null;
      const identity = { group, kind, namespace, name };
      const key = JSON.stringify([group, kind, namespace, name]);
      if (resources.has(key)) return false;
      resources.set(key, {
        identity,
        content: JSON.stringify(canonical(resource, 0)),
      });
      return true;
    }

    for (const document of documents) {
      if (document.errors.length || document.warnings.length)
        throw new ManifestError();
      // Validate before conversion can overwrite a key. Checking each map
      // once avoids the YAML composer's pairwise scan on wide maps.
      visit(document, {
        Map(_, map) {
          const keys = new Set<unknown>();
          for (const { key } of map.items) {
            if (!isScalar(key)) throw new ManifestError();
            const value: unknown = key.value;
            const identity =
              typeof value === "symbol" ? mergeKey : jsonKey(value);
            if (keys.has(identity)) throw new ManifestError();
            keys.add(identity);
          }
        },
      });
      const value: unknown = document.toJS({
        mapAsMap: true,
        maxAliasCount: 30,
      });
      if (value !== null && !collect(value, 0))
        return { kind: "duplicateResource" };
    }
    return { kind: "resources", resources };
  } catch {
    return { kind: "invalidManifest" };
  }
}

export function* changesBetweenHelmResources(
  base: Map<string, Resource>,
  workspace: Map<string, Resource>,
): Generator<HelmResourceChange> {
  for (const key of [
    ...new Set([...base.keys(), ...workspace.keys()]),
  ].sort()) {
    const before = base.get(key);
    const after = workspace.get(key);
    if (!before && after) yield { ...after.identity, change: "added" };
    else if (before && !after) yield { ...before.identity, change: "removed" };
    else if (before && after && before.content !== after.content)
      yield { ...after.identity, change: "changed" };
  }
}
