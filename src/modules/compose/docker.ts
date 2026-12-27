import { execFile, spawn } from "node:child_process";
import { promisify, stripVTControlCharacters } from "node:util";
import { z } from "zod";

const execFileAsync = promisify(execFile);
const projectLabel = "com.docker.compose.project";
const workingDirectoryLabel = `${projectLabel}.working_dir`;
const SERVICE_STATUS_MAX_BYTES = 1024 * 1024;
const LOG_TAIL_LINES = 200;
const LOG_TAIL_MAX_BYTES = 64 * 1024;
const containerName = z
  .string()
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/)
  .max(255);
const socket = z
  .string()
  .regex(/^unix:\/\/\/.+$/u)
  .max(4096)
  .refine((host) =>
    [...host].every((character) => character >= " " && character !== "\u007f"),
  );
const contextName = z
  .string()
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.+-]*$/)
  .max(1024);
const dockerContext = z.strictObject({ name: contextName, host: socket });
export type DockerContext = z.infer<typeof dockerContext>;

const container = z.object({
  id: z.string().regex(/^[a-f0-9]{64}$/),
  project: z
    .string()
    .regex(/^[a-z0-9][a-z0-9_-]*$/)
    .max(255),
  service: z
    .string()
    .regex(/^[a-zA-Z0-9_.-]+$/)
    .max(255),
  name: containerName,
  state: z
    .string()
    .regex(/^[a-z]+$/)
    .max(32),
});
const composeLabels = container.pick({ project: true, service: true }).extend({
  worktree: z.string(),
  oneOff: z.string(),
});
const listedContainer = container.extend({
  // Docker includes slash-delimited legacy link aliases in --no-trunc .Names.
  name: z
    .string()
    .transform((names) => names.split(",").find((name) => !name.includes("/")))
    .pipe(containerName),
});
export type ComposeContainer = z.infer<typeof container>;
export const composeLogTarget = z.strictObject({
  context: dockerContext,
  container: container.omit({ state: true }).strict(),
});
export type ComposeLogTarget = z.infer<typeof composeLogTarget>;
const containerFormat = [
  '"id":{{json .ID}}',
  '"name":{{json .Names}}',
  '"state":{{json .State}}',
  `"worktree":{{json (.Label "${workingDirectoryLabel}")}}`,
  `"project":{{json (.Label "${projectLabel}")}}`,
  '"service":{{json (.Label "com.docker.compose.service")}}',
  '"oneOff":{{json (.Label "com.docker.compose.oneoff")}}',
].join(",");

function dockerEnvironment() {
  const { PATH, HOME, DOCKER_CONFIG } = process.env;
  return { PATH, HOME, DOCKER_CONFIG };
}

async function captureDockerOutput(
  args: string[],
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const { stdout } = await execFileAsync("docker", args, {
    env,
    signal,
    maxBuffer: SERVICE_STATUS_MAX_BYTES,
    killSignal: "SIGKILL",
  });
  return stdout.replace(/\r?\n$/, "");
}

export async function activeDockerContext(
  signal: AbortSignal,
): Promise<DockerContext | undefined> {
  const { DOCKER_CONTEXT, DOCKER_HOST } = process.env;
  const env = { ...dockerEnvironment(), DOCKER_CONTEXT, DOCKER_HOST };
  const name = contextName.parse(
    await captureDockerOutput(["context", "show"], env, signal),
  );
  const host = await captureDockerOutput(
    [
      "context",
      "inspect",
      "--format",
      '{{ (index .Endpoints "docker").Host }}',
      "--",
      name,
    ],
    env,
    signal,
  );
  return socket.safeParse(host).success ? { name, host } : undefined;
}

export async function composeContainers(
  context: DockerContext,
  worktree: string,
  signal: AbortSignal,
  id?: string,
): Promise<ComposeContainer[]> {
  const rows = await captureDockerOutput(
    [
      "--host",
      context.host,
      "container",
      "ls",
      "--all",
      "--no-trunc",
      "--filter",
      `label=${workingDirectoryLabel}=${worktree}`,
      ...(id ? ["--filter", `id=${id}`] : []),
      "--format",
      `{${containerFormat}}`,
    ],
    dockerEnvironment(),
    signal,
  );
  if (!rows) return [];
  return rows
    .split("\n")
    .flatMap((line) => {
      const row: unknown = JSON.parse(line);
      const labels = composeLabels.safeParse(row);
      if (
        !labels.success ||
        labels.data.worktree !== worktree ||
        labels.data.oneOff.toLowerCase() !== "false"
      )
        return [];
      return [listedContainer.parse(row)];
    })
    .sort(
      (a, b) =>
        a.project.localeCompare(b.project) ||
        a.service.localeCompare(b.service) ||
        a.name.localeCompare(b.name),
    );
}

export async function containerLogTail(
  context: DockerContext,
  id: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const output = Buffer.alloc(LOG_TAIL_MAX_BYTES);
  let writeOffset = 0;
  let retainedBytes = 0;
  let truncated = false;
  // A shared pipe keeps the Docker CLI's writes to stdout and stderr in
  // order when the oldest bytes are dropped from the buffer.
  const child = spawn(
    "/bin/sh",
    [
      "-c",
      'exec docker "$@" 2>&1',
      "docker",
      "--host",
      context.host,
      "container",
      "logs",
      "--tail",
      String(LOG_TAIL_LINES),
      "--timestamps",
      "--",
      id,
    ],
    {
      env: dockerEnvironment(),
      signal,
      killSignal: "SIGKILL",
      stdio: ["ignore", "pipe", "ignore"],
    },
  );
  function collect(chunk: Buffer) {
    truncated ||= retainedBytes + chunk.byteLength > output.byteLength;
    const tail = chunk.subarray(-output.byteLength);
    const beforeWrap = Math.min(
      tail.byteLength,
      output.byteLength - writeOffset,
    );
    tail.copy(output, writeOffset, 0, beforeWrap);
    tail.copy(output, 0, beforeWrap);
    writeOffset = (writeOffset + tail.byteLength) % output.byteLength;
    retainedBytes = Math.min(
      retainedBytes + tail.byteLength,
      output.byteLength,
    );
  }
  child.stdout.on("data", collect);
  await new Promise<void>((done, reject) => {
    child.once("error", reject);
    child.once("close", (status) => {
      if (status === 0) done();
      else reject(Error("Docker logs failed"));
    });
  });
  const retained =
    retainedBytes === output.byteLength
      ? Buffer.concat([
          output.subarray(writeOffset),
          output.subarray(0, writeOffset),
        ])
      : output.subarray(0, retainedBytes);
  let start = 0;
  if (truncated) {
    while (start < retained.length && (retained[start] & 0xc0) === 0x80)
      start++;
  }
  return {
    text: stripVTControlCharacters(retained.toString("utf8", start)),
    truncated,
  };
}
