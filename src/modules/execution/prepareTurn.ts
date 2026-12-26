// Recheck the pinned checkout after thread setup or job discovery and
// dispatch synchronously under the same lock as the final snapshot.
export async function prepareTurn(
  expectedTree: string,
  withSnapshot: (use: (tree: string) => Promise<void>) => Promise<void>,
  assertDirectory: () => Promise<void>,
  checkCancelled: () => void,
  dispatch: () => void,
) {
  checkCancelled();
  await withSnapshot(async (tree) => {
    assertExpectedTree(tree, expectedTree);
    await assertDirectory();
    checkCancelled();
    dispatch();
  });
}

export function assertExpectedTree(current: string, expected?: string) {
  if (expected !== undefined && current !== expected)
    throw Error(
      "開始版が変わったため実行しませんでした。作業ツリーを確認してください。",
    );
}
