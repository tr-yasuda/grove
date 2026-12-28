import { constants } from "node:fs";
import {
  access,
  lstat,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join } from "node:path";
import { isScalar, parseDocument, visit } from "yaml";
import { z } from "zod";
import {
  checkedRegularFile,
  readExactBytes,
  sameVersion,
} from "../git/files.ts";
import { utf8 } from "../git/validation.ts";
import { withWorktreeDirectory } from "../git/worktreeDirectory.ts";
import type { ComposeConfigSelection } from "./configContract.ts";
import { runComposeConfig } from "./configProcess.ts";

const MAX_COMPOSE_FILE_BYTES = 128 * 1024;
class ComposeInputChanged extends Error {}
const port = z.object({
  target: z.int().min(1).max(65535),
  published: z
    .string()
    .regex(/^\d{1,5}(?:-\d{1,5})?$/)
    .optional(),
  host_ip: z.string().max(64).optional(),
  protocol: z
    .string()
    .regex(/^[a-z][a-z0-9-]*$/i)
    .max(16),
});
const serviceName = z
  .string()
  .regex(/^[a-zA-Z0-9_.-]+$/)
  .max(255);
const modelSchema = z.object({
  name: z
    .string()
    .regex(/^[a-z0-9][a-z0-9_-]*$/)
    .max(255),
  services: z.unknown(),
});
const serviceSchema = z.object({
  image: z.string().max(1024).optional(),
  ports: z.array(port).default([]),
  depends_on: z.unknown().default({}),
});

function serviceEntries(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("Docker Compose returned an invalid service mapping");
  return Object.entries(value).map(
    ([name, entry]: [string, unknown]) =>
      [serviceName.parse(name), entry] as const,
  );
}

function map(value: unknown): Map<unknown, unknown> {
  return value instanceof Map ? value : new Map();
}

function loadConfigDocument(source: string) {
  const document = parseDocument(source, {
    merge: true,
    customTags: [
      { tag: "!override", collection: "map" },
      { tag: "!override", collection: "seq" },
      { tag: "!override", resolve: (value: string) => value },
      { tag: "!reset", collection: "map" },
      { tag: "!reset", collection: "seq" },
      { tag: "!reset", resolve: () => null },
    ],
  });
  if (
    document.directives?.yaml.version !== "1.2" ||
    document.errors.length ||
    document.warnings.length
  )
    return { kind: "invalidConfig" } as const;

  if (!document.contents) return { kind: "document", text: "" } as const;
  let nonStringKey = false;
  visit(document, {
    Pair(_index, { key }) {
      if (
        isScalar(key) &&
        (typeof key.value === "string" ||
          (typeof key.value === "symbol" && key.source === "<<"))
      )
        return;
      nonStringKey = true;
      return visit.BREAK;
    },
  });
  if (nonStringKey) return { kind: "invalidConfig" } as const;

  const decoded: unknown = document.toJS({ mapAsMap: true });
  if (!(decoded instanceof Map)) return { kind: "invalidConfig" } as const;
  if (decoded.has("include")) return { kind: "externalConfig" } as const;
  for (const group of ["services", "jobs"]) {
    for (const workload of map(decoded.get(group)).values()) {
      const fields = map(workload);
      const preStart = fields.get("pre_start");
      const containers = [
        fields,
        ...(Array.isArray(preStart) ? preStart.map(map) : []),
      ];
      if (
        fields.has("extends") ||
        containers.some(
          (container) =>
            container.has("env_file") || container.has("label_file"),
        )
      )
        return { kind: "externalConfig" } as const;
    }
  }
  for (const group of ["configs", "secrets"]) {
    for (const resource of map(decoded.get(group)).values()) {
      if (map(resource).has("file")) return { kind: "externalConfig" } as const;
    }
  }
  // Canonical YAML keeps Compose tags and aliases while giving the CLI the
  // same mapping keys this process checked.
  return {
    kind: "document",
    text: document.toString({ directives: false }),
  } as const;
}

async function installedDocker(signal: AbortSignal) {
  for (const directory of process.env.PATH?.split(delimiter) ?? []) {
    signal.throwIfAborted();
    if (!isAbsolute(directory)) continue;
    try {
      const docker = await realpath(join(directory, "docker"));
      if (!(await lstat(docker)).isFile()) continue;
      await access(docker, constants.X_OK);
      return docker;
    } catch (error) {
      if (
        !(error instanceof Error && "code" in error) ||
        !["ENOENT", "ENOTDIR", "EACCES", "ELOOP"].includes(String(error.code))
      )
        throw error;
    }
  }
}

function summary(output: string) {
  const model = modelSchema.parse(JSON.parse(output));
  return {
    kind: "config",
    project: model.name,
    services: serviceEntries(model.services)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([name, entry]) => {
        const { image, ports, depends_on } = serviceSchema.parse(entry);
        return {
          name,
          ...(image ? { image } : {}),
          dependencies: serviceEntries(depends_on)
            .map(([dependency]) => dependency)
            .sort(),
          ports,
        };
      }),
  } as const;
}

export async function inspectComposeConfig(
  worktree: string,
  { files, profiles }: ComposeConfigSelection,
  signal: AbortSignal,
) {
  const snapshots: {
    path: string;
    stat: Awaited<ReturnType<typeof checkedRegularFile>>["stat"];
  }[] = [];
  const documents: string[] = [];
  for (const path of files) {
    signal.throwIfAborted();
    const snapshot = await withWorktreeDirectory(
      worktree,
      dirname(path),
      async (directory) => {
        const file = await directory.openRegularFile(basename(path));
        try {
          const stat = await file.stat();
          if (stat.size > MAX_COMPOSE_FILE_BYTES)
            return { kind: "configTooLarge" } as const;
          const changed = () =>
            new ComposeInputChanged(
              "Docker Compose input changed during reading",
            );
          const bytes = await readExactBytes(file, stat.size, changed);
          if (!sameVersion(await file.stat(), stat)) throw changed();
          return { kind: "snapshot", stat, bytes } as const;
        } finally {
          await file.close();
        }
      },
    ).catch(
      (error: unknown) =>
        ({
          kind:
            error instanceof ComposeInputChanged
              ? "configChanged"
              : "configFile",
        }) as const,
    );
    if (snapshot.kind !== "snapshot") return { kind: snapshot.kind, path };

    try {
      const document = loadConfigDocument(utf8(snapshot.bytes));
      if (document.kind !== "document")
        return { kind: document.kind, path } as const;
      if (document.text) documents.push(document.text);
      snapshots.push({ path, stat: snapshot.stat });
    } catch {
      return { kind: "invalidConfig", path } as const;
    }
  }

  const docker = await installedDocker(signal);
  if (!docker) return { kind: "dockerMissing" } as const;
  const temporary = await mkdtemp(join(tmpdir(), "grove-compose-config-"));
  try {
    const project = join(
      temporary,
      "project",
      basename(dirname(join(worktree, files[0]))),
    );
    const dockerConfig = join(temporary, "docker");
    const emptyEnvironment = join(temporary, "empty.env");
    await mkdir(project, { recursive: true });
    await mkdir(dockerConfig);
    await writeFile(emptyEnvironment, "");
    signal.throwIfAborted();
    const stdout = await runComposeConfig(
      docker,
      [
        "--config",
        dockerConfig,
        "--host",
        `unix://${join(temporary, "no-daemon.sock")}`,
        "compose",
        "--project-directory",
        project,
        "--env-file",
        emptyEnvironment,
        ...profiles.flatMap((profile) => ["--profile", profile]),
        "-f",
        "-",
        "config",
        "--no-env-resolution",
        "--no-path-resolution",
        "--format",
        "json",
      ],
      project,
      documents.join("\n---\n"),
      signal,
    );

    for (const { path, stat } of snapshots) {
      const current = await checkedRegularFile(worktree, path).catch(
        () => undefined,
      );
      if (!current || !sameVersion(current.stat, stat))
        return { kind: "configChanged", path } as const;
    }
    return summary(stdout);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
