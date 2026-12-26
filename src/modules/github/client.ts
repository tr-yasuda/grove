import { execFile, type ExecFileException } from "node:child_process";
import { repository } from "./links.ts";

const requestTimeoutMs = 30_000;
const maxResponseBytes = 4 * 1024 * 1024;
const authEnvironment = [
  "PATH",
  "HOME",
  "USERPROFILE",
  "SystemRoot",
  "XDG_CONFIG_HOME",
  "XDG_RUNTIME_DIR",
  "DBUS_SESSION_BUS_ADDRESS",
  "GH_CONFIG_DIR",
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "NO_PROXY",
  "https_proxy",
  "http_proxy",
  "no_proxy",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
] as const;

export class GitHubRequestError extends Error {
  readonly kind: "process" | "timeout" | "size" | "http";
  readonly status: number | null;

  constructor(
    kind: GitHubRequestError["kind"],
    status: number | null,
    message: string,
  ) {
    super(message);
    this.kind = kind;
    this.status = status;
  }
}

export function repositoryPath(repo: string): string {
  const parsed = repository.safeParse(repo);
  if (!parsed.success)
    throw new Error("GitHub リポジトリを owner/repo で指定してください");
  return `repos/${parsed.data}`;
}

function executeGh(
  args: string[],
  input: string | undefined,
  env: NodeJS.ProcessEnv,
) {
  return new Promise<{
    error: ExecFileException | null;
    stdout: string;
    stderr: string;
  }>((resolve) => {
    const child = execFile(
      "gh",
      args,
      {
        env,
        timeout: requestTimeoutMs,
        maxBuffer: maxResponseBytes,
        killSignal: "SIGKILL",
      },
      (error, stdout, stderr) => resolve({ error, stdout, stderr }),
    );
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}

export async function gh(
  endpoint: string,
  method: "GET" | "POST" | "PUT",
  body?: unknown,
  accept = "application/vnd.github+json",
  rawText = false,
): Promise<string> {
  if (
    !/^(?:graphql|user|repos\/[a-z\d_./-]+)(?:\?[a-z\d&=+%._,~:-]+)?$/i.test(
      endpoint,
    ) ||
    /(?:^|\/)\.{1,2}(?:\/|\?|$)/.test(endpoint)
  ) {
    throw new Error("無効な GitHub API エンドポイントです");
  }

  const environment: NodeJS.ProcessEnv = {
    GH_PROMPT_DISABLED: "1",
    GH_TELEMETRY: "0",
    GH_NO_UPDATE_NOTIFIER: "1",
    GH_NO_EXTENSION_UPDATE_NOTIFIER: "1",
    NO_COLOR: "1",
  };
  for (const name of authEnvironment) {
    if (process.env[name] !== undefined) environment[name] = process.env[name];
  }

  const input = body === undefined ? undefined : JSON.stringify(body);
  const args = [
    "api",
    "--hostname",
    "github.com",
    "--method",
    method,
    "--include",
    "--header",
    `Accept: ${accept}`,
  ];
  if (endpoint !== "graphql") {
    args.push("--header", "X-GitHub-Api-Version: 2022-11-28");
  }
  if (input !== undefined) {
    args.push("--input", "-", "--header", "Content-Type: application/json");
  }
  // gh's per-host api_host setting can override --hostname for relative API paths.
  const target = ["--", `https://api.github.com/${endpoint}`];
  const rawOutput = rawText && method === "GET";
  let result = await executeGh(
    rawOutput
      ? [...args, "--allow-escape-sequences", ...target]
      : [...args, ...target],
    input,
    environment,
  );
  if (
    rawOutput &&
    result.error &&
    /^(?:gh: )?unknown flag: --allow-escape-sequences$/m.test(result.stderr)
  ) {
    result = await executeGh([...args, ...target], input, environment);
  }
  const { error, stdout, stderr } = result;
  const separator = /\r?\n\r?\n/.exec(stdout);
  const statusHeader = /^HTTP\/\S+ (\d{3})\b/.exec(stdout);
  const status = statusHeader ? Number(statusHeader[1]) : null;
  if (error?.code === "ENOENT") {
    throw new GitHubRequestError(
      "process",
      null,
      "GitHub CLI (gh) を起動できません。Grove の PATH を確認してください",
    );
  }
  if (error?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
    throw new GitHubRequestError(
      "size",
      status,
      "GitHub の応答が取得上限を超えました。ブラウザーで確認してください",
    );
  }
  if (error?.killed) {
    throw new GitHubRequestError(
      "timeout",
      status,
      "GitHub の応答を待つ時間を超えました",
    );
  }
  if (status === 401 || (status === null && stderr.includes("gh auth login"))) {
    throw new GitHubRequestError(
      "http",
      status,
      "GitHub CLI の認証を確認してください",
    );
  }
  if (error || status === null || !separator || status < 200 || status >= 300) {
    throw new GitHubRequestError(
      status === null ? "process" : "http",
      status,
      status === null
        ? "GitHub に接続できませんでした"
        : `GitHub が要求を完了できませんでした (HTTP ${status})`,
    );
  }
  const response = stdout.slice(separator.index + separator[0].length);
  // The absolute GraphQL URL bypasses gh's special handling of errors with HTTP 200.
  if (endpoint === "graphql") {
    let envelope: unknown;
    try {
      envelope = JSON.parse(response);
    } catch {
      throw new GitHubRequestError(
        "http",
        status,
        "GitHub GraphQL の応答を読み取れませんでした",
      );
    }
    if (
      typeof envelope !== "object" ||
      envelope === null ||
      ("errors" in envelope &&
        (!Array.isArray(envelope.errors) || envelope.errors.length > 0))
    ) {
      throw new GitHubRequestError(
        "http",
        status,
        "GitHub GraphQL が要求を完了できませんでした",
      );
    }
  }
  return response;
}
