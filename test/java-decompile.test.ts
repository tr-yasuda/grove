import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const vineflower = process.env.GROVE_TEST_VINEFLOWER_JAR;
const javaModules = spawnSync("java", ["--list-modules"], {
  encoding: "utf8",
  timeout: 3_000,
});
const jdkPresent =
  Number(/^jdk\.compiler@(\d+)/m.exec(javaModules.stdout ?? "")?.[1]) >= 17 &&
  /^jdk\.jdeps@/m.test(javaModules.stdout ?? "");

test(
  "セッションのクラスを Java に復元しても静的初期化と作業ツリーの変更が起きない",
  { skip: !vineflower, timeout: 30_000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), "grove-java-decompile-"));
    vi.stubEnv("ADE_WORKTREES", join(root, "trees"));
    vi.stubEnv("GROVE_VINEFLOWER_JAR", vineflower);
    const repository = join(root, "repo");
    await mkdir(repository);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    const service = new Service(join(root, "profile.sqlite"), () => {});
    try {
      const marker = join(root, "initialized");
      const file = "Sample.class";
      const source = join(root, "Sample.java");
      await writeFile(
        source,
        `
        class Sample {
          static { try { java.nio.file.Files.createFile(java.nio.file.Path.of(${JSON.stringify(marker)})); }
            catch (java.io.IOException e) { throw new java.io.UncheckedIOException(e); } }
          private int value() { return 42; }
        }
      `,
      );
      execFileSync("javac", ["-proc:none", "-d", repository, source]);
      const before = await readFile(join(repository, file));
      git("init", "-q");
      git("add", file);
      git(...testGitIdentity, "commit", "-qm", "Compiled fixture");
      const session = await service.api.create(repository, "バイナリーを読む");
      const bytecode = await service.api.javaBinaryView(session.id, file, {
        mode: "bytecode",
      });
      assert(bytecode.mode === "bytecode");
      const result = await service.api.javaBinaryView(session.id, file, {
        mode: "source",
        classVersion: bytecode.binaryVersion,
      });
      expect(result).toMatchObject({
        mode: "source",
        text: expect.stringMatching(/private int value\(\)\s*\{\s*return 42;/),
      });
      await assert.rejects(access(marker), { code: "ENOENT" });
      assert.deepEqual(await readFile(join(session.cwd, file)), before);
      await writeFile(
        source,
        "class Sample { private int value(){ return 43; } }",
      );
      execFileSync("javac", ["-proc:none", "-d", session.cwd, source]);
      await expect(
        service.api.javaBinaryView(session.id, file, {
          mode: "source",
          classVersion: bytecode.binaryVersion,
        }),
      ).rejects.toThrow(/changed/u);
    } finally {
      await service.shutdown();
      await rm(root, { recursive: true, force: true });
      vi.unstubAllEnvs();
    }
  },
);

test(
  "JAR の通常版とバージョン別エントリーを実パスで選び内部クラスも読める",
  { skip: !jdkPresent, timeout: 30_000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), "grove-java-jar-"));
    vi.stubEnv("ADE_WORKTREES", join(root, "trees"));
    vi.stubEnv("GROVE_VINEFLOWER_JAR", vineflower);
    const repository = join(root, "repo");
    await mkdir(repository);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    const service = new Service(join(root, "profile.sqlite"), () => {});
    try {
      const base = join(root, "base");
      const release = join(root, "released");
      const source = join(root, "Sample.java");
      await writeFile(
        source,
        "public class Sample { public int value(){ return 17; } }",
      );
      execFileSync("javac", [
        "--release",
        "17",
        "-proc:none",
        "-d",
        base,
        source,
      ]);
      await writeFile(
        source,
        "public class Sample { public int value(){ return 21; } class Nested { int child(){ return 7; } } }",
      );
      execFileSync("javac", [
        "--release",
        "17",
        "-proc:none",
        "-d",
        release,
        source,
      ]);
      const unrelated = join(root, "Sample$Helper.java");
      await writeFile(
        unrelated,
        "class Sample$Helper { int unrelated(){ return 55; } }",
      );
      execFileSync("javac", [
        "--release",
        "17",
        "-proc:none",
        "-d",
        release,
        unrelated,
      ]);
      const file = "library.jar";
      execFileSync("jar", [
        "--create",
        "--file",
        join(repository, file),
        "-C",
        base,
        ".",
        "--release",
        "21",
        "-C",
        release,
        ".",
      ]);
      git("init", "-q");
      git("add", file);
      git(...testGitIdentity, "commit", "-qm", "Archive fixture");
      const session = await service.api.create(repository, "JAR を読む");
      const index = await service.api.javaBinaryView(session.id, file, {
        mode: "entries",
      });
      assert(index.mode === "entries");
      assert.deepEqual(index.entries, [
        { path: "META-INF/versions/21/Sample$Helper.class", release: 21 },
        { path: "META-INF/versions/21/Sample$Nested.class", release: 21 },
        { path: "META-INF/versions/21/Sample.class", release: 21 },
        { path: "Sample.class", release: null },
      ]);
      const selected = {
        archive: {
          entry: "META-INF/versions/21/Sample.class",
          archiveVersion: index.archiveVersion,
        },
      };
      if (vineflower) {
        const result = await service.api.javaBinaryView(session.id, file, {
          ...selected,
          mode: "source",
        });
        assert(result.mode === "source");
        assert.match(result.text, /return 21;/);
        assert.match(result.text, /class Nested\b/);
        assert.match(result.text, /return 7;/);
        assert.doesNotMatch(result.text, /return 17;|unrelated|return 55;/);
      }
      const bytecode = await service.api.javaBinaryView(session.id, file, {
        ...selected,
        mode: "bytecode",
      });
      assert(bytecode.mode === "bytecode");
      assert.match(bytecode.text, /bipush\s+21/);
      await writeFile(
        source,
        "public class Sample { public int value(){ return 22; } }",
      );
      execFileSync("javac", [
        "--release",
        "17",
        "-proc:none",
        "-d",
        release,
        source,
      ]);
      execFileSync("jar", [
        "--create",
        "--file",
        join(session.cwd, file),
        "-C",
        base,
        ".",
        "--release",
        "21",
        "-C",
        release,
        ".",
      ]);
      await expect(
        service.api.javaBinaryView(session.id, file, {
          ...selected,
          mode: "bytecode",
        }),
      ).rejects.toThrow(/changed/i);
      await writeFile(join(session.cwd, file), "not a JAR");
      await expect(
        service.api.javaBinaryView(session.id, file, { mode: "entries" }),
      ).rejects.toThrow(/invalid/u);
    } finally {
      await service.shutdown();
      await rm(root, { recursive: true, force: true });
      vi.unstubAllEnvs();
    }
  },
);

test("公開版と一致しない Vineflower と作業ツリー外へのリンクを実行前に拒否する", async () => {
  const root = await mkdtemp(join(tmpdir(), "grove-java-invalid-"));
  const repository = join(root, "repo");
  await mkdir(repository);
  const invalidTool = join(root, "vineflower.jar");
  vi.stubEnv("ADE_WORKTREES", join(root, "trees"));
  vi.stubEnv("GROVE_VINEFLOWER_JAR", invalidTool);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  const service = new Service(join(root, "profile.sqlite"), () => {});
  try {
    await writeFile(invalidTool, Buffer.alloc(1_633_863));
    const classBytes = Buffer.from("cafebabe", "hex");
    const classVersion = createHash("sha256").update(classBytes).digest("hex");
    await writeFile(join(repository, "Fixture.class"), classBytes);
    git("init", "-q");
    git("add", "-f", "Fixture.class");
    git(...testGitIdentity, "commit", "-qm", "Java fixture");
    const session = await service.api.create(
      repository,
      "壊れたツールを拒否する",
    );
    await expect(
      service.api.javaBinaryView(session.id, "Fixture.class", {
        classVersion,
        mode: "source",
      }),
    ).rejects.toThrow(/does not match/u);
    await expect(
      service.api.javaBinaryView(session.id, "../Fixture.class", {
        classVersion,
        mode: "source",
      }),
    ).rejects.toThrow(/相対パス/u);
    await symlink(
      join(repository, "Fixture.class"),
      join(session.cwd, "Link.class"),
    );
    await expect(
      service.api.javaBinaryView(session.id, "Link.class", {
        classVersion,
        mode: "source",
      }),
    ).rejects.toThrow(/リンク/u);
    vi.stubEnv("GROVE_VINEFLOWER_JAR", undefined);
    await expect(
      service.api.javaBinaryView(session.id, "Fixture.class", {
        classVersion,
        mode: "source",
      }),
    ).rejects.toThrow(/GROVE_VINEFLOWER_JAR/u);
    assert.deepEqual(
      await readFile(join(session.cwd, "Fixture.class")),
      classBytes,
    );
  } finally {
    await service.shutdown();
    await rm(root, { recursive: true, force: true });
    vi.unstubAllEnvs();
  }
});
