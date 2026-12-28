const transportFile = new URL(
  "../../out/modules/vitePreview/transport.js",
  import.meta.url,
);
const targetFile = new URL(
  "../../out/modules/vitePreview/target.js",
  import.meta.url,
);
const { startViteTransport } = (await import(
  transportFile.href
)) as typeof import("../../src/modules/vitePreview/transport.ts");
const { vitePreviewTarget } = (await import(
  targetFile.href
)) as typeof import("../../src/modules/vitePreview/target.ts");
if (!process.send) process.exit(1);
let target: ReturnType<typeof vitePreviewTarget>;
try {
  target = vitePreviewTarget(process.cwd());
} catch {
  process.send("target-rejected", () => process.exit());
  await new Promise(() => undefined);
}
if (!target) process.exit(1);
const preview = startViteTransport(target, () => {});
process.on("message", (message) => {
  if (message === "stop")
    void preview.close().then(() => process.send?.("stopped"));
});
const endpoint = await preview.ready.catch(() => undefined);
if (endpoint) process.send(endpoint);
else {
  await preview.close();
  process.send("startup-failed", () => process.exit());
}
