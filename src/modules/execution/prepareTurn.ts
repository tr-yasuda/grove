// Hold the checkout lock from the final snapshot through the synchronous
// spawn, allowing queued saves to proceed while the process runs.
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

export class StartTreeChanged extends Error {
  constructor() {
    super(
      "開始版が変わったため実行しませんでした。作業ツリーを確認してください。",
    );
  }
}

export function assertExpectedTree(current: string, expected?: string) {
  if (expected !== undefined && current !== expected)
    throw new StartTreeChanged();
}
