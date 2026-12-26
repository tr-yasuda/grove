import { it, expect, vi, afterEach } from "vitest";
import { pluginCatalog } from "./pluginCatalog.ts";
afterEach(() => vi.unstubAllGlobals());
it("配布元には認証を付けず、転送先を自動ではたどらない", async () => {
  const fetchCatalog = vi.fn(async () => new Response("[]"));
  vi.stubGlobal("fetch", fetchCatalog);
  await expect(
    pluginCatalog("https://example.test/catalog.json"),
  ).resolves.toBe("[]");
  expect(fetchCatalog).toHaveBeenCalledWith(
    new URL("https://example.test/catalog.json"),
    expect.objectContaining({ credentials: "omit", redirect: "error" }),
  );
  for (const invalid of [
    "file:///catalog",
    "http://example.test",
    "https://user@example.test",
  ])
    await expect(pluginCatalog(invalid)).rejects.toThrow("HTTPS");
  expect(fetchCatalog).toHaveBeenCalledTimes(1);
});
it("受信した本文が 4 MiB を超える場合は一覧に渡さない", async () => {
  vi.stubGlobal(
    "fetch",
    async () => new Response(new Uint8Array(4 * 1024 * 1024 + 1)),
  );
  await expect(pluginCatalog("https://example.test")).rejects.toThrow(
    "大きすぎます",
  );
});
