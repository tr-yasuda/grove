import { execFileSync } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import * as fsPromises from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { create } from "tar";
import { deferred } from "./deferred.ts";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import * as publisher from "../src/platform/publishDirectory.ts";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";

import {
  samplePom,
  springArchive,
  springMetadata as metadata,
} from "./fixtures/springInitializr.ts";

vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof fsPromises>();
  return { ...real, open: vi.fn(real.open), writeFile: vi.fn(real.writeFile) };
});

vi.mock("../src/platform/publishDirectory.ts", { spy: true });

const service = new Service(":memory:", () => {});
const handlers = {
  ...service.api,
  pluginCatalog: async () => "",
  flushDraftStorage: () => {},
  reloadRenderer: async () => {},
  setDialogLanguage: () => {},
  choose: async () => undefined,
  terminalDrained: () => {},
  input: () => {},
  terminal: async () => {},
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.mocked(fsPromises.open).mockReset();
  vi.mocked(fsPromises.writeFile).mockReset();
  vi.mocked(publisher.publishDirectory).mockReset();
  service.springProjects.dismiss();
});
afterAll(() => service.store.db.close());

it("Spring Initializr の取得操作は公式 HTTPS の版・依存関係を返す", async () => {
  const fetch = vi.fn(async () => Response.json(metadata));
  vi.stubGlobal("fetch", fetch);
  expect(
    await dispatchDesktopRequest(handlers, "springInitializrOptions", []),
  ).toEqual({
    groupId: "com.example",
    artifactId: "demo",
    bootVersion: metadata.bootVersion,
    javaVersion: metadata.javaVersion,
    dependencies: metadata.dependencies.values,
    dependencyLimit: 128,
  });
  expect(fetch).toHaveBeenCalledExactlyOnceWith(
    new URL("https://start.spring.io/"),
    expect.objectContaining({
      headers: { Accept: "application/vnd.initializr.v2.3+json" },
      credentials: "omit",
      redirect: "error",
      signal: expect.any(AbortSignal),
    }),
  );
});

it.runIf(process.platform === "linux")(
  "公開用の生成項目を送り、新規ディレクトリーに初期コミットを作ってセッションを開始できる",
  async () => {
    const scratch = await realpath(
      await mkdtemp(join(tmpdir(), "grove-spring-project-")),
    );
    try {
      const request = {
        groupId: "com.example",
        artifactId: "demo",
        bootVersion: "4.2.1",
        javaVersion: "17",
        dependencies: ["web"],
        parentId: (await service.springProjects.choose(scratch)).id,
      };
      const download = await springArchive(scratch);
      const fetch = vi.fn(async () => download);
      vi.stubGlobal("fetch", fetch);
      vi.stubEnv("ADE_WORKTREES", join(scratch, "trees"));

      const project = join(scratch, "demo");
      expect(
        await dispatchDesktopRequest(handlers, "createSpringProject", [
          request,
        ]),
      ).toEqual({
        kind: "created",
        path: project,
      });
      expect(fetch).toHaveBeenCalledExactlyOnceWith(
        new URL(
          "https://start.spring.io/starter.tgz?type=maven-project&language=java&packaging=jar&groupId=com.example&artifactId=demo&bootVersion=4.2.1&javaVersion=17&dependencies=web",
        ),
        expect.objectContaining({
          headers: { Accept: "application/x-compress" },
          credentials: "omit",
          redirect: "error",
        }),
      );
      const git = (...args: string[]) =>
        execFileSync("git", args, {
          cwd: project,
          encoding: "utf8",
        }).trim();
      const head = git("rev-parse", "HEAD");
      expect(git("rev-list", "--count", "HEAD")).toBe("1");
      expect(git("status", "--porcelain")).toBe("");
      expect(git("show", "HEAD:pom.xml")).toBe(samplePom.trim());
      expect(git("log", "-1", "--format=%an <%ae>")).toBe(
        "Grove <grove@localhost>",
      );
      expect((await stat(join(project, "mvnw"))).mode & 0o111).toBe(0o100);
      await expect(stat(join(project, "must-not-run"))).rejects.toMatchObject({
        code: "ENOENT",
      });
      const session = await service.api.create(
        project,
        "公開用 Spring プロジェクト",
      );
      expect(session).toMatchObject({ repo: project, base: head });
      expect(await readFile(join(session.cwd, "pom.xml"), "utf8")).toBe(
        samplePom,
      );
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  },
);

it.runIf(process.platform === "linux").each([
  [
    "過大な応答",
    () => new Response("0".repeat(1024 * 1024 + 1)),
    "response is too large",
  ],
  ["空の応答", () => new Response(null, { status: 204 }), "no usable response"],
  [
    "HTTP エラー",
    () => new Response("service unavailable", { status: 503 }),
    "no usable response",
  ],
  [
    "既定の版が候補にない応答",
    () =>
      Response.json({
        ...metadata,
        javaVersion: { default: "27", values: [{ id: "21", name: "21" }] },
      }),
    "invalid catalog",
  ],
])(
  "メタデータ取得で%sを成功として返さない",
  async (_description, response, message) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response()),
    );
    await expect(
      dispatchDesktopRequest(handlers, "springInitializrOptions", []),
    ).rejects.toThrow(message);
  },
);

const starter = {
  artifactId: "demo",
  groupId: "com.example",
  bootVersion: "4.2.1",
  javaVersion: "21",
  dependencies: [],
};

async function withDestination(
  run: (
    parent: string,
    createProject: (directory?: string) => Promise<unknown>,
  ) => Promise<void>,
) {
  const parent = await realpath(
    await mkdtemp(join(tmpdir(), "grove-spring-destination-")),
  );
  try {
    await run(parent, async (directory = parent) => {
      const choice = await service.springProjects.choose(directory);
      return dispatchDesktopRequest(handlers, "createSpringProject", [
        { ...starter, parentId: choice.id },
      ]);
    });
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
}

it.runIf(process.platform === "linux")(
  "名前が同じ既存フォルダーとシンボリックリンクを保存先に使わず通信も始めない",
  async () => {
    await withDestination(async (parent, createProject) => {
      const existing = join(parent, "existing");
      await mkdir(existing);
      await writeFile(join(existing, "first.txt"), "before");
      await symlink(existing, join(parent, "demo"));
      const fetch = vi.fn();
      vi.stubGlobal("fetch", fetch);
      expect(await createProject()).toEqual({
        kind: "destination-unavailable",
      });
      expect(fetch).not.toHaveBeenCalled();
      expect(await readFile(join(existing, "first.txt"), "utf8")).toBe(
        "before",
      );
    });
  },
);

it.runIf(process.platform === "linux")(
  "応答待ちに既存 Git リポジトリが作られたら上書きせず、生成済みの初期コミットを別の場所に残す",
  async () => {
    await withDestination(async (parent, createProject) => {
      const answer = deferred<Response>();
      const captured = deferred<void>();
      const response = await springArchive(parent);
      const fetch = vi.fn(() => {
        captured.resolve();
        return answer.promise;
      });
      vi.stubGlobal("fetch", fetch);
      const creating = createProject();
      await captured.promise;
      expect(await service.api.springProjectStatus()).toEqual({
        supported: true,
        engineAvailable: true,
        status: { kind: "running" },
      });
      const another = await service.springProjects.choose(parent);
      expect(
        await dispatchDesktopRequest(handlers, "createSpringProject", [
          { ...starter, parentId: another.id },
        ]),
      ).toEqual({ kind: "busy" });
      expect(fetch).toHaveBeenCalledOnce();

      const destination = join(parent, starter.artifactId);
      await mkdir(destination);
      execFileSync("git", ["init", "-q"], { cwd: destination });
      await mkdir(join(destination, "pom.xml"));
      await writeFile(
        join(destination, "pom.xml/local-draft.txt"),
        "keep this project",
      );
      const before = await readFile(join(destination, ".git/config"), "utf8");
      answer.resolve(response);
      const outcome = (await creating) as { kind: string; path: string };
      expect(outcome).toEqual({
        kind: "publish-conflict",
        path: expect.stringContaining(".grove-spring-"),
      });
      expect(await readFile(join(destination, ".git/config"), "utf8")).toBe(
        before,
      );
      expect(
        await readFile(join(destination, "pom.xml/local-draft.txt"), "utf8"),
      ).toBe("keep this project");
      expect(
        execFileSync("git", ["show", "HEAD:pom.xml"], {
          cwd: outcome.path,
          encoding: "utf8",
        }),
      ).toBe(samplePom);
      expect(await service.api.springProjectStatus()).toEqual({
        supported: true,
        engineAvailable: true,
        status: outcome,
      });
    });
  },
);

it.runIf(process.platform === "linux")(
  "取得中に選択した親フォルダーの名前が別のフォルダーに使われてもそこへコピーしない",
  async () => {
    await withDestination(async (parent, createProject) => {
      const selected = join(parent, "selected");
      const renamed = join(parent, "renamed");
      await mkdir(selected);
      const response = await springArchive(parent);
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => {
          await rename(selected, renamed);
          await mkdir(selected);
          return response;
        }),
      );
      expect(await createProject(selected)).toEqual({
        kind: "destination-unavailable",
      });
      expect(await fsPromises.readdir(selected)).toEqual([]);
      expect(await fsPromises.readdir(renamed)).toEqual([]);
    });
  },
);

it.runIf(process.platform === "linux").each([
  [
    "ネットワーク障害",
    "download-failed",
    () => {
      throw Error("network");
    },
  ],
  [
    "アーカイブ形式以外",
    "archive-invalid",
    () => new Response("the server did not return an archive"),
  ],
  [
    "構成ファイルが欠けたアーカイブ",
    "archive-invalid",
    async (parent: string) => {
      await writeFile(join(parent, "pom.xml"), samplePom);
      return new Response(create({ cwd: parent, gzip: true }, ["pom.xml"]));
    },
  ],
  [
    "同じパスを重ねたアーカイブ",
    "archive-invalid",
    async (parent: string) => {
      await springArchive(parent);
      const files = ["pom.xml", "mvnw", "src", "pom.xml"];
      return new Response(
        create({ cwd: join(parent, "initializr-response"), gzip: true }, files),
      );
    },
  ],
  [
    "シンボリックリンクがあるアーカイブ",
    "archive-invalid",
    async (parent: string) => {
      await springArchive(parent);
      const root = join(parent, "initializr-response");
      await symlink("pom.xml", join(root, "another-pom.xml"));
      return new Response(
        create({ cwd: root, gzip: true }, [
          "pom.xml",
          "mvnw",
          "src",
          "another-pom.xml",
        ]),
      );
    },
  ],
  [
    "Git 管理ディレクトリーがあるアーカイブ",
    "archive-invalid",
    async (parent: string) => {
      await springArchive(parent);
      const root = join(parent, "initializr-response");
      await mkdir(join(root, ".git"));
      return new Response(
        create({ cwd: root, gzip: true }, ["pom.xml", "mvnw", "src", ".git"]),
      );
    },
  ],
])("%sでは作成先に何も残さない", async (_description, kind, response) => {
  await withDestination(async (parent, createProject) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response(parent)),
    );
    expect(await createProject()).toEqual({ kind });
    await expect(stat(join(parent, starter.artifactId))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
});

it.runIf(process.platform === "linux")(
  "Git が使えない場合に生成物を保持して作成先を返す",
  async () => {
    await withDestination(async (parent, createProject) => {
      const response = await springArchive(parent);
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => response),
      );
      const python = execFileSync(
        "python3",
        ["-I", "-S", "-c", "import sys; print(sys.executable)"],
        { encoding: "utf8" },
      ).trim();
      await symlink(python, join(parent, "python3"));
      vi.stubEnv("PATH", parent);
      const result = (await createProject()) as { kind: string; path: string };
      expect(result).toEqual({
        kind: "git-failed",
        path: expect.stringContaining(".grove-spring-"),
      });
      expect(await readFile(join(result.path, "pom.xml"), "utf8")).toBe(
        samplePom,
      );
      await expect(stat(join(parent, "demo"))).rejects.toMatchObject({
        code: "ENOENT",
      });
    });
  },
);

it.runIf(process.platform === "linux")(
  "大文字の POM や空の Wrapper は Maven プロジェクトとして採用しない",
  async () => {
    await withDestination(async (parent, createProject) => {
      await springArchive(parent);
      const root = join(parent, "initializr-response");
      await rename(join(root, "pom.xml"), join(root, "renamed-pom.xml"));
      await rename(join(root, "renamed-pom.xml"), join(root, "POM.XML"));
      vi.stubGlobal(
        "fetch",
        vi.fn(
          async () =>
            new Response(
              create({ cwd: root, gzip: true }, ["POM.XML", "mvnw", "src"]),
            ),
        ),
      );
      expect(await createProject()).toEqual({ kind: "archive-invalid" });
      await rename(join(root, "POM.XML"), join(root, "renamed-pom.xml"));
      await rename(join(root, "renamed-pom.xml"), join(root, "pom.xml"));
      await writeFile(join(root, "mvnw"), "");
      vi.stubGlobal(
        "fetch",
        vi.fn(
          async () =>
            new Response(
              create({ cwd: root, gzip: true }, ["pom.xml", "mvnw", "src"]),
            ),
        ),
      );
      expect(await createProject()).toEqual({ kind: "archive-invalid" });
      await expect(
        stat(join(parent, starter.artifactId)),
      ).rejects.toMatchObject({
        code: "ENOENT",
      });
    });
  },
);

it.runIf(process.platform === "linux")(
  "暗黙の親フォルダーを含めて展開パスの上限を超える応答を拒否する",
  async () => {
    await withDestination(async (parent, createProject) => {
      await springArchive(parent);
      const root = join(parent, "initializr-response");
      const deepFiles: string[] = [];
      for (let index = 0; index < 20; index += 1) {
        const directory = [
          "docs",
          String(index),
          ...Array.from({ length: 28 }, () => "chapter"),
        ].join("/");
        await mkdir(join(root, directory), { recursive: true });
        const file = join(directory, "example.txt");
        await writeFile(join(root, file), "Example");
        deepFiles.push(file);
      }
      vi.stubGlobal(
        "fetch",
        vi.fn(
          async () =>
            new Response(
              create({ cwd: root, gzip: true }, [
                "pom.xml",
                "mvnw",
                "src",
                ...deepFiles,
              ]),
            ),
        ),
      );
      expect(await createProject()).toEqual({ kind: "archive-invalid" });
      await expect(
        stat(join(parent, starter.artifactId)),
      ).rejects.toMatchObject({
        code: "ENOENT",
      });
    });
  },
);

it.runIf(process.platform === "linux")(
  "展開の書き込みが途中で失敗した場合は残ったファイルの場所を表示できる",
  async () => {
    await withDestination(async (parent, createProject) => {
      const response = await springArchive(parent);
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => response),
      );
      const real = await vi.importActual<typeof fsPromises>("node:fs/promises");
      vi.mocked(fsPromises.writeFile).mockImplementation(async (...args) => {
        if (String(args[0]).endsWith("/project/pom.xml"))
          throw Error("no space");
        return real.writeFile(...args);
      });
      const result = (await createProject()) as { kind: string; path: string };
      expect(result).toEqual({
        kind: "write-failed",
        path: expect.stringContaining(".grove-spring-"),
      });
      expect(await readFile(join(result.path, "mvnw"), "utf8")).toContain(
        "touch must-not-run",
      );
      await expect(stat(join(parent, "demo"))).rejects.toMatchObject({
        code: "ENOENT",
      });
    });
  },
);

it.runIf(process.platform === "linux")(
  "親フォルダーがファイルや消えたパスの場合は選択を確定しない",
  async () => {
    await withDestination(async (parent) => {
      const file = join(parent, "existing-file");
      await writeFile(file, "keep");
      await expect(service.springProjects.choose(file)).rejects.toThrow(
        "Choose a project parent directory.",
      );
      await expect(
        service.springProjects.choose(join(parent, "missing")),
      ).rejects.toMatchObject({ code: "ENOENT" });
    });
  },
);

it.runIf(process.platform === "linux")(
  "親フォルダーを選んだ後、作成を押す前の親の入れ替えを拒否する",
  async () => {
    await withDestination(async (parent) => {
      const selected = join(parent, "selected");
      const renamed = join(parent, "renamed");
      await mkdir(selected);
      const choice = await service.springProjects.choose(selected);
      await rename(selected, renamed);
      await mkdir(selected);
      const fetch = vi.fn();
      vi.stubGlobal("fetch", fetch);
      expect(
        await dispatchDesktopRequest(handlers, "createSpringProject", [
          { ...starter, parentId: choice.id },
        ]),
      ).toEqual({ kind: "destination-unavailable" });
      expect(fetch).not.toHaveBeenCalled();
      expect(await fsPromises.readdir(selected)).toEqual([]);
      expect(await fsPromises.readdir(renamed)).toEqual([]);
    });
  },
);

it.runIf(process.platform === "linux")(
  "大文字小文字の異なる暗黙の親名を同じディレクトリーに展開しない",
  async () => {
    await withDestination(async (parent, createProject) => {
      await springArchive(parent);
      const root = join(parent, "initializr-response");
      await mkdir(join(root, "Docs"), { recursive: true });
      await mkdir(join(root, "docs"), { recursive: true });
      await writeFile(join(root, "Docs/guide.md"), "guide");
      await writeFile(join(root, "docs/example.md"), "example");
      vi.stubGlobal(
        "fetch",
        vi.fn(
          async () =>
            new Response(
              create({ cwd: root, gzip: true }, [
                "pom.xml",
                "mvnw",
                "src",
                "Docs/guide.md",
                "docs/example.md",
              ]),
            ),
        ),
      );
      expect(await createProject()).toEqual({ kind: "archive-invalid" });
      await expect(
        stat(join(parent, starter.artifactId)),
      ).rejects.toMatchObject({
        code: "ENOENT",
      });
    });
  },
);

it.runIf(process.platform === "linux")(
  "選び直した際の古い親フォルダー指定は利用しない",
  async () => {
    await withDestination(async (parent) => {
      const previous = await service.springProjects.choose(parent);
      await service.springProjects.choose(parent);
      const fetch = vi.fn();
      vi.stubGlobal("fetch", fetch);
      expect(
        await dispatchDesktopRequest(handlers, "createSpringProject", [
          { ...starter, parentId: previous.id },
        ]),
      ).toEqual({ kind: "selection-expired" });
      expect(fetch).not.toHaveBeenCalled();
    });
  },
);

it.runIf(process.platform === "linux")(
  "Python 3 が見つからない場合はディレクトリーの公開を試せず生成依頼を始めない",
  async () => {
    await withDestination(async (parent, createProject) => {
      const fetch = vi.fn();
      vi.stubGlobal("fetch", fetch);
      vi.stubEnv("PATH", parent);
      expect(await createProject()).toEqual({
        kind: "publication-unavailable",
      });
      expect(fetch).not.toHaveBeenCalled();
      expect(await fsPromises.readdir(parent)).toEqual([]);
    });
  },
);

it.runIf(process.platform === "linux")(
  "生成依頼の後に同名の空ディレクトリーができても置き換えない",
  async () => {
    await withDestination(async (parent, createProject) => {
      const expected = join(parent, "demo");
      const response = await springArchive(parent);
      let inode: bigint | undefined;
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => {
          await mkdir(expected);
          inode = (await stat(expected, { bigint: true })).ino;
          return response;
        }),
      );
      const result = (await createProject()) as { kind: string; path: string };
      expect(result).toEqual({
        kind: "publish-conflict",
        path: expect.stringContaining(".grove-spring-"),
      });
      expect((await stat(expected, { bigint: true })).ino).toBe(inode);
      expect(await fsPromises.readdir(expected)).toEqual([]);
      expect(
        execFileSync("git", ["show", "HEAD:pom.xml"], {
          cwd: result.path,
          encoding: "utf8",
        }),
      ).toBe(samplePom);
    });
  },
);

it.runIf(process.platform === "linux")(
  "仮保存中に別の Git 管理ディレクトリーが作られた場合は初期コミットしない",
  async () => {
    await withDestination(async (parent, createProject) => {
      const response = await springArchive(parent);
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => response),
      );
      const real = await vi.importActual<typeof fsPromises>("node:fs/promises");
      vi.mocked(fsPromises.writeFile).mockImplementation(async (...args) => {
        const file = String(args[0]);
        if (file.endsWith("/project/pom.xml")) {
          const metadata = join(dirname(file), ".git");
          await mkdir(metadata);
          await real.writeFile(join(metadata, "sentinel"), "existing");
        }
        return real.writeFile(...args);
      });
      const result = (await createProject()) as { kind: string; path: string };
      expect(result).toEqual({
        kind: "git-failed",
        path: expect.stringContaining(".grove-spring-"),
      });
      expect(await fsPromises.readdir(join(result.path, ".git"))).toEqual([
        "sentinel",
      ]);
      await expect(stat(join(parent, "demo"))).rejects.toMatchObject({
        code: "ENOENT",
      });
    });
  },
);

it.runIf(process.platform === "linux")(
  "仮保存した通常ファイルがディレクトリーに変わった場合は初期コミットしない",
  async () => {
    await withDestination(async (parent, createProject) => {
      const response = await springArchive(parent);
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => response),
      );
      const real = await vi.importActual<typeof fsPromises>("node:fs/promises");
      vi.mocked(fsPromises.writeFile).mockImplementation(async (...args) => {
        const file = String(args[0]);
        if (file.endsWith("/project/pom.xml")) {
          const wrapper = join(dirname(file), "mvnw");
          await rename(wrapper, join(dirname(file), "previous-mvnw"));
          await mkdir(wrapper);
          await real.writeFile(
            join(wrapper, "local-draft"),
            "keep outside commit",
          );
        }
        return real.writeFile(...args);
      });
      const result = (await createProject()) as { kind: string; path: string };
      expect(result).toEqual({
        kind: "git-failed",
        path: expect.stringContaining(".grove-spring-"),
      });
      expect(
        await readFile(join(result.path, "mvnw/local-draft"), "utf8"),
      ).toBe("keep outside commit");
      await expect(stat(join(result.path, ".git"))).rejects.toMatchObject({
        code: "ENOENT",
      });
    });
  },
);

it.runIf(process.platform === "linux")(
  "公開が失敗しても完成済みのプロジェクトを仮保存先で使える",
  async () => {
    await withDestination(async (parent, createProject) => {
      const response = await springArchive(parent);
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => response),
      );
      vi.mocked(publisher.publishDirectory).mockResolvedValueOnce(
        "unavailable",
      );
      const result = (await createProject()) as { kind: string; path: string };
      expect(result).toEqual({
        kind: "publish-failed",
        path: expect.stringContaining(".grove-spring-"),
      });
      await expect(stat(join(parent, "demo"))).rejects.toMatchObject({
        code: "ENOENT",
      });
      expect(
        execFileSync("git", ["show", "HEAD:pom.xml"], {
          cwd: result.path,
          encoding: "utf8",
        }),
      ).toBe(samplePom);
    });
  },
);

it.runIf(process.platform === "linux")(
  "移動の子プロセスが成功を返せなくても公開先の同一性から確認する",
  async () => {
    await withDestination(async (parent, createProject) => {
      const response = await springArchive(parent);
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => response),
      );
      const real = await vi.importActual<typeof publisher>(
        "../src/platform/publishDirectory.ts",
      );
      vi.mocked(publisher.publishDirectory).mockImplementationOnce(
        async (...args) => {
          const realOutcome = await real.publishDirectory(...args);
          if (realOutcome !== "published")
            throw Error("Fixture publication failed.");
          return "unavailable";
        },
      );
      const path = join(parent, "demo");
      expect(await createProject()).toEqual({ kind: "created", path });
      expect(await readFile(join(path, "pom.xml"), "utf8")).toBe(samplePom);
    });
  },
);

it.runIf(process.platform === "linux")(
  "仮保存先と指定先の両方で公開結果を確かめられない場合は再生成を促さない",
  async () => {
    await withDestination(async (parent, createProject) => {
      const response = await springArchive(parent);
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => response),
      );
      vi.mocked(publisher.publishDirectory).mockImplementationOnce(
        async (sourceFd, _targetFd, source) => {
          await rename(
            join(`/proc/self/fd/${sourceFd}`, source),
            join(parent, "moved"),
          );
          return "unavailable";
        },
      );
      expect(await createProject()).toEqual({
        kind: "publish-uncertain",
        path: join(parent, "demo"),
      });
      expect(await readFile(join(parent, "moved/pom.xml"), "utf8")).toBe(
        samplePom,
      );
    });
  },
);

it.runIf(process.platform === "linux")(
  "別の操作が仮保存先に書いたファイルを初期コミットに含めない",
  async () => {
    await withDestination(async (parent, createProject) => {
      const response = await springArchive(parent);
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => response),
      );
      const real = await vi.importActual<typeof fsPromises>("node:fs/promises");
      vi.mocked(fsPromises.writeFile).mockImplementation(async (...args) => {
        const file = String(args[0]);
        if (file.endsWith("/project/pom.xml"))
          await real.writeFile(
            join(dirname(file), "local-draft.txt"),
            "not an archive entry",
          );
        return real.writeFile(...args);
      });
      const path = join(parent, "demo");
      expect(await createProject()).toEqual({ kind: "created", path });
      expect(
        execFileSync("git", ["status", "--porcelain"], {
          cwd: path,
          encoding: "utf8",
        }).trim(),
      ).toBe("?? local-draft.txt");
    });
  },
);

it
  .runIf(process.platform === "linux")
  .each(["権限の変更", "同名フォルダーへの差し替え"] as const)(
  "仮保存フォルダーへの%sを確認したら取得も削除も始めない",
  async (which) => {
    await withDestination(async (parent, createProject) => {
      const fetch = vi.fn();
      vi.stubGlobal("fetch", fetch);
      const real = await vi.importActual<typeof fsPromises>("node:fs/promises");
      let hidden = "";
      const moved = join(parent, "moved");
      vi.mocked(fsPromises.open).mockImplementation(async (...args) => {
        const fd = await real.open(...args);
        const name = basename(String(args[0]));
        if (!name.startsWith(".grove-spring-")) return fd;
        hidden = join(parent, name);
        if (which === "権限の変更") await chmod(hidden, 0o750);
        else {
          await rename(hidden, moved);
          await mkdir(hidden, { mode: 0o700 });
        }
        return fd;
      });
      expect(await createProject()).toEqual({
        kind: "destination-unavailable",
      });
      expect(fetch).not.toHaveBeenCalled();
      expect(await fsPromises.readdir(hidden)).toEqual([]);
      expect((await stat(hidden)).mode & 0o077).toBe(
        which === "権限の変更" ? 0o050 : 0,
      );
    });
  },
);

it.runIf(process.platform === "linux")(
  "他のアカウントに書き込み権限がある親では公開後も仮保存名の削除を試みない",
  async () => {
    await withDestination(async (parent, createProject) => {
      await chmod(parent, 0o770);
      const response = await springArchive(parent);
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => response),
      );
      expect(await createProject()).toEqual({
        kind: "created",
        path: join(parent, "demo"),
      });
      const stage = (await fsPromises.readdir(parent)).filter((name) =>
        name.startsWith(".grove-spring-"),
      );
      expect(stage).toHaveLength(1);
      expect(await fsPromises.readdir(join(parent, stage[0]!))).toEqual([]);
      expect(await readFile(join(parent, "demo/pom.xml"), "utf8")).toBe(
        samplePom,
      );
    });
  },
);

it.runIf(process.platform === "linux")(
  "取得中に仮保存フォルダーが他アカウントから使える状態になった場合は展開しない",
  async () => {
    await withDestination(async (parent, createProject) => {
      const response = await springArchive(parent);
      let staging = "";
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => {
          const name = (await fsPromises.readdir(parent)).find((file) =>
            file.startsWith(".grove-spring-"),
          );
          if (!name) throw Error("Expected a staged project folder.");
          staging = join(parent, name);
          await chmod(staging, 0o770);
          return response;
        }),
      );
      expect(await createProject()).toEqual({
        kind: "destination-unavailable",
      });
      expect(await fsPromises.readdir(staging)).toEqual([]);
      await expect(stat(join(parent, "demo"))).rejects.toMatchObject({
        code: "ENOENT",
      });
    });
  },
);

it("ディレクトリーの公開は親からの単一パス要素だけを受け付ける", async () => {
  await expect(
    publisher.publishDirectory(0, 0, "project", "../other"),
  ).resolves.toBe("unavailable");
  await expect(
    publisher.publishDirectory(0, 0, "/project", "new-project"),
  ).resolves.toBe("unavailable");
});

it.runIf(process.platform === "linux").each(["生成前", "取得中"] as const)(
  "%sに選択先が移動し元の名前が消えた場合は新しい保存先を作らない",
  async (when) => {
    await withDestination(async (parent) => {
      const selected = join(parent, "selected");
      const moved = join(parent, "moved");
      await mkdir(selected);
      const choice = await service.springProjects.choose(selected);
      const response = await springArchive(parent);
      if (when === "生成前") await rename(selected, moved);
      const fetch = vi.fn(async () => {
        await rename(selected, moved);
        return response;
      });
      vi.stubGlobal("fetch", fetch);
      expect(
        await dispatchDesktopRequest(handlers, "createSpringProject", [
          { ...starter, parentId: choice.id },
        ]),
      ).toEqual({ kind: "destination-unavailable" });
      expect(fetch).toHaveBeenCalledTimes(when === "生成前" ? 0 : 1);
      await expect(stat(selected)).rejects.toMatchObject({ code: "ENOENT" });
      expect(await fsPromises.readdir(moved)).toEqual([]);
    });
  },
);
