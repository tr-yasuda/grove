import { execFileSync } from "node:child_process";
import { link, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { fileTextVersion } from "../src/modules/editor/location.ts";
import * as worktreeLocation from "../src/modules/editor/location.ts";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const sourcePath = "app/pom.xml";
const parentPath = "pom.xml";
const coordinates =
  "<groupId>example</groupId><artifactId>parent</artifactId><version>1</version>";
const source = [
  '<project xmlns="http://maven.apache.org/POM/4.0.0">',
  "  <modelVersion>4.0.0</modelVersion>",
  "  <parent>" + coordinates + "</parent>",
  "  <artifactId>child</artifactId>",
  "</project>",
].join("\n");
const parent = [
  '<?xml version="1.0"?>',
  '<project xmlns="http://maven.apache.org/POM/4.0.0">',
  "  <modelVersion>4.0.0</modelVersion>",
  "  " + coordinates,
  "  <packaging>pom</packaging>",
  "</project>",
].join("\n");

async function fixture() {
  const scratch = await mkdtemp(join(tmpdir(), "grove-maven-pom-"));
  vi.stubEnv("ADE_WORKTREES", join(scratch, "trees"));
  const repository = join(scratch, "repo");
  const write = async (root: string, path: string, content: string) => {
    const target = join(root, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content);
  };
  await write(repository, sourcePath, source);
  await write(repository, parentPath, parent);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const service = new Service(join(scratch, "profile.sqlite"), () => {});
  const session = await service.api.create(repository, "親 POM を読む");
  const cwd = service.store.get(session.id).cwd;
  const dispatch = (method: string, args: unknown[]) =>
    dispatchDesktopRequest(
      {
        ...service.api,
        choose: async () => undefined,
        flushDraftStorage: () => {},
        reloadRenderer: async () => {},
        setDialogLanguage: () => {},
        pluginCatalog: async () => "",
        terminal: async () => {},
        input: () => {},
        terminalDrained: () => {},
      },
      method,
      args,
    );
  return {
    cwd,
    dispatch,
    write: (path: string, content: string) => write(cwd, path, content),
    search: (path = sourcePath, sourceText = source, line = 3, column = 6) =>
      dispatch("mavenPom", [
        session.id,
        path,
        fileTextVersion(sourceText),
        line,
        column,
      ]),
    cleanup: async () => {
      await service.shutdown();
      await rm(scratch, { recursive: true, force: true });
    },
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

test("子の parent 宣言から既定パスの親 POM を開く", async () => {
  const { search, dispatch, cleanup } = await fixture();
  try {
    const result = await search();
    expect(result).toMatchObject({
      kind: "found",
      declarations: [
        {
          kind: "parent",
          location: { path: parentPath, line: 2, column: 1 },
        },
      ],
    });
    if (result?.kind !== "found" || !("declarations" in result))
      throw Error("宣言を取得できませんでした。");
    expect(
      await dispatch("readWorktreeLocation", [result.declarations[0].location]),
    ).toEqual({ content: parent });
  } finally {
    await cleanup();
  }
});

test("子のプロパティを優先し、親と子の profile 宣言を区別する", async () => {
  const { search, write, dispatch, cleanup } = await fixture();
  const use = "  <name>${library.version}</name>";
  const childWithProperty = source.replace(
    "</project>",
    [
      "  <properties><library.version>2</library.version></properties>",
      "  <profiles><profile><id>dev</id><properties>",
      "    <library.version>3</library.version>",
      "  </properties></profile></profiles>",
      use,
      "</project>",
    ].join("\n"),
  );
  const parentWithProperty = parent.replace(
    "</project>",
    [
      "  <properties><library.version>1</library.version></properties>",
      "  <profiles><profile><id>prod</id><properties>",
      "    <library.version>4</library.version>",
      "  </properties></profile></profiles>",
      "</project>",
    ].join("\n"),
  );
  try {
    await write(sourcePath, childWithProperty);
    await write(parentPath, parentWithProperty);
    const result = await search(sourcePath, childWithProperty, 9, 14);
    expect(result).toMatchObject({
      kind: "found",
      declarations: [
        {
          kind: "property",
          name: "library.version",
          location: { path: sourcePath, line: 5, column: 15 },
        },
        {
          kind: "profile",
          profile: "dev",
          name: "library.version",
          location: { path: sourcePath, line: 7, column: 5 },
        },
        {
          kind: "profile",
          profile: "prod",
          name: "library.version",
          location: { path: parentPath, line: 8, column: 5 },
        },
      ],
    });
    if (result?.kind !== "found" || !("declarations" in result))
      throw Error("宣言を取得できませんでした。");
    expect(
      await dispatch("readWorktreeLocation", [result.declarations[1].location]),
    ).toEqual({ content: childWithProperty });
  } finally {
    await cleanup();
  }
});

test("ディレクトリー指定と座標の補完で継承したプロパティを開き、中間 POM の変更を検出する", async () => {
  const { search, write, dispatch, cleanup } = await fixture();
  const current = source
    .replace(
      "<artifactId>parent</artifactId>",
      "<artifactId>middle</artifactId>",
    )
    .replace("</parent>", "<relativePath>../middle</relativePath></parent>")
    .replace("</project>", "  <name>${inherited}</name>\n</project>");
  const intermediate = source
    .replace(
      "<artifactId>child</artifactId>",
      "<artifactId>middle</artifactId>",
    )
    .replace("</project>", "  <packaging>pom</packaging>\n</project>");
  const top = parent.replace(
    "</project>",
    "  <properties><inherited>yes</inherited></properties>\n</project>",
  );
  try {
    await write(sourcePath, current);
    await write("middle/pom.xml", intermediate);
    await write(parentPath, top);
    const result = await search(sourcePath, current, 5, 13);
    expect(result).toMatchObject({
      kind: "found",
      declarations: [
        {
          kind: "property",
          name: "inherited",
          location: { path: parentPath, line: 6, column: 15 },
        },
      ],
    });
    if (result?.kind !== "found" || !("declarations" in result))
      throw Error("宣言を取得できませんでした。");
    const location = result.declarations[0].location;
    expect(await dispatch("readWorktreeLocation", [location])).toEqual({
      content: top,
    });
    await write("middle/pom.xml", "\n" + intermediate);
    expect(await dispatch("readWorktreeLocation", [location])).toBeUndefined();
    expect(await search(sourcePath, current, 5, 13)).toMatchObject({
      kind: "found",
      declarations: [{ location: { path: parentPath, line: 6, column: 15 } }],
    });
  } finally {
    await cleanup();
  }
});

test.each([
  ["<relativePath/>", "parentDisabled"],
  [
    "<relativePath>${project.basedir}/pom.xml</relativePath>",
    "unverifiedParent",
  ],
  ["<relativePath>../../outside.xml</relativePath>", "parentOutside"],
  ["<relativePath>\\outside.xml</relativePath>", "parentOutside"],
  ["<relativePath>../missing.xml</relativePath>", "parentUnavailable"],
  ["<relativePath>./pom.xml</relativePath>", "cycle"],
  ["<relativePath/><relativePath/>", "duplicate"],
])("親の relativePath が %s の場合は移動しない", async (relativePath, kind) => {
  const { search, write, cleanup } = await fixture();
  const current = source.replace("</parent>", relativePath + "</parent>");
  try {
    await write(sourcePath, current);
    expect(await search(sourcePath, current)).toEqual({ kind });
  } finally {
    await cleanup();
  }
});

test.each([
  ["<groupId>different</groupId>", "<groupId>example</groupId>"],
  ["<artifactId>different</artifactId>", "<artifactId>parent</artifactId>"],
  ["<version>2</version>", "<version>1</version>"],
  ["<packaging>jar</packaging>", "<packaging>pom</packaging>"],
  ["", "<packaging>pom</packaging>"],
])(
  "親 POM の座標または packaging の不一致 %s を拒否する",
  async (change, field) => {
    const { search, write, cleanup } = await fixture();
    try {
      await write(parentPath, parent.replace(field, change));
      expect(await search()).toEqual({ kind: "unverifiedParent" });
    } finally {
      await cleanup();
    }
  },
);

test("親のパスに含まれるシンボリックリンクとハードリンクをたどらない", async () => {
  const { cwd, search, write, cleanup } = await fixture();
  try {
    await symlink("../pom.xml", join(cwd, "app/linked.xml"));
    await link(join(cwd, "pom.xml"), join(cwd, "app/shared.xml"));
    await symlink(".", join(cwd, "app/linked-directory"));
    for (const path of [
      "linked.xml",
      "shared.xml",
      "linked-directory/../../pom.xml",
    ]) {
      const current = source.replace(
        "</parent>",
        "<relativePath>" + path + "</relativePath></parent>",
      );
      await write(sourcePath, current);
      expect(await search(sourcePath, current)).toEqual({
        kind: "parentUnavailable",
      });
    }
  } finally {
    await cleanup();
  }
});

test.each([
  ["<!DOCTYPE project SYSTEM 'file:///external.dtd'>\n", "doctype"],
  ["<?xml version='1.0' encoding='ISO-8859-1'?>\n", "unsupportedModel"],
  ["<project>", "invalidPom"],
  ["<!-- unterminated ", "invalidPom"],
  ["<?unterminated ", "invalidPom"],
])("対応外の POM %s を開かない", async (prefix, kind) => {
  const { search, write, cleanup } = await fixture();
  try {
    const current = prefix + source;
    await write(sourcePath, current);
    expect(await search(sourcePath, current, 4, 6)).toEqual({ kind });
  } finally {
    await cleanup();
  }
});

test("コメント内の参照と重複したプロパティ宣言を移動先にしない", async () => {
  const { search, write, cleanup } = await fixture();
  const current = source.replace(
    "</project>",
    [
      "  <!-- ${ambiguous} -->",
      "  <name>${ambiguous}</name>",
      "  <properties><ambiguous>1</ambiguous><ambiguous>2</ambiguous></properties>",
      "</project>",
    ].join("\n"),
  );
  try {
    await write(sourcePath, current);
    expect(await search(sourcePath, current, 5, 12)).toEqual({
      kind: "noReference",
    });
    expect(await search(sourcePath, current, 6, 12)).toEqual({
      kind: "duplicate",
    });
  } finally {
    await cleanup();
  }
});

test.each([
  [100, "found", 100],
  [101, "tooMany", 0],
])(
  "profile の宣言が %s 件の検索結果を確認する",
  async (count, kind, matches) => {
    const { search, write, cleanup } = await fixture();
    try {
      const profiles = Array.from(
        { length: count },
        (_, index) =>
          "<profile><id>p" +
          index +
          "</id><properties><test.key>1</test.key></properties></profile>",
      ).join("\n");
      const current = source.replace(
        "</project>",
        "  <name>${test.key}</name>\n<profiles>\n" +
          profiles +
          "\n</profiles>\n</project>",
      );
      await write(sourcePath, current);
      const result = await search(sourcePath, current, 5, 12);
      expect(result).toMatchObject({ kind });
      const declarations =
        result?.kind === "found" && "declarations" in result
          ? result.declarations
          : [];
      expect(declarations).toHaveLength(matches);
    } finally {
      await cleanup();
    }
  },
);

test("BOM と CRLF がある POM の UTF-16 の宣言位置を開く", async () => {
  const { search, write, dispatch, cleanup } = await fixture();
  const current =
    "\uFEFF" +
    [
      '<project xmlns="http://maven.apache.org/POM/4.0.0">',
      "  <modelVersion>4.0.0</modelVersion>",
      "  <groupId>example</groupId><artifactId>test</artifactId><version>1</version>",
      "  <name>📦 ${sample}</name>",
      "  <properties><!--📦--><sample>hello</sample></properties>",
      "</project>",
    ].join("\r\n");
  try {
    await write(sourcePath, current);
    const result = await search(sourcePath, current, 4, 15);
    expect(result).toMatchObject({
      kind: "found",
      declarations: [{ location: { path: sourcePath, line: 5, column: 24 } }],
    });
    if (result?.kind !== "found" || !("declarations" in result))
      throw Error("宣言を取得できませんでした。");
    expect(
      await dispatch("readWorktreeLocation", [
        result.declarations[0].location,
        true,
      ]),
    ).toEqual({ content: current });
  } finally {
    await cleanup();
  }
});

test.each([
  [
    "../root/.",
    { kind: "found", declarations: [{ location: { path: "root/pom.xml" } }] },
  ],
  ["../root/pom.xml/.", { kind: "parentUnavailable" }],
  [
    "../root/./pom.xml",
    { kind: "found", declarations: [{ location: { path: "root/pom.xml" } }] },
  ],
])(
  "relativePath が %s のときにピリオドを含む実ファイルのパスを検査する",
  async (relativePath, expected) => {
    const { search, write, cleanup } = await fixture();
    const current = source.replace(
      "</parent>",
      "<relativePath>" + relativePath + "</relativePath></parent>",
    );
    try {
      await write("root/pom.xml", parent);
      await write(sourcePath, current);
      expect(await search(sourcePath, current)).toMatchObject(expected);
    } finally {
      await cleanup();
    }
  },
);

test.each([
  "project.version",
  "pom.version",
  "project.artifactId",
  "project.parent.version",
  "project.build.directory",
  "pom.reporting.outputDirectory",
  "basedir",
  "pom.basedir",
  "project.basedir",
  "pom.baseUri",
  "project.baseUri",
  "maven.build.timestamp",
])("Maven の組み込み式 %s から同名のプロパティを開かない", async (name) => {
  const { search, write, cleanup } = await fixture();
  const current = source.replace(
    "</project>",
    "  <name>${" +
      name +
      "}</name>\n" +
      "  <properties><" +
      name +
      ">unrelated</" +
      name +
      "></properties>\n</project>",
  );
  try {
    await write(sourcePath, current);
    expect(await search(sourcePath, current, 5, 12)).toEqual({
      kind: "modelExpression",
    });
  } finally {
    await cleanup();
  }
});

test.each([
  "project.build.sourceEncoding",
  "project.reporting.outputEncoding",
  "pom.team",
  "project.properties.example",
  "version",
  "baseUri",
])("通常のプロパティ %s は宣言を開ける", async (name) => {
  const { search, write, cleanup } = await fixture();
  const current = source.replace(
    "</project>",
    "  <name>${" +
      name +
      "}</name>\n" +
      "  <properties><" +
      name +
      ">declared</" +
      name +
      "></properties>\n</project>",
  );
  try {
    await write(sourcePath, current);
    expect(await search(sourcePath, current, 5, 12)).toMatchObject({
      kind: "found",
      declarations: [
        {
          kind: "property",
          name,
          location: { path: sourcePath, line: 6, column: 15 },
        },
      ],
    });
  } finally {
    await cleanup();
  }
});

test("移動先を読み込む間に中間 POM が同名のプロパティを追加したら古い候補を開かない", async () => {
  const { search, write, dispatch, cleanup } = await fixture();
  const childPath = "app/feature/pom.xml";
  const current = source
    .replace(
      "<artifactId>parent</artifactId>",
      "<artifactId>middle</artifactId>",
    )
    .replace("</project>", "  <name>${inherited}</name>\n</project>");
  const intermediate = source
    .replace(
      "<artifactId>child</artifactId>",
      "<artifactId>middle</artifactId>",
    )
    .replace("</project>", "  <packaging>pom</packaging>\n</project>");
  const top = parent.replace(
    "</project>",
    "  <properties><inherited>root</inherited></properties>\n</project>",
  );
  try {
    await write(childPath, current);
    await write(sourcePath, intermediate);
    await write(parentPath, top);
    const result = await search(childPath, current, 5, 13);
    expect(result).toMatchObject({
      kind: "found",
      declarations: [{ location: { path: parentPath, line: 6, column: 15 } }],
    });
    if (result?.kind !== "found" || !("declarations" in result))
      throw Error("宣言を取得できませんでした。");
    const readLocation = worktreeLocation.readWorktreeLocation;
    const opening = vi
      .spyOn(worktreeLocation, "readWorktreeLocation")
      .mockImplementationOnce(async (...args) => {
        const opened = await readLocation(...args);
        await write(
          sourcePath,
          intermediate.replace(
            "</project>",
            "  <properties><inherited>closer</inherited></properties>\n</project>",
          ),
        );
        return opened;
      });
    expect(
      await dispatch("readWorktreeLocation", [result.declarations[0].location]),
    ).toBeUndefined();
    expect(opening).toHaveBeenCalledOnce();
    expect(await search(childPath, current, 5, 13)).toMatchObject({
      kind: "found",
      declarations: [{ location: { path: sourcePath, line: 6, column: 15 } }],
    });
  } finally {
    await cleanup();
  }
});

test("organization のモデル値がない場合だけ、同名のプロパティ宣言を候補にする", async () => {
  const { search, write, cleanup } = await fixture();
  const current = source.replace(
    "</project>",
    [
      "  <name>${project.Organization.Name}</name>",
      "  <properties><project.Organization.Name>Fallback</project.Organization.Name></properties>",
      "</project>",
    ].join("\n"),
  );
  try {
    await write(sourcePath, current);
    expect(await search(sourcePath, current, 5, 12)).toMatchObject({
      kind: "found",
      declarations: [
        {
          kind: "property",
          name: "project.Organization.Name",
          location: { path: sourcePath, line: 6 },
        },
      ],
    });
    await write(
      parentPath,
      parent.replace(
        "</project>",
        "<organization><name>Team</name></organization></project>",
      ),
    );
    expect(await search(sourcePath, current, 5, 12)).toEqual({
      kind: "modelExpression",
    });
  } finally {
    await cleanup();
  }
});

test("検索元が保存し直された場合と、保存版の行や列に参照がない場合を区別する", async () => {
  const { search, write, cleanup } = await fixture();
  try {
    const current = source.replace(
      "</project>",
      "  <name>${missing.name}</name>\n</project>",
    );
    await write(sourcePath, current);
    expect(await search()).toEqual({ kind: "stale" });
    expect(await search(sourcePath, current, 5, 400)).toEqual({
      kind: "noReference",
    });
    expect(await search(sourcePath, current, 5, 12)).toEqual({
      kind: "missingProperty",
    });
  } finally {
    await cleanup();
  }
});

test.each(["[1,2)", "${revision}"])(
  "親の版 %s をローカルの固定版とみなさない",
  async (version) => {
    const { search, write, cleanup } = await fixture();
    try {
      const current = source.replace("<version>1", "<version>" + version);
      await write(sourcePath, current);
      expect(await search(sourcePath, current)).toEqual({
        kind: "unverifiedParent",
      });
    } finally {
      await cleanup();
    }
  },
);

test("空白を含む座標と相対パスで親を照合し、別のファイルに戻る同一座標の循環を拒否する", async () => {
  const { search, write, cleanup } = await fixture();
  try {
    const current = source.replace(
      "<version>1</version>",
      "<version> 1 </version><relativePath> ../././pom.xml </relativePath>",
    );
    await write(sourcePath, current);
    expect(await search(sourcePath, current)).toMatchObject({ kind: "found" });
    await write(
      parentPath,
      parent.replace(
        "</project>",
        "<parent>" +
          coordinates +
          "<relativePath>other/pom.xml</relativePath></parent></project>",
      ),
    );
    await write("other/pom.xml", parent);
    expect(await search(sourcePath, current)).toEqual({ kind: "cycle" });
  } finally {
    await cleanup();
  }
});
