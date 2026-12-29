import {
  access,
  lstat,
  mkdir,
  mkdtemp,
  open,
  opendir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { quarkusPom } from "../../../test/fixtures/quarkusProject.ts";
import { quarkusDevTarget } from "./target.ts";

vi.mock("node:fs/promises", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...original,
    access: vi.fn(original.access),
    lstat: vi.fn(original.lstat),
    open: vi.fn(original.open),
    opendir: vi.fn(original.opendir),
    realpath: vi.fn(original.realpath),
  };
});

test.skipIf(process.platform !== "linux")(
  "設定を検査している途中で POM が差し替われば確認を拒否する",
  async () => {
    const cwd = await realpath(
      await mkdtemp(join(tmpdir(), "grove-quarkus-target-")),
    );
    const entered = deferred<void>();
    const release = deferred<void>();
    const actual =
      await vi.importActual<typeof import("node:fs/promises")>(
        "node:fs/promises",
      );
    const openMavenDirectory = vi.mocked(opendir);
    openMavenDirectory.mockImplementationOnce(async (path, options) => {
      entered.resolve();
      await release.promise;
      return actual.opendir(path, options);
    });
    try {
      const pom = join(cwd, "pom.xml");
      await writeFile(pom, quarkusPom());
      await mkdir(join(cwd, ".mvn"));
      await writeFile(join(cwd, "mvnw"), "#!/bin/sh\nexit 0\n", {
        mode: 0o755,
      });
      const preparation = quarkusDevTarget(cwd);
      await entered.promise;
      await writeFile(
        pom,
        quarkusPom() + "<!-- changed during inspection -->\n",
      );
      release.resolve();
      await expect(
        preparation.then(
          () => "ready",
          (error) => error.kind,
        ),
      ).resolves.toBe("changed");
    } finally {
      release.resolve();
      openMavenDirectory.mockReset();
      await rm(cwd, { recursive: true, force: true });
    }
  },
);

async function withMavenProject(testProject: (cwd: string) => Promise<void>) {
  const scratch = await realpath(
    await mkdtemp(join(tmpdir(), "grove-quarkus-input-")),
  );
  const cwd = join(scratch, "worktree");
  try {
    await mkdir(cwd);
    await writeFile(join(cwd, "pom.xml"), quarkusPom());
    await writeFile(join(cwd, "mvnw"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    await testProject(cwd);
  } finally {
    vi.resetAllMocks();
    await rm(scratch, { recursive: true, force: true });
  }
}

const actualFs = () =>
  vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");

async function approvalKind(cwd: string) {
  return quarkusDevTarget(cwd).then(
    () => "ready",
    (error) => error.kind,
  );
}

test.skipIf(process.platform !== "linux")(
  "Quarkus プラグインのグループの指定または参照先がない POM を拒否する",
  async () =>
    withMavenProject(async (cwd) => {
      const rootPom = quarkusPom();
      const pom = join(cwd, "pom.xml");
      await writeFile(
        pom,
        rootPom.replaceAll(
          "<groupId>${quarkus.platform.group-id}</groupId>",
          "",
        ),
      );
      expect(await approvalKind(cwd)).toBe("pom");
      await writeFile(
        pom,
        rootPom.replace(
          "<quarkus.platform.group-id>io.quarkus.platform</quarkus.platform.group-id>",
          "",
        ),
      );
      expect(await approvalKind(cwd)).toBe("pom");
      await writeFile(pom, rootPom);
      expect(await quarkusDevTarget(cwd)).toMatchObject({
        launcher: { executable: join(cwd, "mvnw") },
        inputs: [{ path: "pom.xml" }, { path: "mvnw" }],
      });
    }),
);

test.skipIf(process.platform !== "linux")(
  "読み終えた POM のパスが別のファイルに置き換わったら確認を拒否する",
  async () =>
    withMavenProject(async (cwd) => {
      const actual = await actualFs();
      const pom = join(cwd, "pom.xml");
      const replacement = join(cwd, "next.xml");
      await writeFile(replacement, quarkusPom() + "<!-- new saved version -->");
      vi.mocked(open).mockImplementationOnce(async (path, flags, mode) => {
        const handle = await actual.open(path, flags, mode);
        const close = handle.close.bind(handle);
        handle.close = async () => {
          await close();
          await rename(replacement, pom);
        };
        return handle;
      });
      expect(await approvalKind(cwd)).toBe("pom");
      expect(await approvalKind(cwd)).toBe("ready");
    }),
);

test.skipIf(process.platform !== "linux")(
  "収集上限を超える Maven 設定の一部だけを確認結果に採用しない",
  async () =>
    withMavenProject(async (cwd) => {
      const directory = join(cwd, ".mvn");
      await mkdir(directory);
      const settings = Array.from({ length: 150 }, (_, index) =>
        join(directory, `config-${index}.txt`),
      );
      await Promise.all(settings.map((path) => writeFile(path, "")));
      expect(await approvalKind(cwd)).toBe("inputs");
      await Promise.all(settings.slice(1).map((path) => rm(path)));
      expect(await approvalKind(cwd)).toBe("ready");
    }),
);

test.skipIf(process.platform !== "linux")(
  "確認中に外部ディレクトリーへのリンクに置き換わった .mvn を拒否する",
  async () =>
    withMavenProject(async (cwd) => {
      const actual = await actualFs();
      const directory = join(cwd, ".mvn");
      await mkdir(directory);
      const outside = join(cwd, "..", "other-settings");
      await mkdir(outside);
      await writeFile(join(outside, "maven.config"), "--offline\n");
      vi.mocked(realpath).mockImplementation(async (path) => {
        if (path === directory) {
          await rename(directory, join(cwd, ".mvn-original"));
          await symlink(outside, directory, "dir");
        }
        return actual.realpath(path);
      });
      expect(await approvalKind(cwd)).toBe("inputs");
      expect(opendir).not.toHaveBeenCalled();
    }),
);

test.skipIf(process.platform !== "linux")(
  "一覧を読み始めたあとに追加された Maven 設定を再確認できる",
  async () =>
    withMavenProject(async (cwd) => {
      const actual = await actualFs();
      const directory = join(cwd, ".mvn");
      await mkdir(directory);
      const config = join(directory, "maven.config");
      vi.mocked(opendir).mockImplementationOnce(async (path, options) => {
        const entries = await actual.opendir(path, options);
        await writeFile(config, "--offline\n");
        return entries;
      });
      expect(await approvalKind(cwd)).toBe("inputs");
      const target = await quarkusDevTarget(cwd);
      expect(target.inputs.map(({ path }) => path)).toContain(
        ".mvn/maven.config",
      );
    }),
);

test.skipIf(process.platform !== "linux")(
  "列挙後に消えた Maven 設定を確認対象から黙って外さない",
  async () =>
    withMavenProject(async (cwd) => {
      const actual = await actualFs();
      const directory = join(cwd, ".mvn");
      await mkdir(directory);
      const config = join(directory, "maven.config");
      await writeFile(config, "--offline\n");
      vi.mocked(lstat).mockImplementation(async (path, options) => {
        if (path === config) await rm(config);
        return actual.lstat(path, options);
      });
      expect(await approvalKind(cwd)).toBe("inputs");
      expect(await approvalKind(cwd)).toBe("ready");
    }),
);

test.skipIf(process.platform !== "linux")(
  "起動ファイルの検査後に .mvn が作られたら元の確認を発行しない",
  async () =>
    withMavenProject(async (cwd) => {
      const actual = await actualFs();
      const directory = join(cwd, ".mvn");
      vi.mocked(access).mockImplementationOnce(async (path, mode) => {
        await actual.access(path, mode);
        await mkdir(directory);
        await writeFile(join(directory, "maven.config"), "--offline\n");
      });
      expect(await approvalKind(cwd)).toBe("changed");
      const target = await quarkusDevTarget(cwd);
      expect(target.inputs.map(({ path }) => path)).toContain(
        ".mvn/maven.config",
      );
    }),
);
