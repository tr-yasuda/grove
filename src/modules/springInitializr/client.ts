import { z } from "zod";
import {
  MAX_SPRING_DEPENDENCIES,
  type SpringProjectRequest,
} from "./request.ts";

const INITIALIZR_ROOT = "https://start.spring.io/";
const INITIALIZR_TIMEOUT_MS = 20_000;
// Currently about 80 KiB. Leave room for catalog growth while bounding the IPC response.
const MAX_METADATA_BYTES = 1024 * 1024;

const option = z.object({ id: z.string().min(1), name: z.string().min(1) });
const select = z
  .object({ default: z.string(), values: z.array(option).min(1) })
  .refine(({ default: id, values }) => values.some((value) => value.id === id));
const text = z.object({ default: z.string().min(1) });
const metadata = z.object({
  groupId: text,
  artifactId: text,
  bootVersion: select,
  javaVersion: select,
  dependencies: z.object({
    values: z.array(
      z.object({
        name: z.string(),
        values: z.array(option.extend({ description: z.string().optional() })),
      }),
    ),
  }),
});

async function readResponse(url: URL, accept: string, maxBytes: number) {
  const response = await fetch(url, {
    headers: { Accept: accept },
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.timeout(INITIALIZR_TIMEOUT_MS),
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw Error("Spring Initializr returned no usable response.");
  }
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > maxBytes)
      throw Error("Spring Initializr response is too large.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, bytes);
}

export async function springInitializrOptions() {
  const body = await readResponse(
    new URL(INITIALIZR_ROOT),
    "application/vnd.initializr.v2.3+json",
    MAX_METADATA_BYTES,
  );
  const result = metadata.safeParse(JSON.parse(body.toString("utf8")));
  if (!result.success)
    throw Error("Spring Initializr returned an invalid catalog.");
  const { groupId, artifactId, bootVersion, javaVersion, dependencies } =
    result.data;
  return {
    groupId: groupId.default,
    artifactId: artifactId.default,
    bootVersion,
    javaVersion,
    dependencies: dependencies.values,
    dependencyLimit: MAX_SPRING_DEPENDENCIES,
  };
}

// The Maven starter is normally under 20 KiB, including the wrapper scripts.
const MAX_ARCHIVE_BYTES = 4 * 1024 * 1024;

export function downloadSpringProject({
  groupId,
  artifactId,
  bootVersion,
  javaVersion,
  dependencies,
}: Omit<SpringProjectRequest, "parentId">) {
  const url = new URL("starter.tgz", INITIALIZR_ROOT);
  url.search = new URLSearchParams({
    type: "maven-project",
    language: "java",
    packaging: "jar",
    groupId,
    artifactId,
    bootVersion,
    javaVersion,
    dependencies: [...new Set(dependencies)].join(","),
  }).toString();
  return readResponse(url, "application/x-compress", MAX_ARCHIVE_BYTES);
}
