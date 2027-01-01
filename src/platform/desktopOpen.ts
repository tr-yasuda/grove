import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import type { WorktreeLocation } from "../modules/editor/location.ts";
import { validatePath } from "../modules/git/validation.ts";
import type { Session } from "../modules/sessions/session.ts";
import {
  absoluteDesktopPath,
  desktopAbsolutePath,
  desktopComparisonRequest,
  desktopComparisonUsage,
  MAX_DESKTOP_PATH_BYTES,
  parseDesktopComparison,
  resolveDesktopComparison,
  type DesktopComparisonRequest,
  type DesktopComparisonTarget,
} from "./desktopComparison.ts";

const MAX_PENDING_OPEN_REQUESTS = 16;
// A comparison can queue three paths without increasing the 64 KiB limit.
const MAX_PENDING_PATH_BYTES =
  MAX_PENDING_OPEN_REQUESTS * MAX_DESKTOP_PATH_BYTES;

type PendingDesktopRequest = {
  request: DesktopOpenRequest | DesktopComparisonRequest;
  pathBytes: number;
};

const desktopOpenRequest = z.strictObject({
  file: desktopAbsolutePath,
  line: z.int().positive(),
  column: z.int().positive(),
});

export type DesktopOpenRequest = z.infer<typeof desktopOpenRequest>;
export type DesktopOpenTarget =
  | { kind: "location"; location: WorktreeLocation }
  | { kind: "unavailable" | "queue-full" }
  | DesktopComparisonTarget;

const desktopOpenUsage =
  "Usage: grove open [--line <number>] [--column <number>] [--] <file>";

export function parseDesktopCommand(
  argv: readonly string[],
  defaultApp: boolean,
  cwd: string,
) {
  const args = argv.slice(1);
  const appIndex = defaultApp
    ? args.findIndex((argument) => !argument.startsWith("-"))
    : -1;
  const commandIndex = args.findIndex(
    (argument, index) => index > appIndex && !argument.startsWith("-"),
  );
  const command = args[commandIndex];
  if (command !== "open" && command !== "compare") return undefined;
  const commandArgs = args.slice(commandIndex + 1);
  try {
    return command === "open"
      ? { open: parseOpenArguments(commandArgs, cwd) }
      : { compare: parseDesktopComparison(commandArgs, cwd) };
  } catch {
    return {
      usage: command === "open" ? desktopOpenUsage : desktopComparisonUsage,
    };
  }
}

function parseOpenArguments(args: string[], cwd: string) {
  const { positionals, values } = parseArgs({
    args,
    options: { line: { type: "string" }, column: { type: "string" } },
    allowPositionals: true,
  });
  const [file] = positionals;
  if (
    positionals.length !== 1 ||
    !file ||
    !/^\d+$/.test(values.line ?? "1") ||
    !/^\d+$/.test(values.column ?? "1")
  )
    throw Error(desktopOpenUsage);
  const parsed = desktopOpenRequest.safeParse({
    file: absoluteDesktopPath(file, cwd),
    line: Number(values.line ?? "1"),
    column: Number(values.column ?? "1"),
  });
  if (!parsed.success) throw Error(desktopOpenUsage);
  return parsed.data;
}

export async function resolveDesktopOpen(
  request: DesktopOpenRequest,
  sessions: readonly Pick<Session, "id" | "cwd">[],
): Promise<DesktopOpenTarget> {
  const file = resolve(request.file);
  const candidates = sessions.flatMap(({ id, cwd }) => {
    if (!isAbsolute(cwd)) return [];
    const path = relative(cwd, file);
    return path &&
      path !== ".." &&
      !path.startsWith(".." + sep) &&
      !isAbsolute(path)
      ? [{ session: id, path }]
      : [];
  });
  const [location] = candidates;
  if (candidates.length !== 1 || !location) return { kind: "unavailable" };
  try {
    validatePath(location.path);
    if ((await realpath(request.file)) !== file || /\.jfr$/i.test(file))
      return { kind: "unavailable" };
  } catch {
    return { kind: "unavailable" };
  }
  return {
    kind: "location",
    location: { ...location, line: request.line, column: request.column },
  };
}

export class DesktopOpenQueue {
  private readonly requests: PendingDesktopRequest[] = [];
  private pendingPathBytes = 0;
  private overflow = false;

  accept(data: unknown) {
    const request = desktopOpenRequest.safeParse(data);
    return request.success && this.enqueue(request.data);
  }

  acceptComparison(data: unknown) {
    const request = desktopComparisonRequest.safeParse(data);
    return request.success && this.enqueue(request.data);
  }

  private enqueue(request: DesktopOpenRequest | DesktopComparisonRequest) {
    const paths = "paths" in request ? request.paths : [request.file];
    const pathBytes = paths.reduce(
      (total, path) => total + Buffer.byteLength(path),
      0,
    );
    if (
      this.requests.length >= MAX_PENDING_OPEN_REQUESTS ||
      this.pendingPathBytes + pathBytes > MAX_PENDING_PATH_BYTES
    ) {
      this.overflow = true;
    } else {
      this.requests.push({ request, pathBytes });
      this.pendingPathBytes += pathBytes;
    }
    return true;
  }

  discardPending() {
    this.requests.length = 0;
    this.pendingPathBytes = 0;
    this.overflow = false;
  }

  async take(
    sessions: () => readonly Pick<Session, "id" | "cwd">[],
  ): Promise<DesktopOpenTarget | undefined> {
    const pending = this.requests.shift();
    if (pending) {
      const { request, pathBytes } = pending;
      this.pendingPathBytes -= pathBytes;
      return "paths" in request
        ? resolveDesktopComparison(request)
        : resolveDesktopOpen(request, sessions());
    }
    if (!this.overflow) return undefined;
    this.overflow = false;
    return { kind: "queue-full" };
  }
}
