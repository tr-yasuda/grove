import { fork } from "node:child_process";
import { extname } from "node:path";
import { fileURLToPath } from "node:url";

export type CommitLaunch = {
  launcher: string;
  args: string[];
  input?: string | Buffer;
  timeout: number;
};

export type CommitGuardianMessage =
  | { kind: "locked" }
  | { kind: "finished"; code: number | null };

export async function runCommitProcess(
  launcher: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  input: string | Buffer | undefined,
  timeout: number,
) {
  const guardianPath = `./commitGuardian${extname(import.meta.filename)}`;
  const guardian = fork(
    fileURLToPath(new URL(guardianPath, import.meta.url)),
    [],
    {
      cwd,
      execArgv: [],
      env: { ...env, ELECTRON_RUN_AS_NODE: "1" },
      detached: true,
      serialization: "advanced",
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    },
  );
  const code = await new Promise<number | null>((resolve, reject) => {
    let commitStatus: number | null = null;
    guardian.on("message", (message: CommitGuardianMessage) => {
      if (message.kind === "locked" && guardian.connected)
        guardian.send("commit", () => {});
      if (message.kind === "finished") commitStatus = message.code;
    });
    guardian.once("error", reject);
    guardian.once("close", () => resolve(commitStatus));
    guardian.send(
      { launcher, args, input, timeout } satisfies CommitLaunch,
      (error) => {
        if (error) reject(error);
      },
    );
  });
  if (code === null)
    throw Error("コミットの Git プロセスの応答が途切れました。");
  if (code !== 0)
    throw Object.assign(Error("Git のコミットに失敗しました。"), { code });
  return Buffer.alloc(0);
}
