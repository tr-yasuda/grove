import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test } from "vitest";
import { fileTextVersion } from "../src/modules/editor/location.ts";
import {
  MAX_JAVA_BUNDLE_SOURCE_BYTES,
  readJavaBundleLiteral,
} from "../src/modules/java/javaBundleReferenceParser.ts";
import { deferred } from "./deferred.ts";
import { inspectJavaBundleLiteral } from "../src/modules/java/java.ts";
import {
  javaBundlePath,
  javaBundleReferenceApi,
  javaResourceRoot,
} from "../src/modules/resourceBundles/javaReference.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

const jdk = jdkCompilerAvailable();
const header = "import java.util.ResourceBundle; class Labels {";
const opening = 'ResourceBundle.getBundle("example.labels")';

function readReference(snippet: string) {
  const marker = snippet.indexOf("§");
  return inspectJavaBundleLiteral(
    snippet.replace("§", ""),
    "Labels.java",
    marker,
  );
}

test.skipIf(!jdk).each([
  [
    "直鎖のリテラルを javac の文字列値にする",
    `${header}
    String read() { return ${opening}.getString("§title\\t: key"); }
  }`,
    "title\t: key",
  ],
  [
    "同じクラスの private static final フィールドを解決する",
    `${header}
    private static final ResourceBundle MESSAGES = ${opening};
    String read() { return Labels.MESSAGES.getString("§"); }
  }`,
    "",
  ],
  [
    "JDK の既知の親型があるクラスでも実際の参照先を使う",
    `
      import java.util.ResourceBundle;
      class Labels extends java.util.ArrayList<String> {
        String read() { return ${opening}.getString("§title"); }
      }
    `,
    "title",
  ],
  [
    "完全修飾名で指定した JDK のメソッドを解決する",
    `
    class Labels {
      String read() { return java.util.ResourceBundle.getBundle("example.labels").getString("§title"); }
    }
  `,
    "title",
  ],
])("%s", async (_, code, key) => {
  await expect(readReference(code)).resolves.toEqual({
    kind: "literal",
    baseName: "example.labels",
    key,
  });
});

test.skipIf(!jdk).each([
  [
    "同名の引数でシャドーイングしている",
    `${header}
    private static final ResourceBundle MESSAGES = ${opening};
    String read(ResourceBundle MESSAGES) { return MESSAGES.getString("§title"); }
  }`,
  ],
  [
    "別の型の getBundle と getString を呼んでいる",
    `
    class Labels {
      static class ResourceBundle {
        static ResourceBundle getBundle(String name) { return null; }
        String getString(String key) { return ""; }
      }
      String read() { return ${opening}.getString("§title"); }
    }
  `,
  ],
  [
    "外側のクラスのフィールドを暗黙に参照する",
    `${header}
    private static final ResourceBundle MESSAGES = ${opening};
    class Nested {
      String read() { return MESSAGES.getString("§title"); }
    }
  }`,
  ],
  [
    "初期化後に書き換えられるフィールドを参照する",
    `${header}
    private static ResourceBundle MESSAGES = ${opening};
    String read() { return MESSAGES.getString("§title"); }
  }`,
  ],
  [
    "キーが文字列の連結式になっている",
    `${header}
    String read() { return ${opening}.getString("§tit" + "le"); }
  }`,
  ],
  [
    "バンドル名が文字列の連結式になっている",
    `${header}
    String read() { return ResourceBundle.getBundle("example." + "labels").getString("§title"); }
  }`,
  ],
  [
    "getBundle にロケールを渡している",
    `${header}
    String read() { return ResourceBundle.getBundle("example.labels", java.util.Locale.ROOT).getString("§title"); }
  }`,
  ],
  [
    "カーソルがキーの外にある",
    `${header}
    String read() { return ${opening}.getString§("title"); }
  }`,
  ],
  [
    "コメントのキーにカーソルがある",
    `${header}
    // ${opening}.getString("§title");
  }`,
  ],
])("%s場合は候補を返さない", async (_, code) => {
  await expect(readReference(code)).resolves.toEqual({ kind: "none" });
});

test.skipIf(!jdk)("Java に構文エラーがある場合はエラーを返す", async () => {
  await expect(
    readReference(`${header}
    String read() { return ${opening}.getString("§title") }
  }`),
  ).resolves.toEqual({ kind: "syntax" });
});

test("javac の出力を検査し、UTF-16 のキーを復元する", () => {
  expect(readJavaBundleLiteral("00610062\td8000000\r\n")).toEqual({
    kind: "literal",
    baseName: "ab",
    key: "\ud800\0",
  });
  expect(() => readJavaBundleLiteral("garbage")).toThrow(
    "Java の翻訳参照を読み取れませんでした。",
  );
  expect(() => readJavaBundleLiteral("006\t0000")).toThrow(
    "Java の翻訳参照を読み取れませんでした。",
  );
  expect(() => readJavaBundleLiteral("0061\t000")).toThrow(
    "Java の翻訳参照を読み取れませんでした。",
  );
});

test("ソースセットの隣接するリソースルートだけを使う", () => {
  expect(javaResourceRoot("src/main/java/Messages.java")).toBe(
    "src/main/resources",
  );
  expect(
    javaResourceRoot("server/backend/src/test/java/example/Messages.java"),
  ).toBe("server/backend/src/test/resources");
  expect(javaResourceRoot("custom/java/Messages.java")).toBeUndefined();
  expect(
    javaResourceRoot("src/main/java/example/src/test/java/Messages.java"),
  ).toBeUndefined();
  expect(javaResourceRoot("src/main/java/Messages.txt")).toBeUndefined();
  expect(javaBundlePath("src/main/resources", "example.label_set")).toBe(
    "src/main/resources/example/label_set.properties",
  );
  for (const invalid of [
    "",
    "./other",
    "a..b",
    "a\\b",
    "C:labels",
    "a .labels",
    "pkg.\0",
  ]) {
    expect(javaBundlePath("src/main/resources", invalid)).toBeUndefined();
  }
});

test("作業ツリーの本文の版、カーソル位置、読み込み上限を検査する", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-java-reference-"));
  const lookup = javaBundleReferenceApi(async (_, read) => read(scratch));
  const path = "module/src/main/java/example/Labels.java";
  const code = "class Labels {}\r\n";
  const source = { path, version: fileTextVersion(code), line: 1, column: 1 };
  const find = (changes: Partial<typeof source> = {}) =>
    lookup.api.javaBundleReference(
      "session",
      { ...source, ...changes },
      "request",
    );
  try {
    await mkdir(dirname(join(scratch, path)), { recursive: true });
    expect(await find()).toEqual({ kind: "unreadable" });
    await writeFile(join(scratch, path), code);
    expect(await find({ path: "Labels.java" })).toEqual({ kind: "layout" });
    expect(await find({ version: "0".repeat(64) })).toEqual({
      kind: "changed",
    });
    expect(await find({ line: 3 })).toEqual({ kind: "none" });
    expect(await find({ column: 100 })).toEqual({ kind: "none" });
    await writeFile(
      join(scratch, path),
      " ".repeat(MAX_JAVA_BUNDLE_SOURCE_BYTES + 1),
    );
    expect(await find()).toEqual({ kind: "limit" });
  } finally {
    await lookup.shutdown();
    await rm(scratch, { recursive: true, force: true });
  }
});

test("違う要求からは中断せず、終了時に解析枠を解放する", async () => {
  const started = deferred<AbortSignal | undefined>();
  const release = deferred<void>();
  const lookup = javaBundleReferenceApi(async (_, __, signal) => {
    started.resolve(signal);
    await release.promise;
    signal?.throwIfAborted();
    throw Error("検査用の読み取りエラー");
  });
  const source = {
    path: "src/main/java/Labels.java",
    line: 1,
    column: 3,
    version: "0".repeat(64),
  };
  const pending = lookup.api.javaBundleReference("left", source, "one");
  try {
    const signal = await started.promise;
    expect(
      await lookup.api.javaBundleReference("right", source, "two"),
    ).toEqual({ kind: "busy" });
    lookup.api.cancelJavaBundleReference("right", "one");
    lookup.api.cancelJavaBundleReference("left", "two");
    expect(signal?.aborted).toBe(false);
    lookup.api.cancelJavaBundleReference("left", "one");
    expect(signal?.aborted).toBe(true);
    release.resolve();
    expect(await pending).toEqual({ kind: "cancelled" });
  } finally {
    release.resolve();
    await lookup.shutdown();
  }
  expect(await lookup.api.javaBundleReference("left", source, "three")).toEqual(
    { kind: "cancelled" },
  );
});

test.skipIf(!jdk)(
  "同じパッケージにある型がワイルドカードの import より優先される",
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "grove-bundle-shadow-"));
    const code = `package example;
    import java.util.*;
    class Labels {
      public static void main(String[] args) {
        System.out.print(ResourceBundle.getBundle("example.labels").getString("§title"));
      }
    }
  `;
    try {
      const labels = join(scratch, "Labels.java");
      const resourceBundle = join(scratch, "ResourceBundle.java");
      await writeFile(labels, code.replace("§", ""));
      await writeFile(
        resourceBundle,
        `package example;
      class ResourceBundle {
        static ResourceBundle getBundle(String name) { return new ResourceBundle(); }
        String getString(String key) { return "same-package type"; }
      }
    `,
      );
      execFileSync(
        "javac",
        ["-proc:none", "-d", scratch, labels, resourceBundle],
        { timeout: 8_000 },
      );
      expect(
        execFileSync("java", ["-cp", scratch, "example.Labels"], {
          encoding: "utf8",
          timeout: 8_000,
        }),
      ).toBe("same-package type");
      await expect(readReference(code)).resolves.toEqual({ kind: "none" });
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  },
);

test.skipIf(!jdk)(
  "未解決の親型にある独自の ResourceBundle を JDK の型と見なさない",
  async () => {
    const scratch = await mkdtemp(
      join(tmpdir(), "grove-bundle-parent-shadow-"),
    );
    const code = `package example;
    import java.util.ResourceBundle;
    class Labels extends External {
      public static void main(String[] args) {
        System.out.print(ResourceBundle.getBundle("example.labels").getString("§title"));
      }
    }
  `;
    try {
      const labels = join(scratch, "Labels.java");
      const parent = join(scratch, "External.java");
      await writeFile(labels, code.replace("§", ""));
      await writeFile(
        parent,
        `package example;
      class External {
        static class ResourceBundle {
          static ResourceBundle getBundle(String name) { return new ResourceBundle(); }
          String getString(String key) { return "inherited type"; }
        }
      }
    `,
      );
      execFileSync(
        "java",
        [
          "-m",
          "jdk.compiler/com.sun.tools.javac.Main",
          "-proc:none",
          "-d",
          scratch,
          labels,
          parent,
        ],
        { timeout: 8_000 },
      );
      expect(
        execFileSync("java", ["-cp", scratch, "example.Labels"], {
          encoding: "utf8",
          timeout: 8_000,
        }),
      ).toBe("inherited type");
      await expect(readReference(code)).resolves.toEqual({ kind: "none" });
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  },
);

test.skipIf(!jdk)(
  "CRLF と UTF-16 のカーソル位置からテスト用リソースの正確なパスを返す",
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "grove-java-bundle-source-"));
    const lookup = javaBundleReferenceApi(async (_, read) => read(scratch));
    const path = "module/src/test/java/example/Labels.java";
    const line = `String prefix = "🍵"; String title() { return ${opening}.getString("title"); }`;
    const code = `${header}\r\n${line}\r\n}\r\n`;
    const column = line.indexOf('"title"') + 3;
    try {
      await mkdir(dirname(join(scratch, path)), { recursive: true });
      await writeFile(join(scratch, path), code);
      expect(
        await lookup.api.javaBundleReference(
          "session",
          {
            path,
            version: fileTextVersion(code),
            line: 2,
            column,
          },
          "lookup",
        ),
      ).toEqual({
        kind: "found",
        basePath: "module/src/test/resources/example/labels.properties",
        resourceRoot: "module/src/test/resources",
        key: "title",
      });
      const unsupportedName = code.replace("example.labels", "example/labels");
      await writeFile(join(scratch, path), unsupportedName);
      expect(
        await lookup.api.javaBundleReference(
          "session",
          {
            path,
            version: fileTextVersion(unsupportedName),
            line: 2,
            column,
          },
          "lookup",
        ),
      ).toEqual({ kind: "base-name" });
    } finally {
      lookup.cancelAll();
      await lookup.shutdown();
      await rm(scratch, { recursive: true, force: true });
    }
  },
);
