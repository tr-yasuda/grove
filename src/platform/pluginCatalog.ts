// Bound both stalled requests and decompressed input before it reaches IPC.
const CATALOG_TIMEOUT_MS = 15000;
const CATALOG_BYTES = 4 * 1024 * 1024;
export async function pluginCatalog(location: string) {
  const url = new URL(location);
  if (url.protocol !== "https:" || url.username || url.password)
    throw Error("HTTPS URL が必要です");
  const response = await fetch(url, {
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.timeout(CATALOG_TIMEOUT_MS),
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw Error("カタログを取得できません");
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > CATALOG_BYTES) throw Error("カタログが大きすぎます");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}
