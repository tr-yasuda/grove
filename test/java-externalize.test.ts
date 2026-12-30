import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { fileTextVersion } from "../src/modules/editor/location.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";
import { replacementSession } from "./fixtures/replacement.ts";

const compilerAvailable = jdkCompilerAvailable();

const java = "demo/src/main/java/Example.java";
const bundle = "demo/src/main/resources/labels.properties";
const literal = String.raw`" 日本語🙂\n引用\"末尾\\"`;
const source = `import java.util.ResourceBundle;
import java.lang.System;
class Example {
  private static final ResourceBundle LABELS = ResourceBundle.getBundle("labels");
  public static void main(String[] args) {
    System.out.println(${literal});
  }
}
`;
const properties = "# コメント\r\nold=before\\";
const request = {
  path: java,
  version: fileTextVersion(source),
  start: source.indexOf(literal),
  end: source.indexOf(literal) + literal.length,
  key: "screen.title",
};

function write(cwd: string, path: string, text: string) {
  mkdirSync(dirname(join(cwd, path)), { recursive: true });
  writeFileSync(join(cwd, path), text);
}

it.skipIf(!compilerAvailable)(
  "Java と翻訳の差分を確認して適用し、JDK で元の表示を再現できる",
  async (context) => {
    const { service, session, root } = await replacementSession(context);
    const { api } = service;
    const { id, cwd } = session;
    const probeSource = source.replace(
      "    System.out.println",
      `    var console = System.out;
    System.setOut(new java.io.PrintStream(console) {
      @Override public void println(String text) {
        if (text != ${literal}) throw new AssertionError("literal identity");
        super.println(text);
      }
    });
    System.out.println`,
    );
    const start = probeSource.lastIndexOf(literal);
    const original = {
      ...request,
      version: fileTextVersion(probeSource),
      start,
      end: start + literal.length,
    };
    write(cwd, java, probeSource);
    write(cwd, bundle, properties);
    const preview = await api.previewJavaExternalization(id, original);
    expect(preview.status).toBe("ready");
    if (preview.status !== "ready") throw Error("差分がありません");
    expect(preview.files.map(({ path }) => path)).toEqual([bundle, java]);
    expect(preview.files[1].changes[0]).toMatchObject({
      before: `    System.out.println(${literal});`,
      after:
        '    System.out.println(LABELS.getString("screen.title").intern());',
    });
    expect(readFileSync(join(cwd, java), "utf8")).toBe(probeSource);
    expect(readFileSync(join(cwd, bundle), "utf8")).toBe(properties);

    const receipt = await api.applyJavaExternalization(id, preview.key);
    expect(receipt.status).toBe("recorded");
    if (receipt.status !== "recorded") throw Error("復元記録がありません");
    expect(receipt.result.files.map(({ state }) => state)).toEqual([
      "applied",
      "applied",
    ]);
    execFileSync("javac", ["-d", root, join(cwd, java)]);
    expect(
      execFileSync(
        "java",
        ["-cp", `${root}:${join(cwd, dirname(bundle))}`, "Example"],
        { encoding: "utf8" },
      ),
    ).toBe(' 日本語🙂\n引用"末尾\\\n');
  },
);

it.skipIf(!compilerAvailable)(
  "再起動後も Java の参照を戻すまでキーを復元できず、両ファイルを変更前に戻せる",
  async (context) => {
    const { service, session, restart } = await replacementSession(context);
    const { id, cwd } = session;
    write(cwd, java, source);
    write(cwd, bundle, properties);
    const preview = await service.api.previewJavaExternalization(id, request);
    if (preview.status !== "ready") throw Error("差分がありません");
    const receipt = await service.api.applyJavaExternalization(id, preview.key);
    if (receipt.status !== "recorded") throw Error("復元記録がありません");
    const api = await restart();
    const journal = await api.textReplacementStatus(id);
    expect(journal?.files[0]).toMatchObject({
      path: bundle,
      state: "applied",
      restoreAfter: java,
    });
    const backupKey = journal?.files[0].backupKey;
    const javaRestore = journal?.files[1].restoreKey;
    if (!backupKey || !javaRestore) throw Error("復元できません");
    await expect(
      api.restoreTextReplacement(id, preview.key, backupKey),
    ).rejects.toThrow("検索し直してください");
    expect(readFileSync(join(cwd, bundle), "utf8")).toContain("screen.title=");
    const restored = await api.restoreTextReplacement(
      id,
      preview.key,
      javaRestore,
    );
    const bundleRestore = restored.files[0].restoreKey;
    if (!bundleRestore) throw Error("翻訳を復元できません");
    await api.restoreTextReplacement(id, preview.key, bundleRestore);
    expect(readFileSync(join(cwd, java), "utf8")).toBe(source);
    expect(readFileSync(join(cwd, bundle), "utf8")).toBe(properties);
  },
);

it.skipIf(!compilerAvailable)(
  "ロケールの追加をプレビュー後に検出して両ファイルへの反映を拒否する",
  async (context) => {
    const {
      service: { api },
      session: { id, cwd },
    } = await replacementSession(context);
    write(cwd, java, source);
    write(cwd, bundle, properties);
    const preview = await api.previewJavaExternalization(id, request);
    if (preview.status !== "ready") throw Error("差分がありません");
    write(
      cwd,
      bundle.replace(".properties", "_ja.properties"),
      "screen.title=翻訳",
    );
    expect(await api.applyJavaExternalization(id, preview.key)).toEqual({
      status: "stale",
    });
    expect(await api.textReplacementStatus(id)).toBeUndefined();
    expect(readFileSync(join(cwd, java), "utf8")).toBe(source);
    expect(readFileSync(join(cwd, bundle), "utf8")).toBe(properties);
  },
);

it.skipIf(!compilerAvailable)(
  "Swing のボタンに渡した表示文字列の Java とキーを確認できる",
  async (context) => {
    const {
      service: { api },
      session: { id, cwd },
    } = await replacementSession(context);
    const swing =
      "import javax.swing.JButton;\n" +
      source.replace(
        `System.out.println(${literal})`,
        `new JButton(${literal}).setText("他の文字")`,
      );
    write(cwd, java, swing);
    write(cwd, bundle, properties);
    const start = swing.indexOf(literal);
    const preview = await api.previewJavaExternalization(id, {
      ...request,
      version: fileTextVersion(swing),
      start,
      end: start + literal.length,
    });
    expect(preview).toMatchObject({
      status: "ready",
      files: [
        { path: bundle },
        {
          path: java,
          changes: [
            {
              after:
                '    new JButton(LABELS.getString("screen.title").intern()).setText("他の文字");',
            },
          ],
        },
      ],
    });
  },
);

it.skipIf(!compilerAvailable)(
  "翻訳保存後に Java が外部変更されたら、保存本文を元に戻した後だけ翻訳を復元できる",
  async (context) => {
    const {
      service,
      session: { id, cwd },
    } = await replacementSession(context);
    const { api, store } = service;
    write(cwd, java, source);
    write(cwd, bundle, properties);
    const preview = await api.previewJavaExternalization(id, request);
    if (preview.status !== "ready") throw Error("差分がありません");
    const changedJava = source.replace(
      literal,
      'LABELS.getString("screen.title")',
    );
    store.db.function("external_edit", () => {
      write(cwd, java, changedJava);
      return 0;
    });
    store.db
      .exec(`CREATE TRIGGER external_edit AFTER UPDATE OF applied_version ON replacement_files
      WHEN NEW.path='${bundle}' AND NEW.applied_version IS NOT NULL
      BEGIN SELECT external_edit(); END;`);
    const receipt = await api.applyJavaExternalization(id, preview.key);
    if (receipt.status !== "recorded") throw Error("復元記録がありません");
    expect(receipt.result.stopped).toBe(java);
    const [bundleResult, javaResult] = receipt.result.files;
    expect(bundleResult.state).toBe("applied");
    expect(javaResult.state).toBe("changed");
    expect(javaResult.restoreKey).toBeUndefined();
    if (!bundleResult.backupKey || !javaResult.backupKey)
      throw Error("退避内容がありません");
    await expect(
      api.restoreTextReplacement(id, preview.key, bundleResult.backupKey),
    ).rejects.toThrow("検索し直してください");
    expect(
      await api.readTextReplacementBackup(
        id,
        preview.key,
        javaResult.backupKey,
      ),
    ).toEqual({
      path: java,
      before: source,
      current: changedJava,
    });
    expect(readFileSync(join(cwd, java), "utf8")).toBe(changedJava);

    write(cwd, java, source);
    const status = await api.textReplacementStatus(id);
    expect(status?.files[0].restoreKey).toBe(bundleResult.backupKey);
    await api.restoreTextReplacement(id, preview.key, bundleResult.backupKey);
    expect(readFileSync(join(cwd, bundle), "utf8")).toBe(properties);
    expect(readFileSync(join(cwd, java), "utf8")).toBe(source);
  },
);

it("逆順の復元を導入する前に作った置換記録から先頭のファイルを復元できる", async (context) => {
  const {
    service,
    session: { id, cwd },
    restart,
  } = await replacementSession(context);
  const file = "a.txt";
  const other = "b.txt";
  write(cwd, file, "old\n");
  write(cwd, other, "old\n");
  const { matches } = await service.api.searchText(id, "old");
  const { key } = await service.api.previewTextReplacement(id, {
    query: "old",
    replacement: "new",
    rows: matches.map(({ path, line, version, identity }) => ({
      path,
      line,
      version,
      identity,
    })),
  });
  await service.api.applyTextReplacement(id, key);
  service.store.db.exec(
    "ALTER TABLE replacement_batches DROP COLUMN reverse_restore",
  );
  const api = await restart();
  const record = await api.textReplacementStatus(id);
  const restore = record?.files.find(({ path }) => path === file)?.restoreKey;
  if (!restore) throw Error("旧形式の復元記録がありません");
  await api.restoreTextReplacement(id, key, restore);
  expect(readFileSync(join(cwd, file), "utf8")).toBe("old\n");
  expect(readFileSync(join(cwd, other), "utf8")).toBe("new\n");
});

function writeLabelsBundles(cwd: string) {
  write(cwd, bundle, properties);
  write(
    cwd,
    "demo/src/main/java/labels.java",
    `public class labels extends java.util.ListResourceBundle {
      protected Object[][] getContents() { return new Object[][] {{"old", "class"}}; }
    }`,
  );
}

it.skipIf(!compilerAvailable)(
  "既定名のクラス形式バンドルが翻訳ファイルを隠すときは差分を作らない",
  async (context) => {
    const {
      service: { api },
      session: { id, cwd },
    } = await replacementSession(context);
    write(cwd, java, source);
    writeLabelsBundles(cwd);
    expect(await api.previewJavaExternalization(id, request)).toEqual({
      status: "bundleClass",
    });
  },
);

it.skipIf(!compilerAvailable)(
  "差分作成後にロケール名のクラス形式バンドルを追加すると両ファイルへの適用を拒否する",
  async (context) => {
    const {
      service: { api },
      session: { id, cwd },
    } = await replacementSession(context);
    writeLabelsBundles(cwd);
    const withoutClass = "screen.properties";
    write(cwd, bundle.replace("labels.properties", withoutClass), properties);
    const differentSource = source.replace(
      'getBundle("labels")',
      'getBundle("screen")',
    );
    write(cwd, java, differentSource);
    const start = differentSource.indexOf(literal);
    const preview = await api.previewJavaExternalization(id, {
      ...request,
      version: fileTextVersion(differentSource),
      start,
      end: start + literal.length,
    });
    if (preview.status !== "ready") throw Error("差分がありません");
    write(
      cwd,
      "demo/src/main/java/screen_fr.java",
      `public class screen_fr extends java.util.ListResourceBundle {
      protected Object[][] getContents() { return new Object[][] {{"old", "class"}}; }
    }`,
    );
    expect(await api.applyJavaExternalization(id, preview.key)).toEqual({
      status: "stale",
    });
    expect(readFileSync(join(cwd, java), "utf8")).toBe(differentSource);
    expect(
      readFileSync(
        join(cwd, bundle.replace("labels.properties", withoutClass)),
        "utf8",
      ),
    ).toBe(properties);
  },
);

for (const [name, statement] of [
  ["定数", `final String caption = ${literal};`],
  ["注釈", `@SuppressWarnings(${literal}) String caption = "";`],
  ["比較", `System.out.println("other" == ${literal});`],
  ["連結", `System.out.println("prefix" + ${literal});`],
  ["case", `switch ("other") { case ${literal}: break; }`],
  ["任意のメソッド", `java.util.Objects.requireNonNull(${literal});`],
  ["フィールドの隠蔽", `String LABELS = ""; System.out.println(${literal});`],
])
  it.skipIf(!compilerAvailable)(
    `選んだ文字列が ${name} の文脈にあるときは外部化しない`,
    async (context) => {
      const {
        service: { api },
        session: { id, cwd },
      } = await replacementSession(context);
      const unsupported = source.replace(
        `System.out.println(${literal});`,
        statement,
      );
      const start = unsupported.indexOf(literal);
      write(cwd, java, unsupported);
      write(cwd, bundle, properties);
      expect(
        await api.previewJavaExternalization(id, {
          ...request,
          version: fileTextVersion(unsupported),
          start,
          end: start + literal.length,
        }),
      ).toEqual({ status: "none" });
      expect(readFileSync(join(cwd, java), "utf8")).toBe(unsupported);
      expect(readFileSync(join(cwd, bundle), "utf8")).toBe(properties);
    },
  );

it.skipIf(!compilerAvailable)(
  "ロケールのエスケープされたキーも重複として検出する",
  async (context) => {
    const {
      service: { api },
      session: { id, cwd },
    } = await replacementSession(context);
    write(cwd, java, source);
    write(cwd, bundle, properties);
    const otherLocale = bundle.replace(".properties", "_fr.properties");
    const translations = String.raw`screen\u002etitle=Déjà
screen.title=Bonjour`;
    writeFileSync(join(cwd, otherLocale), Buffer.from(translations, "latin1"));
    expect(await api.previewJavaExternalization(id, request)).toEqual({
      status: "duplicateKey",
    });
    expect(readFileSync(join(cwd, otherLocale), "latin1")).toBe(translations);
    expect(readFileSync(join(cwd, bundle), "utf8")).toBe(properties);
  },
);

it.skipIf(!compilerAvailable)(
  "既定ロケールのファイルがなければ新しいファイルを作らない",
  async (context) => {
    const {
      service: { api },
      session: { id, cwd },
    } = await replacementSession(context);
    write(cwd, java, source);
    write(cwd, bundle.replace(".properties", "_ja.properties"), "old=昔");
    expect(await api.previewJavaExternalization(id, request)).toEqual({
      status: "missingBundle",
    });
    expect(() => readFileSync(join(cwd, bundle))).toThrow("ENOENT");
  },
);

it.skipIf(!compilerAvailable)(
  "継続行の直前に混合改行の翻訳を挿入し、末尾の空キーを JDK で保つ",
  async (context) => {
    const {
      service: { api },
      session: { id, cwd },
      root,
    } = await replacementSession(context);
    const before = "old=before\n\\\r";
    write(cwd, java, source);
    write(cwd, bundle, before);
    const preview = await api.previewJavaExternalization(id, request);
    if (preview.status !== "ready") throw Error("差分がありません");
    expect((await api.applyJavaExternalization(id, preview.key)).status).toBe(
      "recorded",
    );
    const output = readFileSync(join(cwd, bundle), "utf8");
    expect(output.startsWith("old=before\nscreen.title=")).toBe(true);
    expect(output.endsWith("\r\\\r")).toBe(true);
    write(
      root,
      "Probe.java",
      `class Probe {
    public static void main(String[] args) throws Exception {
      var bundle = java.util.ResourceBundle.getBundle("labels", java.util.Locale.ROOT);
      System.out.println(bundle.getString("old"));
      System.out.println(bundle.containsKey(""));
    }
  }`,
    );
    expect(
      execFileSync(
        "java",
        ["-cp", join(cwd, dirname(bundle)), join(root, "Probe.java")],
        {
          encoding: "utf8",
        },
      ),
    ).toBe("before\ntrue\n");
  },
);

it("JVM の確認中にも同じ作業先を保存でき、中断した差分を受け取らない", async (context) => {
  const {
    service: { api },
    session: { id, cwd },
    root,
  } = await replacementSession(context);
  write(cwd, java, source);
  write(cwd, bundle, properties);
  const started = join(root, "started");
  const launcher = join(root, "java");
  writeFileSync(
    launcher,
    `#!/bin/sh\nprintf ready > "${started}"\nexec sleep 3\n`,
    { mode: 0o755 },
  );
  vi.stubEnv("PATH", `${root}:${process.env.PATH}`);
  const requestId = randomUUID();
  const preview = api.previewJavaExternalization(id, request, requestId);
  try {
    await vi.waitFor(() => expect(existsSync(started)).toBe(true), {
      timeout: 1_500,
    });
    const updated = source + "// 外部化の確認中に保存\n";
    expect(
      await Promise.race([
        api.write(id, java, source, updated).then(() => "saved"),
        preview.then(() => "preview ended"),
      ]),
    ).toBe("saved");
    expect(readFileSync(join(cwd, java), "utf8")).toBe(updated);
  } finally {
    api.cancelJavaExternalizationPreview(id, requestId);
    expect(await preview).toEqual({ status: "cancelled" });
  }
});

it.skipIf(!compilerAvailable)(
  "書き込み前に追加された Java の末尾コメントを残して翻訳だけ復元する",
  async (context) => {
    const {
      service: { api, store },
      session: { id, cwd },
    } = await replacementSession(context);
    write(cwd, java, source);
    write(cwd, bundle, properties);
    const preview = await api.previewJavaExternalization(id, request);
    if (preview.status !== "ready") throw Error("差分がありません");
    const withComment = source + "// 端末から追記したメモ\n";
    store.db.function("add_comment", () => {
      write(cwd, java, withComment);
      return 0;
    });
    store.db
      .exec(`CREATE TRIGGER add_comment AFTER UPDATE OF applied_version ON replacement_files
    WHEN NEW.path='${bundle}' AND NEW.applied_version IS NOT NULL
    BEGIN SELECT add_comment(); END;`);
    const receipt = await api.applyJavaExternalization(id, preview.key);
    if (receipt.status !== "recorded") throw Error("復元記録がありません");
    expect(receipt.result.stopped).toBe(java);
    expect(receipt.result.files[1].state).toBe("changed");

    // A Unicode escape can end the comment and introduce Java source.
    const activeSource =
      source +
      String.raw`
// \u000a class Other { String key = "screen.title"; }`;
    write(cwd, java, activeSource);
    const blocked = await api.textReplacementStatus(id);
    expect(blocked?.files[0].restoreAfter).toBe(java);
    write(cwd, java, withComment);

    const restore = (await api.textReplacementStatus(id))?.files[0].restoreKey;
    if (!restore) throw Error("翻訳の復元記録がありません");
    await api.restoreTextReplacement(id, preview.key, restore);
    expect(readFileSync(join(cwd, bundle), "utf8")).toBe(properties);
    expect(readFileSync(join(cwd, java), "utf8")).toBe(withComment);
  },
);

it.skipIf(!compilerAvailable)(
  "親クラスの初期化中に呼ばれうる表示は外部化しない",
  async (context) => {
    const {
      service: { api },
      session: { id, cwd },
      root,
    } = await replacementSession(context);
    const parentInitializesFirst = source.replace(
      "class Example {",
      "class Parent { static { Example.main(new String[0]); } }\nclass Example extends Parent {",
    );
    write(cwd, java, parentInitializesFirst);
    write(cwd, bundle, properties);
    execFileSync("javac", ["-d", root, join(cwd, java)]);
    expect(
      execFileSync(
        "java",
        ["-cp", `${root}:${join(cwd, dirname(bundle))}`, "Example"],
        { encoding: "utf8" },
      ),
    ).toBe(' 日本語🙂\n引用"末尾\\\n'.repeat(2));
    const start = parentInitializesFirst.indexOf(literal);
    expect(
      await api.previewJavaExternalization(id, {
        ...request,
        start,
        end: start + literal.length,
        version: fileTextVersion(parentInitializesFirst),
      }),
    ).toEqual({ status: "none" });
  },
);

it.skipIf(!compilerAvailable)(
  "別ファイルの同一パッケージの型で意味が変わる暗黙の System を拒否する",
  async (context) => {
    const {
      service: { api },
      session: { id, cwd },
      root,
    } = await replacementSession(context);
    const packaged =
      "package samples;\n" + source.replace("import java.lang.System;\n", "");
    const entry = java.replace("Example.java", "samples/Example.java");
    const system = java.replace("Example.java", "samples/System.java");
    write(cwd, entry, packaged);
    write(
      cwd,
      system,
      `package samples;
class System {
  static final Sink out = new Sink();
  static class Sink {
    void println(String value) { java.lang.System.out.println("custom sink"); }
  }
}
`,
    );
    write(cwd, bundle, properties);
    execFileSync("javac", ["-d", root, join(cwd, entry), join(cwd, system)]);
    expect(
      execFileSync(
        "java",
        ["-cp", `${root}:${join(cwd, dirname(bundle))}`, "samples.Example"],
        {
          encoding: "utf8",
        },
      ),
    ).toBe("custom sink\n");
    const start = packaged.indexOf(literal);
    expect(
      await api.previewJavaExternalization(id, {
        ...request,
        path: entry,
        start,
        end: start + literal.length,
        version: fileTextVersion(packaged),
      }),
    ).toEqual({ status: "none" });
  },
);

it.skipIf(!compilerAvailable)(
  "Swing の型を個別にインポートした setText の引数を外部化する",
  async (context) => {
    const {
      service: { api },
      session: { id, cwd },
    } = await replacementSession(context);
    const swing =
      "import javax.swing.JLabel;\n" +
      source.replace(
        `System.out.println(${literal});`,
        `JLabel label = new JLabel(); label.setText(${literal});`,
      );
    write(cwd, java, swing);
    write(cwd, bundle, properties);
    const start = swing.indexOf(literal);
    const preview = await api.previewJavaExternalization(id, {
      ...request,
      start,
      end: start + literal.length,
      version: fileTextVersion(swing),
    });
    expect(preview).toMatchObject({
      status: "ready",
      files: [
        { path: bundle },
        {
          path: java,
          changes: [
            {
              after:
                '    JLabel label = new JLabel(); label.setText(LABELS.getString("screen.title").intern());',
            },
          ],
        },
      ],
    });
  },
);

it.skipIf(!compilerAvailable)(
  "Swing のワイルドカード import が別ファイルの型に隠れる場合は外部化しない",
  async (context) => {
    const {
      service: { api },
      session: { id, cwd },
      root,
    } = await replacementSession(context);
    const swing =
      "package samples;\nimport javax.swing.*;\n" +
      source.replace(
        `System.out.println(${literal});`,
        `new JButton(${literal});`,
      );
    const entry = java.replace("Example.java", "samples/Example.java");
    const button = java.replace("Example.java", "samples/JButton.java");
    write(cwd, entry, swing);
    write(
      cwd,
      button,
      `package samples;
class JButton { JButton(String caption) { System.out.println("custom button"); } }
`,
    );
    write(cwd, bundle, properties);
    execFileSync("javac", ["-d", root, join(cwd, entry), join(cwd, button)]);
    expect(
      execFileSync(
        "java",
        ["-cp", `${root}:${join(cwd, dirname(bundle))}`, "samples.Example"],
        {
          encoding: "utf8",
        },
      ),
    ).toBe("custom button\n");
    const start = swing.indexOf(literal);
    expect(
      await api.previewJavaExternalization(id, {
        ...request,
        path: entry,
        start,
        end: start + literal.length,
        version: fileTextVersion(swing),
      }),
    ).toEqual({ status: "none" });
  },
);

it.skipIf(!compilerAvailable)(
  "テスト用の空の既定ロケールに挿入し、main の翻訳を保つ",
  async (context) => {
    const {
      service: { api },
      session: { id, cwd },
    } = await replacementSession(context);
    const testSource = java.replace("/main/", "/test/");
    const testBundle = bundle.replace("/main/", "/test/");
    write(cwd, testSource, source);
    write(cwd, testBundle, "");
    write(cwd, bundle, "main=本体");
    const french = bundle.replace(".properties", "_fr.properties");
    write(cwd, french, "main=Version de production");
    const preview = await api.previewJavaExternalization(id, {
      ...request,
      path: testSource,
    });
    if (preview.status !== "ready") throw Error("差分がありません");
    expect(preview.inspected).toContain(french);
    expect(preview.files[0]).toMatchObject({
      path: testBundle,
      changes: [
        {
          line: 1,
          before: "",
          after: expect.stringMatching(/^screen\.title=/),
        },
      ],
    });
    expect((await api.applyJavaExternalization(id, preview.key)).status).toBe(
      "recorded",
    );
    expect(readFileSync(join(cwd, testBundle), "utf8")).toMatch(
      /^screen\.title=/,
    );
    expect(readFileSync(join(cwd, bundle), "utf8")).toBe("main=本体");
    expect(readFileSync(join(cwd, french), "utf8")).toBe(
      "main=Version de production",
    );
  },
);

it.skipIf(!compilerAvailable)(
  "Java の表示後に本文が変わった場合は差分を出さない",
  async (context) => {
    const {
      service: { api },
      session: { id, cwd },
    } = await replacementSession(context);
    write(cwd, java, source + "// 保存後の変更");
    write(cwd, bundle, properties);
    expect(await api.previewJavaExternalization(id, request)).toEqual({
      status: "stale",
    });
    expect(await api.textReplacementStatus(id)).toBeUndefined();
  },
);

for (const [reason, text, status] of [
  ["キーの衝突", String.raw`screen\u002etitle=既定の訳`, "duplicateKey"],
  ["不正な Unicode エスケープ", String.raw`other=\u00XX`, "unreadable"],
]) {
  it.skipIf(!compilerAvailable)(
    `既定ロケールの${reason}を拒否して元の翻訳を保つ`,
    async (context) => {
      const {
        service: { api },
        session: { id, cwd },
      } = await replacementSession(context);
      write(cwd, java, source);
      write(cwd, bundle, text);
      expect(await api.previewJavaExternalization(id, request)).toEqual({
        status,
      });
      expect(readFileSync(join(cwd, bundle), "utf8")).toBe(text);
      expect(await api.textReplacementStatus(id)).toBeUndefined();
    },
  );
}

it("標準リソースルートを特定できない Java では差分を作らない", async (context) => {
  const {
    service: { api },
    session: { id, cwd },
  } = await replacementSession(context);
  write(cwd, "Example.java", source);
  expect(
    await api.previewJavaExternalization(id, {
      ...request,
      path: "Example.java",
    }),
  ).toEqual({ status: "layout" });
});

it.skipIf(!compilerAvailable)(
  "差分に入りきらない翻訳キーの値を省略して適用しない",
  async (context) => {
    const {
      service: { api },
      session: { id, cwd },
    } = await replacementSession(context);
    const largeLiteral = '"' + "日".repeat(250) + '"';
    const largeSource = source.replace(literal, largeLiteral);
    const start = largeSource.indexOf(largeLiteral);
    write(cwd, java, largeSource);
    write(cwd, bundle, properties);
    expect(
      await api.previewJavaExternalization(id, {
        ...request,
        start,
        end: start + largeLiteral.length,
        version: fileTextVersion(largeSource),
      }),
    ).toEqual({ status: "limit" });
    expect(await api.textReplacementStatus(id)).toBeUndefined();
  },
);

it.skipIf(!compilerAvailable)(
  "多数のロケールを一部だけ確認して外部化しない",
  async (context) => {
    const {
      service: { api },
      session: { id, cwd },
    } = await replacementSession(context);
    write(cwd, java, source);
    write(cwd, bundle, properties);
    for (let index = 0; index < 101; index++)
      write(
        cwd,
        bundle.replace(".properties", `_en_${index}.properties`),
        "other=value\n",
      );
    expect(await api.previewJavaExternalization(id, request)).toEqual({
      status: "limit",
    });
    expect(await api.textReplacementStatus(id)).toBeUndefined();
  },
);

it.skipIf(!compilerAvailable)(
  "BOM 付きの末尾の継続行を保持して、その後に新しいキーを追加する",
  async (context) => {
    const {
      service: { api },
      session: { id, cwd },
      root,
    } = await replacementSession(context);
    const before = "\uFEFFold=before\\";
    write(cwd, java, source);
    write(cwd, bundle, before);
    const preview = await api.previewJavaExternalization(id, request);
    if (preview.status !== "ready") throw Error("差分がありません");
    expect((await api.applyJavaExternalization(id, preview.key)).status).toBe(
      "recorded",
    );
    expect(readFileSync(join(cwd, bundle), "utf8")).toMatch(
      /^\uFEFFold=before\\\n\nscreen\.title=/,
    );
    write(
      root,
      "Probe.java",
      `class Probe {
    public static void main(String[] args) {
      var labels = java.util.ResourceBundle.getBundle("labels", java.util.Locale.ROOT);
      System.out.println(labels.getString("\\uFEFFold"));
      System.out.println(labels.containsKey("screen.title"));
    }
  }`,
    );
    expect(
      execFileSync(
        "java",
        ["-cp", join(cwd, dirname(bundle)), join(root, "Probe.java")],
        {
          encoding: "utf8",
        },
      ),
    ).toBe("before\ntrue\n");
  },
);

it.skipIf(!compilerAvailable)(
  "差分の Java 行を途中で切り落として確認させない",
  async (context) => {
    const {
      service: { api },
      session: { id, cwd },
    } = await replacementSession(context);
    const longLine = source.replace(
      `${literal});`,
      `${literal}); // ${"a".repeat(1_024)}`,
    );
    write(cwd, java, longLine);
    write(cwd, bundle, properties);
    expect(
      await api.previewJavaExternalization(id, {
        ...request,
        version: fileTextVersion(longLine),
      }),
    ).toEqual({ status: "limit" });
    expect(await api.textReplacementStatus(id)).toBeUndefined();
  },
);

for (const [locale, path] of [
  ["既定", bundle],
  ["日本語", bundle.replace(".properties", "_ja.properties")],
]) {
  it.skipIf(!compilerAvailable)(
    `${locale}の翻訳の容量を超えたら差分を返さない`,
    async (context) => {
      const {
        service: { api },
        session: { id, cwd },
      } = await replacementSession(context);
      const tooLarge = "other=" + "a".repeat(2 * 1024 * 1024);
      write(cwd, java, source);
      if (path !== bundle) write(cwd, bundle, properties);
      write(cwd, path, tooLarge);
      expect(await api.previewJavaExternalization(id, request)).toEqual({
        status: "limit",
      });
      expect(readFileSync(join(cwd, path), "utf8")).toBe(tooLarge);
      expect(await api.textReplacementStatus(id)).toBeUndefined();
    },
  );
}

it.skipIf(!compilerAvailable)(
  "別ファイルに Object がある明示的な extends Object を拒否する",
  async (context) => {
    const {
      service: { api },
      session: { id, cwd },
      root,
    } = await replacementSession(context);
    const extendingObject =
      "package samples;\n" +
      source.replace("class Example {", "class Example extends Object {");
    const entry = java.replace("Example.java", "samples/Example.java");
    const customObject = java.replace("Example.java", "samples/Object.java");
    write(cwd, entry, extendingObject);
    write(
      cwd,
      customObject,
      "package samples; class Object { static { Example.main(new String[0]); } }",
    );
    write(cwd, bundle, properties);
    execFileSync("javac", [
      "-d",
      root,
      join(cwd, entry),
      join(cwd, customObject),
    ]);
    expect(
      execFileSync(
        "java",
        ["-cp", `${root}:${join(cwd, dirname(bundle))}`, "samples.Example"],
        {
          encoding: "utf8",
        },
      ),
    ).toBe(' 日本語🙂\n引用"末尾\\\n'.repeat(2));
    const start = extendingObject.indexOf(literal);
    expect(
      await api.previewJavaExternalization(id, {
        ...request,
        path: entry,
        start,
        end: start + literal.length,
        version: fileTextVersion(extendingObject),
      }),
    ).toEqual({ status: "none" });
  },
);
