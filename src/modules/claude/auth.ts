import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";

const AUTH_TIMEOUT_MS = 15_000;
const AUTH_OVERRIDES = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
];
const subscription = z.object({
  loggedIn: z.literal(true),
  authMethod: z.literal("claude.ai"),
  apiProvider: z.literal("firstParty"),
});
export function hasSubscription(status: unknown) {
  return subscription.safeParse(status).success;
}

export async function checkSubscription(
  cwd: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
) {
  // -p では対話ログイン済みでも環境変数の API キーが優先され得る。
  if (AUTH_OVERRIDES.some((key) => env[key]))
    throw Error(
      "Claude Code の接続先または認証を上書きする環境変数があります。サブスク利用を確認できないため送信しませんでした。",
    );
  let status: unknown;
  try {
    const { stdout } = await promisify(execFile)(
      "claude",
      ["--setting-sources", "user", "auth", "status", "--json"],
      { cwd, env, signal, timeout: AUTH_TIMEOUT_MS, killSignal: "SIGKILL" },
    );
    status = JSON.parse(stdout);
  } catch {
    throw Error(
      "Claude Code の認証を確認できません。CLI のインストールと claude auth login を確認してください。依頼は未送信です。",
    );
  }
  if (!hasSubscription(status))
    throw Error(
      "Claude Code で Claude プランにログインしてください。API 課金を避けるため送信しませんでした。",
    );
}
