// Keep each operation's execution slot until every subprocess has exited,
// including siblings of the first failing command. Preserve tuple inference.
export async function settleTogether<
  const T extends readonly Promise<unknown>[],
>(tasks: T) {
  try {
    return await Promise.all(tasks);
  } catch (error) {
    await Promise.allSettled(tasks);
    throw error;
  }
}
