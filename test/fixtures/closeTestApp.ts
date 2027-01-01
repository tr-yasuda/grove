import { killTestGroup, stopDescendants } from "./testGroups.ts";
import { once } from "node:events";
import type { ElectronApplication } from "playwright";

// Playwright は SIGTERM でも通常の終了を待つ。起動と同じ15秒を超えたら試験失敗として回収する。
const shutdownTimeoutMs = 15_000;

export async function closeTestApp(
  app: Pick<ElectronApplication, "close" | "process">,
) {
  const child = app.process();
  let deadline: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      app.close(),
      new Promise<never>((_, reject) => {
        deadline = setTimeout(
          () => reject(Error("試験用 Electron の終了を確認できません。")),
          shutdownTimeoutMs,
        );
      }),
    ]);
  } catch (error) {
    if (child.exitCode === null && child.signalCode === null && child.pid) {
      const errors = [error];
      try {
        stopDescendants(child.pid);
      } catch (lookupError) {
        errors.push(lookupError);
      }
      try {
        killTestGroup(child.pid);
        await once(child, "exit");
      } catch (stopError) {
        errors.push(stopError);
      }
      if (errors.length > 1)
        throw new AggregateError(
          errors,
          "試験アプリの終了と後処理に失敗しました。",
        );
    }
    throw error;
  } finally {
    clearTimeout(deadline);
  }
}

export async function withTestApp<T>(
  app: Pick<ElectronApplication, "close" | "process">,
  operation: () => Promise<T>,
) {
  let result: T;
  try {
    result = await operation();
  } catch (operationError) {
    try {
      await closeTestApp(app);
    } catch (shutdownError) {
      throw new AggregateError(
        [operationError, shutdownError],
        "Electron の操作と終了が両方失敗しました。",
      );
    }
    throw operationError;
  }
  await closeTestApp(app);
  return result;
}
