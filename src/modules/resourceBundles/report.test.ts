import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { gitReadLocalText } from "../git/cli.ts";
import { resourceBundleReport } from "./report.ts";

async function withWorktree(run: (cwd: string) => Promise<void>) {
  const cwd = await mkdtemp(join(tmpdir(), "grove-translation-report-"));
  try {
    await mkdir(join(cwd, "src"));
    await mkdir(join(cwd, "other"));
    await run(cwd);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

it("同じフォルダーの選択ロケールと候補を読み、欠落・空値・対象のみを区別する", async () => {
  await withWorktree(async (cwd) => {
    await writeFile(
      join(cwd, "src/labels_main.properties"),
      "plain=Default\ninherited=Default\nmissing=Default\nempty=Default\n",
    );
    await writeFile(
      join(cwd, "src/labels_main_zh_TW.properties"),
      "plain=Taiwan\nempty=\nextra=locale only\n",
    );
    await writeFile(
      join(cwd, "src/labels_main_zh_Hant.properties"),
      "plain=Hant override\ninherited=Hant\n",
    );
    await writeFile(
      join(cwd, "other/labels_main_zh_Hant_TW.properties"),
      "plain=wrong folder\n",
    );
    const reported = await resourceBundleReport(cwd, {
      path: "src/labels_main_zh_TW.properties",
    });
    expect(reported).toMatchObject({
      root: "labels_main.properties",
      locale: "zh_TW",
    });
    if (!("rows" in reported)) throw Error("比較を取得できませんでした");
    expect(
      Object.fromEntries(
        reported.rows.map((row) => [
          row.key,
          [row.explicit?.value, row.effective?.value, row.effective?.file.path],
        ]),
      ),
    ).toEqual({
      empty: ["", "", "src/labels_main_zh_TW.properties"],
      extra: ["locale only", "locale only", "src/labels_main_zh_TW.properties"],
      inherited: [undefined, "Hant", "src/labels_main_zh_Hant.properties"],
      missing: [undefined, "Default", "src/labels_main.properties"],
      plain: ["Taiwan", "Hant override", "src/labels_main_zh_Hant.properties"],
    });
  });
});

it("Latin-1 と不正な構文とリンクを別々に報告する", async () => {
  await withWorktree(async (cwd) => {
    await writeFile(join(cwd, "src/messages.properties"), "coffee=Coffee\n");
    await writeFile(
      join(cwd, "src/messages_fr.properties"),
      Buffer.from("coffee=café\n", "latin1"),
    );
    expect(
      await resourceBundleReport(cwd, { path: "src/messages.properties" }),
    ).toMatchObject({
      rows: [{ explicit: { value: "café", file: { encoding: "iso-8859-1" } } }],
    });
    await writeFile(
      join(cwd, "src/messages_fr.properties"),
      "# note\ncoffee=\\uXYZZ\n",
    );
    expect(
      await resourceBundleReport(cwd, { path: "src/messages.properties" }),
    ).toMatchObject({
      issue: "invalid",
      path: "src/messages_fr.properties",
      line: 2,
    });
    await rm(join(cwd, "src/messages_fr.properties"));
    await writeFile(join(cwd, "other/outside.properties"), "coffee=outside\n");
    await symlink(
      "../other/outside.properties",
      join(cwd, "src/messages_fr.properties"),
    );
    expect(
      await resourceBundleReport(cwd, { path: "src/messages.properties" }),
    ).toMatchObject({
      issue: "unreadable",
      path: "src/messages_fr.properties",
    });
  });
});

it("レビューは両方の記録済み Git ツリーを使い、訳文が同じまま基準文が変わったキーを示す", async () => {
  await withWorktree(async (cwd) => {
    await gitReadLocalText(cwd, ["init", "-q"]);
    await writeFile(
      join(cwd, "src/messages.properties"),
      "welcome=Before\nnoTranslation=Old\n",
    );
    await writeFile(
      join(cwd, "src/messages_ja.properties"),
      "welcome=こんにちは\n",
    );
    await gitReadLocalText(cwd, ["add", "."]);
    const base = await gitReadLocalText(cwd, ["write-tree"]);
    await writeFile(
      join(cwd, "src/messages.properties"),
      "welcome=After\nnoTranslation=New\n",
    );
    await gitReadLocalText(cwd, ["add", "."]);
    const target = await gitReadLocalText(cwd, ["write-tree"]);
    await writeFile(
      join(cwd, "src/messages_ja.properties"),
      "welcome=outside snapshot\n",
    );
    const reported = await resourceBundleReport(cwd, {
      path: "src/messages.properties",
      review: { base, target },
    });
    expect(reported).toMatchObject({
      rows: [
        {
          key: "noTranslation",
          priorBase: { value: "Old", file: { revision: base } },
          base: { value: "New" },
          translationUnchanged: false,
        },
        {
          key: "welcome",
          priorBase: { value: "Before", file: { revision: base } },
          base: { value: "After" },
          explicit: { value: "こんにちは", file: { revision: target } },
          translationUnchanged: true,
        },
      ],
    });
  });
});

it("8 MiB を超える通常ファイルを読み取り失敗と区別する", async () => {
  await withWorktree(async (cwd) => {
    await writeFile(join(cwd, "src/messages.properties"), "x=Base\n");
    await writeFile(
      join(cwd, "src/messages_fr.properties"),
      Buffer.alloc(8 * 1024 * 1024 + 1, "a"),
    );
    expect(
      await resourceBundleReport(cwd, { path: "src/messages.properties" }),
    ).toMatchObject({
      issue: "limit",
      path: "src/messages_fr.properties",
    });
  });
});

it("フォルダーと基準名が変わってもレビューの改名前側と照合する", async () => {
  await withWorktree(async (cwd) => {
    await gitReadLocalText(cwd, ["init", "-q"]);
    await writeFile(join(cwd, "src/messages.properties"), "welcome=Before\n");
    await writeFile(
      join(cwd, "src/messages_fr.properties"),
      "welcome=Bonjour\n",
    );
    await gitReadLocalText(cwd, ["add", "."]);
    const base = await gitReadLocalText(cwd, ["write-tree"]);
    await rm(join(cwd, "src"), { recursive: true });
    await writeFile(join(cwd, "other/strings.properties"), "welcome=After\n");
    await writeFile(
      join(cwd, "other/strings_fr.properties"),
      "welcome=Bonjour\n",
    );
    await gitReadLocalText(cwd, ["add", "-A"]);
    const target = await gitReadLocalText(cwd, ["write-tree"]);
    expect(
      await resourceBundleReport(cwd, {
        path: "other/strings_fr.properties",
        review: { base, target, oldPath: "src/messages_fr.properties" },
      }),
    ).toMatchObject({
      locale: "fr",
      rows: [
        {
          key: "welcome",
          priorBase: {
            value: "Before",
            file: { path: "src/messages.properties" },
          },
          base: { value: "After" },
          translationUnchanged: true,
        },
      ],
    });
  });
});

it("同じキーを繰り返しても定義件数の上限を超えて結果を返さない", async () => {
  await withWorktree(async (cwd) => {
    await writeFile(join(cwd, "src/messages.properties"), "hello=Hello\n");
    await writeFile(
      join(cwd, "src/messages_fr.properties"),
      "hello=Bonjour\n".repeat(25_000),
    );
    expect(
      await resourceBundleReport(cwd, { path: "src/messages.properties" }),
    ).toMatchObject({
      issue: "limit",
      path: "src/messages_fr.properties",
    });
  });
});

it("改名でロケールが変わったファイルを開いても別のロケールを両版で照合できる", async () => {
  await withWorktree(async (cwd) => {
    await gitReadLocalText(cwd, ["init", "-q"]);
    await writeFile(join(cwd, "messages.properties"), "key=Base before\n");
    await writeFile(join(cwd, "messages_fr.properties"), "key=Bonjour\n");
    await writeFile(join(cwd, "messages_ja.properties"), "key=こんにちは\n");
    await gitReadLocalText(cwd, ["add", "."]);
    const base = await gitReadLocalText(cwd, ["write-tree"]);
    await rm(join(cwd, "messages_fr.properties"));
    await writeFile(join(cwd, "messages_de.properties"), "key=Bonjour\n");
    await writeFile(join(cwd, "messages.properties"), "key=Base after\n");
    await gitReadLocalText(cwd, ["add", "-A"]);
    const target = await gitReadLocalText(cwd, ["write-tree"]);
    expect(
      await resourceBundleReport(cwd, {
        path: "messages_de.properties",
        root: "messages.properties",
        locale: "ja",
        review: { base, target, oldPath: "messages_fr.properties" },
      }),
    ).toMatchObject({
      locales: ["de", "fr", "ja"],
      rows: [
        {
          key: "key",
          priorBase: { value: "Base before" },
          base: { value: "Base after" },
          translationUnchanged: true,
        },
      ],
    });
  });
});

it("再読み込みで消えた選択ロケールをほかの選択肢と取り違えない", async () => {
  await withWorktree(async (cwd) => {
    await writeFile(join(cwd, "src/messages.properties"), "key=Base\n");
    await writeFile(join(cwd, "src/messages_de.properties"), "key=Deutsch\n");
    expect(
      await resourceBundleReport(cwd, {
        path: "src/messages.properties",
        locale: "fr",
      }),
    ).toMatchObject({
      locale: "fr",
      locales: ["de", "fr"],
      localePresent: false,
      rows: [
        {
          effective: {
            value: "Base",
            file: { path: "src/messages.properties" },
          },
        },
      ],
    });
  });
});

it("比較元の通常ファイルが比較先でバンドルのフォルダーになっても読み込める", async () => {
  await withWorktree(async (cwd) => {
    await gitReadLocalText(cwd, ["init", "-q"]);
    await writeFile(join(cwd, "translations"), "Previously a file\n");
    await gitReadLocalText(cwd, ["add", "."]);
    const base = await gitReadLocalText(cwd, ["write-tree"]);
    await rm(join(cwd, "translations"));
    await mkdir(join(cwd, "translations"));
    await writeFile(
      join(cwd, "translations/messages.properties"),
      "key=Base\n",
    );
    await writeFile(
      join(cwd, "translations/messages_fr.properties"),
      "key=Bonjour\n",
    );
    await gitReadLocalText(cwd, ["add", "-A"]);
    const target = await gitReadLocalText(cwd, ["write-tree"]);
    expect(
      await resourceBundleReport(cwd, {
        path: "translations/messages_fr.properties",
        review: { base, target },
      }),
    ).toMatchObject({
      rootPresent: true,
      localePresent: true,
      rows: [
        {
          key: "key",
          explicit: { value: "Bonjour" },
          translationUnchanged: false,
        },
      ],
    });
  });
});

it("改名前がプロパティファイルでなければ旧バンドル名を推測しない", async () => {
  await withWorktree(async (cwd) => {
    await gitReadLocalText(cwd, ["init", "-q"]);
    await writeFile(join(cwd, "messagesXX.txt"), "key=Base\n");
    await writeFile(join(cwd, "mes_ja.properties"), "other=別のバンドル\n");
    await gitReadLocalText(cwd, ["add", "."]);
    const base = await gitReadLocalText(cwd, ["write-tree"]);
    await rm(join(cwd, "messagesXX.txt"));
    await writeFile(join(cwd, "messages.properties"), "key=Base\n");
    await writeFile(join(cwd, "messages_fr.properties"), "key=Bonjour\n");
    await gitReadLocalText(cwd, ["add", "-A"]);
    const target = await gitReadLocalText(cwd, ["write-tree"]);
    expect(
      await resourceBundleReport(cwd, {
        path: "messages.properties",
        review: { base, target, oldPath: "messagesXX.txt" },
      }),
    ).toMatchObject({
      locales: ["fr"],
      rows: [{ key: "key", explicit: { value: "Bonjour" } }],
    });
  });
});
