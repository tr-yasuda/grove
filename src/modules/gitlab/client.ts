import { z } from "zod";
import { gitLabOrigin } from "./project.ts";

const reviewTimeoutMs = 25_000;
const maxReviewResponseBytes = 8 * 1024 * 1024;

export type GitLabIssue =
  | "remote"
  | "request"
  | "unavailable"
  | "incomplete"
  | "changed"
  | "size"
  | "archived"
  | "draft-size";

export class GitLabReadError extends Error {
  readonly issue: GitLabIssue;

  constructor(issue: GitLabIssue) {
    super(issue);
    this.issue = issue;
  }
}

export function gitLabReader() {
  let remainingBytes = maxReviewResponseBytes;
  const signal = AbortSignal.timeout(reviewTimeoutMs);
  return async function get<T>(path: string, schema: z.ZodType<T>) {
    const url = new URL(path, gitLabOrigin);
    if (
      url.origin !== gitLabOrigin ||
      (url.pathname !== "/api/graphql" &&
        !url.pathname.startsWith("/api/v4/projects/"))
    )
      throw new GitLabReadError("request");

    try {
      const response = await fetch(url, {
        method: "GET",
        credentials: "omit",
        redirect: "error",
        cache: "no-store",
        headers: { Accept: "application/json" },
        signal,
      });
      if (response.status !== 200 || !response.body) {
        await response.body?.cancel();
        throw new GitLabReadError(
          [401, 403, 404].includes(response.status) ? "unavailable" : "request",
        );
      }

      const chunks: Uint8Array[] = [];
      for await (const chunk of response.body) {
        remainingBytes -= chunk.byteLength;
        if (remainingBytes < 0) throw new GitLabReadError("size");
        chunks.push(chunk);
      }

      let decoded: unknown;
      try {
        const source = new TextDecoder("utf-8", { fatal: true }).decode(
          Buffer.concat(chunks),
        );
        decoded = JSON.parse(source);
      } catch {
        throw new GitLabReadError("incomplete");
      }
      const result = schema.safeParse(decoded);
      if (!result.success) throw new GitLabReadError("incomplete");
      return { data: result.data, headers: response.headers };
    } catch (error) {
      if (error instanceof GitLabReadError) throw error;
      throw new GitLabReadError("request");
    }
  };
}

export type GitLabReader = ReturnType<typeof gitLabReader>;
