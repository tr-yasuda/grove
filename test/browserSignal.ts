import { deferred } from "./deferred.ts";

export async function waitForStep<T>(
  pending: Promise<T>,
  operation: string,
  timeoutMs: number,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          Error(`${operation}を ${timeoutMs} ms 以内に確認できませんでした。`),
        ),
      timeoutMs,
    );
  });
  try {
    return await Promise.race([pending, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

export function browserSignal(operation: string, timeoutMs: number) {
  // IPC がクリックの完了より先に失敗しても、待ち手が付くまでは拒否を発生させない。
  const outcome = deferred<Error | undefined>();
  return {
    resolve: () => outcome.resolve(undefined),
    fail(cause: unknown): never {
      outcome.resolve(
        Error(`${operation}の前に処理が失敗しました。`, { cause }),
      );
      throw cause;
    },
    async wait() {
      const error = await waitForStep(outcome.promise, operation, timeoutMs);
      if (error) throw error;
    },
  };
}
