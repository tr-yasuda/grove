import { commandResults } from "./commands.ts";
import { expect, it } from "vitest";
import { install, enabled, toggle, registry } from "./installation.ts";
import { manifest, catalog } from "./sdk/manifest.ts";
import example from "./sdk/example.grove.json" with { type: "json" };
it("プロジェクトごとの設定が更新後と切り戻し後にも残る", () => {
  const first = manifest.parse(example);
  const old = toggle({ ...install(first), settings: { root: "変更" } }, "A");
  const updated = install(
    { ...first, version: "2.0.0", permissions: ["changes", "session"] },
    old,
  );
  const [restored] = registry.parse(JSON.parse(JSON.stringify([updated])));
  expect(restored.previous).toEqual(first);
  const rollback = install(first, restored);
  for (const version of [restored, rollback]) {
    expect(enabled(version, "A")).toBe(false);
    expect(enabled(version, "B")).toBe(true);
    expect(version.settings.root).toBe("変更");
  }
});
it("未対応版、重複した操作、権限のないプレビュー、同梱 ID を外部から登録できない", () => {
  for (const patch of [
    { api: 2 },
    { commands: [...example.commands, ...example.commands] },
    { preview: ["md"] },
    { permissions: ["terminal"] },
    { id: "grove.markdown" },
    { settings: [...example.settings, ...example.settings] },
  ]) {
    expect(catalog.safeParse([{ ...example, ...patch }]).success).toBe(false);
  }
  expect(catalog.safeParse([example, example]).success).toBe(false);
});
it("同じパッケージを再度導入しても切り戻し先を保持する", () => {
  const first = manifest.parse(example);
  const second = { ...first, version: "2.0.0" };
  const updated = install(second, install(first));
  expect(install(manifest.parse(second), updated).previous).toEqual(first);
  expect(
    install(
      { ...second, source: "function activate(){return 'fixed'}" },
      updated,
    ).previous,
  ).toEqual(second);
});
it("カタログ内でも個々のパッケージの UTF-8 バイト数を検証する", () => {
  expect(
    catalog.safeParse([{ ...example, description: "あ".repeat(350000) }])
      .success,
  ).toBe(false);
});

it("検索用の拡張名と ID の複製量を抑え、同名のコマンドを区別する", () => {
  const plugin = manifest.parse(example);
  const normal = commandResults(install(plugin), 0);
  expect(normal[0].label).toBe(
    plugin.name + " · " + plugin.commands[0].title + " (" + plugin.id + ")",
  );
  const large = install({
    ...plugin,
    name: "a".repeat(20000),
    id: "a." + "b".repeat(20000),
    commands: Array.from({ length: 1000 }, (_, i) => ({
      id: "cmd" + i,
      title: "実行",
    })),
  });
  const rows = commandResults(large, 1);
  expect(
    JSON.stringify(rows.map(({ id, label }) => ({ id, label }))).length,
  ).toBeLessThan(2 * 1024 * 1024);
  expect(rows[999].command.id).toBe("cmd999");
  expect(rows[999].label).toContain("実行");
  const other = commandResults(
    { ...large, plugin: { ...large.plugin, id: large.plugin.id + "z" } },
    2,
  );
  expect(rows[0].label).not.toEqual(other[0].label);
  expect(rows[0].label).not.toEqual(rows[1].label);
  expect(new Set(rows.map((row) => row.id)).size).toBe(1000);
  expect(rows[0].id).not.toBe(commandResults(large, 2)[0].id);
});
