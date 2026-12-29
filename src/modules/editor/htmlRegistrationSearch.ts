import { once } from "node:events";
import { Worker } from "node:worker_threads";
import { gitReadLocalPreview } from "../git/cli.ts";
import { checked, readCheckedBytes } from "../git/files.ts";
import { pathFields } from "../git/pathFields.ts";
import { text, validatePath } from "../git/validation.ts";
import { editorLines, fileTextVersion } from "./location.ts";
import {
  MAX_HTML_REGISTRATION_MATCHES,
  MAX_HTML_REGISTRATION_SOURCE_BYTES,
  type HtmlRegistrationQuery,
  type CustomElementSearch,
  type AngularJsControllerSearch,
  type HtmlRegistrationKind,
  type HtmlRegistrationSearch,
} from "./htmlRegistrationContract.ts";
import type {
  HtmlRegistrationParserReplies,
  HtmlRegistrationParserRequest,
} from "./htmlRegistrationWorker.ts";

const MAX_SOURCE_FILES = 1024;
const MAX_SOURCE_LIST_BYTES = 1024 * 1024;
const MAX_TOTAL_SOURCE_BYTES = 8 * 1024 * 1024;
const parserEntry = new URL(
  import.meta.url.endsWith(".ts")
    ? "./htmlRegistrationWorker.ts"
    : "./htmlRegistrationWorker.js",
  import.meta.url,
);

export async function findCustomElementRegistrations(
  cwd: string,
  session: string,
  query: HtmlRegistrationQuery,
  signal: AbortSignal,
): Promise<CustomElementSearch> {
  const result = await findHtmlRegistrations(
    cwd,
    session,
    query,
    "customElement",
    signal,
  );
  if (result.kind !== "matches")
    return { kind: result.kind === "missing" ? "noTag" : result.kind };
  const { name, ...matches } = result;
  return { ...matches, tag: name };
}

export async function findAngularJsControllers(
  cwd: string,
  session: string,
  query: HtmlRegistrationQuery,
  signal: AbortSignal,
): Promise<AngularJsControllerSearch> {
  const result = await findHtmlRegistrations(
    cwd,
    session,
    query,
    "angularJsController",
    signal,
  );
  if (result.kind !== "matches") return result;
  const { name, ...matches } = result;
  return { ...matches, controller: name };
}

async function findHtmlRegistrations(
  cwd: string,
  session: string,
  query: HtmlRegistrationQuery,
  registration: HtmlRegistrationKind,
  signal: AbortSignal,
): Promise<HtmlRegistrationSearch<"name">> {
  if (Buffer.byteLength(query.source) > MAX_HTML_REGISTRATION_SOURCE_BYTES)
    return { kind: "sourceTooLarge" };
  if (query.cursor > query.source.length) return { kind: "missing" };
  validatePath(query.path);
  signal.throwIfAborted();
  const worker = new Worker(parserEntry);
  const stopped = new AbortController();
  worker.on("error", (error) => stopped.abort(error));
  worker.once("exit", () =>
    stopped.abort(Error("HTML の登録先の解析が終了しました。")),
  );
  const parserSignal = AbortSignal.any([signal, stopped.signal]);

  async function parse<Request extends HtmlRegistrationParserRequest>(
    request: Request,
  ) {
    parserSignal.throwIfAborted();
    const reply = once(worker, "message", { signal: parserSignal });
    worker.postMessage(request);
    const [response] = (await reply) as [
      HtmlRegistrationParserReplies[Request["kind"]],
    ];
    return response;
  }

  try {
    const name = await parse({
      kind: "reference",
      registration,
      source: query.source,
      cursor: query.cursor,
    });
    if (!name) return { kind: "missing" };
    const listing = await gitReadLocalPreview(
      cwd,
      [
        "--no-literal-pathspecs",
        "ls-files",
        "--cached",
        "--others",
        "--exclude-standard",
        "--deduplicate",
        "-z",
        "--",
        ...["js", "jsx", "cjs", "mjs", "ts", "tsx", "cts", "mts"].map(
          (extension) => `:(icase)*.${extension}`,
        ),
        ":(exclude,glob)**/node_modules/**",
        ":(exclude,icase)*.d.ts",
        ":(exclude,icase)*.d.cts",
        ":(exclude,icase)*.d.mts",
      ],
      MAX_SOURCE_LIST_BYTES,
      signal,
    );
    const finalSeparator = listing.stdout.lastIndexOf(0);
    const paths = pathFields(listing.stdout.subarray(0, finalSeparator + 1));
    const result: Extract<
      HtmlRegistrationSearch<"name">,
      { kind: "matches" }
    > = {
      kind: "matches",
      name,
      locations: [],
      incomplete: listing.truncated || paths.length > MAX_SOURCE_FILES,
    };
    let totalBytes = 0;
    for (const path of paths.slice(0, MAX_SOURCE_FILES)) {
      signal.throwIfAborted();
      if (typeof path !== "string") {
        result.incomplete = true;
        continue;
      }
      let source: string;
      try {
        const file = await checked(cwd, path);
        if (file.stat.size > MAX_HTML_REGISTRATION_SOURCE_BYTES) {
          result.incomplete = true;
          continue;
        }
        totalBytes += file.stat.size;
        if (totalBytes > MAX_TOTAL_SOURCE_BYTES)
          return { ...result, incomplete: true };
        source = text(await readCheckedBytes(file));
      } catch {
        result.incomplete = true;
        continue;
      }
      const offsets = await parse({
        kind: "script",
        registration,
        path,
        source,
        name,
      });
      if (!offsets) {
        result.incomplete = true;
        continue;
      }
      if (offsets.length === 0) continue;
      const version = fileTextVersion(source);
      let match = 0;
      for await (const row of editorLines(source, 1, undefined, signal)) {
        while (match < offsets.length && offsets[match] <= row.end) {
          if (result.locations.length === MAX_HTML_REGISTRATION_MATCHES)
            return { ...result, incomplete: true };
          result.locations.push({
            session,
            path,
            version,
            line: row.line,
            column: offsets[match] - row.start + 1,
            sourceFile: { path: query.path, version: query.version },
          });
          match++;
        }
        if (match === offsets.length) break;
      }
    }
    return result;
  } finally {
    await worker.terminate();
  }
}
