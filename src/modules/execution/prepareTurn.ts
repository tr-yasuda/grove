// Recheck the pinned checkout after thread setup or job discovery and
// return a final synchronous guard for turn/start or process launch.
export async function prepareTurn(
  expectedTree: string,
  snapshot: () => Promise<string>,
  assertDirectory: () => Promise<void>,
  checkCancelled: () => void,
) {
  checkCancelled();
  assertExpectedTree(await snapshot(), expectedTree);
  await assertDirectory();
  return checkCancelled;
}

export function assertExpectedTree(current: string, expected?: string) {
  if (expected !== undefined && current !== expected)
    throw Error(
      "開始版が変わったため実行しませんでした。作業ツリーを確認してください。",
    );
}
