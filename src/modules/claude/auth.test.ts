import { errorWithMessage } from "../../../test/errorWithMessage.ts";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, type TestContext } from "vitest";
import { checkSubscription } from "./auth.ts";

const subscription = {
  loggedIn: true,
  authMethod: "claude.ai",
  apiProvider: "firstParty",
};
const cliUnavailable = /CLI のインストールと claude auth login.*依頼は未送信/;
const opts = { skip: process.platform === "win32" };

function authFixture({ onTestFinished }: TestContext, status?: string) {
  const directory = mkdtempSync(join(tmpdir(), "grove-claude-auth-"));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  if (status !== undefined) {
    writeFileSync(
      join(directory, "claude"),
      `#!/bin/sh
printf '%s\\n' "$@" > invocation.txt
[ "$#" -eq 5 ] &&
  [ "$1" = "--setting-sources" ] &&
  [ "$2" = "user" ] &&
  [ "$3" = "auth" ] &&
  [ "$4" = "status" ] &&
  [ "$5" = "--json" ] || exit 2
printf '%s\\n' "$GROVE_TEST_AUTH_STATUS"
`,
      { mode: 0o700 },
    );
  }
  const invocation = join(directory, "invocation.txt");
  const env = { PATH: directory, GROVE_TEST_AUTH_STATUS: status };
  return {
    invocation,
    check: (overrides?: NodeJS.ProcessEnv) =>
      checkSubscription(
        directory,
        { ...env, ...overrides },
        new AbortController().signal,
      ),
  };
}

it(
  "ユーザー設定で Claude プランを確認できた場合に送信を受け付ける",
  opts,
  async (context) => {
    const { check, invocation } = authFixture(
      context,
      JSON.stringify(subscription),
    );
    await expect(check()).resolves.toBeUndefined();
    expect(readFileSync(invocation, "utf8")).toBe(
      "--setting-sources\nuser\nauth\nstatus\n--json\n",
    );
  },
);

for (const variable of [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
]) {
  it(
    `認証の上書きが有効なら認証コマンドを起動せず送信を止める ${variable}`,
    opts,
    async (context) => {
      const { check, invocation } = authFixture(
        context,
        JSON.stringify(subscription),
      );
      await expect(check({ [variable]: "test-override" })).rejects.toThrow(
        errorWithMessage(/上書きする環境変数/),
      );
      expect(existsSync(invocation)).toBe(false);
    },
  );
}

it(
  "CLI を起動できないときは依頼を送信していないと伝える",
  opts,
  async (context) => {
    const { check } = authFixture(context);
    await expect(check()).rejects.toThrow(errorWithMessage(cliUnavailable));
  },
);

it(
  "CLI が認証情報を読み取れない形式で返したときは再ログインを案内する",
  opts,
  async (context) => {
    const { check } = authFixture(context, "not JSON");
    await expect(check()).rejects.toThrow(errorWithMessage(cliUnavailable));
  },
);

for (const [condition, status] of [
  ["未ログイン", { ...subscription, loggedIn: false }],
  ["API キー", { ...subscription, authMethod: "apiKey" }],
  ["外部クラウド", { ...subscription, apiProvider: "bedrock" }],
  ["認証方式不明", { loggedIn: true }],
] as const) {
  it(
    `${condition}の場合は API 課金を避けるため送信を止める`,
    opts,
    async (context) => {
      const { check } = authFixture(context, JSON.stringify(status));
      await expect(check()).rejects.toThrow(
        errorWithMessage(
          /Claude プランにログイン.*API 課金を避けるため送信しませんでした/,
        ),
      );
    },
  );
}
