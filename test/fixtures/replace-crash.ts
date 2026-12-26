import { registerHooks } from "node:module";

const shim = new URL("./replace-crash-io.ts", import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    if (
      specifier === "node:fs/promises" &&
      (context.parentURL?.endsWith("/src/modules/git/files.ts") ||
        context.parentURL?.endsWith(
          "/src/modules/workspace/replacementStaging.ts",
        ))
    )
      return { url: shim, shortCircuit: true };
    return next(specifier, context);
  },
});
const { Service } = await import("../../src/service.ts");
const [database, id] = process.argv.slice(2);
const service = new Service(database, () => {});
try {
  if (process.env.GROVE_REPLACEMENT_FAULT_MODE?.startsWith("restore-")) {
    const status = await service.api.textReplacementStatus(id);
    const restore = status?.files[0]?.restoreKey;
    if (!status || !restore) throw Error("復元するファイルが見つかりません。");
    await service.api.restoreTextReplacement(id, status.key, restore);
  } else {
    const { matches } = await service.api.searchText(id, "以前");
    const { key } = await service.api.previewTextReplacement(id, {
      query: "以前",
      replacement: "以後",
      rows: matches.map(({ path, line, version, identity }) => ({
        path,
        line,
        version,
        identity,
      })),
    });
    await service.api.applyTextReplacement(id, key);
  }
} finally {
  await service.shutdown();
  service.store.db.close();
}
