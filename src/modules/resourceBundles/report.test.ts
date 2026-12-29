import { errorWithMessage } from "../../../test/errorWithMessage.ts";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { gitReadLocalText } from "../git/cli.ts";
import { resourceBundleReport } from "./report.ts";
import * as sources from "./sources.ts";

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

it("対象が別形式か消えたファイルかを区別する", async () => {
  await withWorktree(async (cwd) => {
    await expect(
      resourceBundleReport(cwd, { path: "src/messages.txt" }),
    ).rejects.toThrow(errorWithMessage("対象は .properties です。"));
    await expect(
      resourceBundleReport(cwd, { path: "src/messages.properties" }),
    ).resolves.toEqual({ issue: "changed", path: "src/messages.properties" });
  });
});

it("単独のファイルを基準バンドルとして読み、別の基準や不正なロケールは読み込まない", async () => {
  await withWorktree(async (cwd) => {
    const path = "src/labels.properties";
    await writeFile(join(cwd, path), "key=Text\n");
    await writeFile(join(cwd, "src/labels_invalid!.properties"), "key=Other\n");
    await expect(resourceBundleReport(cwd, { path })).resolves.toMatchObject({
      root: "labels.properties",
      roots: ["labels.properties"],
      rootPresent: true,
      localePresent: false,
      locales: [],
      rows: [{ key: "key", base: { value: "Text" } }],
    });
    await expect(
      resourceBundleReport(cwd, { path, root: "other.properties" }),
    ).resolves.toMatchObject({ issue: "unreadable", path });
    await expect(
      resourceBundleReport(cwd, { path, locale: "Invalid!" }),
    ).resolves.toMatchObject({ issue: "unreadable", path });
  });
});

it("基準ファイルがなくてもロケールを読み、エディターで表示できない定義は区別する", async () => {
  await withWorktree(async (cwd) => {
    const path = "src/messages_fr.properties";
    await writeFile(join(cwd, path), "key=Bonjour\0\n");
    await expect(resourceBundleReport(cwd, { path })).resolves.toMatchObject({
      root: "messages.properties",
      rootPresent: false,
      locale: "fr",
      localePresent: true,
      rows: [
        {
          key: "key",
          explicit: {
            value: "Bonjour\0",
            file: { editorCompatible: false, encoding: "utf-8" },
          },
        },
      ],
    });
  });
});

it("基準ファイルの改名を両版で比較し、原文へのフォールバックが変わった行を改訳対象と区別する", async () => {
  await withWorktree(async (cwd) => {
    await gitReadLocalText(cwd, ["init", "-q"]);
    await writeFile(
      join(cwd, "src/labels.properties"),
      "same=Before\nfallback=Before\ndisappeared=Old\n",
    );
    await writeFile(
      join(cwd, "src/labels_fr.properties"),
      "same=Bonjour\nfallback=Bonjour\n",
    );
    await gitReadLocalText(cwd, ["add", "."]);
    const base = await gitReadLocalText(cwd, ["write-tree"]);
    await rm(join(cwd, "src"), { recursive: true });
    await writeFile(
      join(cwd, "other/messages.properties"),
      "same=After\nfallback=After\nadded=Added\n",
    );
    await writeFile(
      join(cwd, "other/messages_fr.properties"),
      "same=Bonjour\n",
    );
    await gitReadLocalText(cwd, ["add", "-A"]);
    const target = await gitReadLocalText(cwd, ["write-tree"]);
    expect(
      await resourceBundleReport(cwd, {
        path: "other/messages.properties",
        review: { base, target, oldPath: "src/labels.properties" },
      }),
    ).toMatchObject({
      rows: [
        { key: "added", base: { value: "Added" }, translationUnchanged: false },
        {
          key: "disappeared",
          priorBase: { value: "Old" },
          translationUnchanged: false,
        },
        {
          key: "fallback",
          effective: { value: "After" },
          translationUnchanged: false,
        },
        {
          key: "same",
          priorBase: { file: { path: "src/labels.properties" } },
          translationUnchanged: true,
        },
      ],
    });
  });
});

it("レビューの Git ツリーにある大きすぎるファイルとリンクは区別して報告する", async () => {
  await withWorktree(async (cwd) => {
    await gitReadLocalText(cwd, ["init", "-q"]);
    await writeFile(join(cwd, "src/messages.properties"), "key=Base\n");
    await gitReadLocalText(cwd, ["add", "."]);
    const base = await gitReadLocalText(cwd, ["write-tree"]);
    const path = "src/messages_fr.properties";
    await writeFile(join(cwd, path), Buffer.alloc(8 * 1024 * 1024 + 1, "x"));
    await gitReadLocalText(cwd, ["add", "."]);
    const oversized = await gitReadLocalText(cwd, ["write-tree"]);
    const request = {
      path: "src/messages.properties",
      review: { base, target: oversized },
    };
    await expect(resourceBundleReport(cwd, request)).resolves.toMatchObject({
      issue: "limit",
      path,
    });
    await rm(join(cwd, path));
    await symlink("messages.properties", join(cwd, path));
    await gitReadLocalText(cwd, ["add", "."]);
    const linked = await gitReadLocalText(cwd, ["write-tree"]);
    await expect(
      resourceBundleReport(cwd, {
        ...request,
        review: { base, target: linked },
      }),
    ).resolves.toMatchObject({ issue: "unreadable", path });
  });
});

it("改名前の基準候補が複数なら同じロケールを表す基準を使う", async () => {
  await withWorktree(async (cwd) => {
    await gitReadLocalText(cwd, ["init", "-q"]);
    await writeFile(join(cwd, "src/labels.properties"), "key=Previous base\n");
    await writeFile(
      join(cwd, "src/labels_en_.properties"),
      "key=Wrong base for en__posix\n",
    );
    await writeFile(
      join(cwd, "src/labels_en__posix.properties"),
      "key=Translation\n",
    );
    await gitReadLocalText(cwd, ["add", "."]);
    const base = await gitReadLocalText(cwd, ["write-tree"]);
    await writeFile(
      join(cwd, "other/messages.properties"),
      "key=Current base\n",
    );
    await writeFile(
      join(cwd, "other/messages_en__posix.properties"),
      "key=Translation\n",
    );
    await gitReadLocalText(cwd, ["add", "."]);
    const target = await gitReadLocalText(cwd, ["write-tree"]);
    await expect(
      resourceBundleReport(cwd, {
        path: "other/messages_en__posix.properties",
        review: { base, target, oldPath: "src/labels_en__posix.properties" },
      }),
    ).resolves.toMatchObject({
      rows: [
        {
          key: "key",
          priorBase: { value: "Previous base" },
          translationUnchanged: true,
        },
      ],
    });
  });
});

it("基準名だけが変わったロケールファイルは基準ファイルが消えても記録版の訳を照合する", async () => {
  await withWorktree(async (cwd) => {
    await gitReadLocalText(cwd, ["init", "-q"]);
    await writeFile(join(cwd, "src/labels_fr.properties"), "key=Old French\n");
    await gitReadLocalText(cwd, ["add", "."]);
    const base = await gitReadLocalText(cwd, ["write-tree"]);
    await writeFile(
      join(cwd, "other/messages.properties"),
      "key=Current base\n",
    );
    await writeFile(
      join(cwd, "other/messages_fr.properties"),
      "key=Current French\n",
    );
    await gitReadLocalText(cwd, ["add", "."]);
    const target = await gitReadLocalText(cwd, ["write-tree"]);
    await expect(
      resourceBundleReport(cwd, {
        path: "other/messages_fr.properties",
        review: { base, target, oldPath: "src/labels_fr.properties" },
      }),
    ).resolves.toMatchObject({
      rows: [
        {
          key: "key",
          base: { value: "Current base" },
          explicit: { value: "Current French" },
          translationUnchanged: false,
        },
      ],
    });
  });
});

it("改名前の名前を複数に解釈でき、ロケールも違う場合は古い基準文を推測しない", async () => {
  await withWorktree(async (cwd) => {
    await gitReadLocalText(cwd, ["init", "-q"]);
    await writeFile(join(cwd, "src/labels.properties"), "key=Old base\n");
    await writeFile(
      join(cwd, "src/labels_en_.properties"),
      "key=Other old base\n",
    );
    await writeFile(
      join(cwd, "src/labels_en__posix.properties"),
      "key=Translation\n",
    );
    await gitReadLocalText(cwd, ["add", "."]);
    const base = await gitReadLocalText(cwd, ["write-tree"]);
    await writeFile(
      join(cwd, "other/messages.properties"),
      "key=Current base\n",
    );
    await writeFile(
      join(cwd, "other/messages_fr.properties"),
      "key=Translation\n",
    );
    await gitReadLocalText(cwd, ["add", "."]);
    const target = await gitReadLocalText(cwd, ["write-tree"]);
    await expect(
      resourceBundleReport(cwd, {
        path: "other/messages_fr.properties",
        review: { base, target, oldPath: "src/labels_en__posix.properties" },
      }),
    ).resolves.toMatchObject({
      rows: [
        {
          key: "key",
          priorBase: undefined,
          explicit: { value: "Translation" },
          translationUnchanged: false,
        },
      ],
    });
  });
});

it("比較中に選んだロケールが保存し直されたら古い値を返さず再読み込みを促す", async () => {
  await withWorktree(async (cwd) => {
    const path = "src/messages.properties";
    const translated = "src/messages_fr.properties";
    await writeFile(join(cwd, path), "key=Base\n");
    await writeFile(join(cwd, translated), "key=Before\n");
    const openSource = sources.worktreeProperties;
    const interceptVerification = vi
      .spyOn(sources, "worktreeProperties")
      .mockImplementationOnce(async (root, folder) => {
        const source = await openSource(root, folder);
        return {
          ...source,
          async verify(selected) {
            await writeFile(
              join(cwd, translated),
              "key=Saved during comparison\n",
            );
            await source.verify(selected);
          },
        };
      });
    try {
      await expect(resourceBundleReport(cwd, { path })).resolves.toMatchObject({
        issue: "changed",
        path,
        choices: { root: "messages.properties", locale: "fr" },
      });
    } finally {
      interceptVerification.mockRestore();
    }
    await expect(resourceBundleReport(cwd, { path })).resolves.toMatchObject({
      rows: [{ key: "key", explicit: { value: "Saved during comparison" } }],
    });
  });
});

it("Java のバンドル名とキーが分かる場合は基準ファイルを推測せず正確なキーだけを表示する", async () => {
  await withWorktree(async (cwd) => {
    await writeFile(join(cwd, "src/labels.properties"), "title=Other base\n");
    await writeFile(join(cwd, "src/labels_fr.properties"), "title=Unrelated\n");
    await writeFile(
      join(cwd, "src/labels_fr_ja.properties"),
      "title=first\ntitle=\nother=More\n",
    );
    const result = await resourceBundleReport(cwd, {
      path: "src/labels_fr.properties",
      reference: {
        key: "title",
        sourceFile: { path: "Labels.java", version: "" },
      },
    });
    expect(result).toMatchObject({
      roots: ["labels_fr.properties"],
      rootPresent: true,
      localeFile: {
        path: "src/labels_fr_ja.properties",
        editorCompatible: true,
      },
      rows: [
        {
          key: "title",
          base: { value: "Unrelated" },
          explicit: { value: "", definitions: [{ line: 1 }, { line: 2 }] },
          effective: { value: "" },
        },
      ],
    });
  });
});

it("Java のキーがなく、基準やロケールのファイルが欠ける場合は保存先を推測しない", async () => {
  await withWorktree(async (cwd) => {
    const reference = {
      key: "title",
      sourceFile: { path: "Labels.java", version: "" },
    };
    await writeFile(
      join(cwd, "src/labels_fr.properties"),
      "intro=French only\n",
    );
    const expected = {
      rootPresent: false,
      rows: [
        {
          key: "title",
          base: undefined,
          explicit: undefined,
          effective: undefined,
        },
      ],
    };
    expect(
      await resourceBundleReport(cwd, {
        path: "src/labels.properties",
        locale: "fr",
        reference,
      }),
    ).toMatchObject({
      ...expected,
      localePresent: true,
      localeFile: { path: "src/labels_fr.properties", editorCompatible: true },
    });
    const missing = await resourceBundleReport(cwd, {
      path: "other/missing/labels.properties",
      reference,
    });
    expect(missing).toMatchObject({ ...expected, localePresent: false });
    expect(missing).not.toHaveProperty("localeFile");
  });
});

it("JDK が別の候補を先に採用するロケールのファイルには追記を案内しない", async () => {
  await withWorktree(async (cwd) => {
    const reference = {
      key: "title",
      sourceFile: { path: "Labels.java", version: "" },
    };
    await writeFile(join(cwd, "src/labels.properties"), "title=Base\n");
    await writeFile(
      join(cwd, "src/labels_he.properties"),
      "other=Modern Hebrew\n",
    );
    await writeFile(
      join(cwd, "src/labels_iw.properties"),
      "other=Legacy Hebrew\n",
    );
    await writeFile(join(cwd, "src/labels_zh_Hant.properties"), "title=Hant\n");
    await writeFile(join(cwd, "src/labels_zh_TW.properties"), "other=Taiwan\n");
    for (const [locale, preceding, value] of [
      ["iw", "src/labels_he.properties", "Base"],
      ["zh_TW", "src/labels_zh_Hant.properties", "Hant"],
    ]) {
      expect(
        await resourceBundleReport(cwd, {
          path: "src/labels.properties",
          locale,
          reference,
        }),
      ).toMatchObject({
        localeShadowedBy: preceding,
        localeFile: { path: `src/labels_${locale}.properties` },
        rows: [{ explicit: undefined, effective: { value } }],
      });
    }
  });
});
