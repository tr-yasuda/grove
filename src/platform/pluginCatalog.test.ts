import { errorWithMessage } from "../../test/errorWithMessage.ts";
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
    await expect(pluginCatalog(invalid)).rejects.toThrow(
      errorWithMessage("HTTPS"),
    );
  expect(fetchCatalog).toHaveBeenCalledTimes(1);
});
it("受信した本文が 4 MiB を超える場合は一覧に渡さない", async () => {
  vi.stubGlobal(
    "fetch",
    async () => new Response(new Uint8Array(4 * 1024 * 1024 + 1)),
  );
  await expect(pluginCatalog("https://example.test")).rejects.toThrow(
    errorWithMessage("大きすぎます"),
  );
});

it("配布元が失敗を返したら本文の取り込みを中止して取得失敗を表示する", async () => {
  const cancel = vi.fn<() => void>();
  const stream = new ReadableStream<Uint8Array>({ cancel });
  vi.stubGlobal("fetch", async () => new Response(stream, { status: 503 }));
  await expect(pluginCatalog("https://example.test")).rejects.toThrow(
    errorWithMessage("カタログを取得できません"),
  );
  expect(cancel).toHaveBeenCalledOnce();
});

it("配布元が本文なしの成功を返してもカタログとして取り込まない", async () => {
  vi.stubGlobal("fetch", async () => new Response(null, { status: 204 }));
  await expect(pluginCatalog("https://example.test")).rejects.toThrow(
    errorWithMessage("カタログを取得できません"),
  );
});
