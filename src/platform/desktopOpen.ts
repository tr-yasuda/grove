import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import type { WorktreeLocation } from "../modules/editor/location.ts";
import { validatePath } from "../modules/git/validation.ts";
import type { Session } from "../modules/sessions/session.ts";

const MAX_OPEN_PATH_BYTES = 4096;
// Keep at most 64 KiB of pathname payload queued while the renderer is unavailable.
const MAX_PENDING_OPEN_REQUESTS = 16;

const desktopOpenRequest = z.strictObject({
  file: z
    .string()
    .refine(
      (file) =>
        isAbsolute(file) &&
        !file.includes("\0") &&
        Buffer.byteLength(file) <= MAX_OPEN_PATH_BYTES,
    ),
  line: z.int().positive(),
  column: z.int().positive(),
});

export type DesktopOpenRequest = z.infer<typeof desktopOpenRequest>;
export type DesktopOpenTarget =
  | { kind: "location"; location: WorktreeLocation }
  | { kind: "unavailable" | "queue-full" };

export const desktopOpenUsage =
  "Usage: grove open [--line <number>] [--column <number>] [--] <file>";

export function parseDesktopOpen(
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
  if (args[commandIndex] !== "open") return undefined;
  const { positionals, values } = parseArgs({
    args: args.slice(commandIndex + 1),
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
    file: isAbsolute(file) ? file : `${cwd}${sep}${file}`,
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
  private readonly requests: DesktopOpenRequest[] = [];
  private overflow = false;

  accept(data: unknown) {
    const request = desktopOpenRequest.safeParse(data);
    if (!request.success) return false;
    if (this.requests.length < MAX_PENDING_OPEN_REQUESTS)
      this.requests.push(request.data);
    else this.overflow = true;
    return true;
  }

  discardPending() {
    this.requests.length = 0;
    this.overflow = false;
  }

  async take(
    sessions: () => readonly Pick<Session, "id" | "cwd">[],
  ): Promise<DesktopOpenTarget | undefined> {
    const request = this.requests.shift();
    if (request) return resolveDesktopOpen(request, sessions());
    if (!this.overflow) return undefined;
    this.overflow = false;
    return { kind: "queue-full" };
  }
}
