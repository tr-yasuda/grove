import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { javaRuntime } from "../src/modules/java/runTarget.ts";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { fileTextVersion } from "../src/modules/editor/location.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const path = "src/Product.java";
const saved =
  "import lombok.Getter;\n@Getter public class Product { private int saved; }\n";
const working =
  "import lombok.Getter;\n@Getter public class Product { private int quantity; }\n";

it.skipIf(!process.env.GROVE_LOMBOK_JAR || !javaRuntime(["jdk.compiler"]))(
  "未保存の Java と親の lombok.config を公式 Lombok で展開して比較する",
  { timeout: 15_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "grove-lombok-test-"));
    const repository = join(directory, "repository");
    vi.stubEnv("ADE_WORKTREES", join(directory, "worktrees"));
    const service = new Service(":memory:", () => {});
    try {
      await mkdir(join(repository, "src"), { recursive: true });
      await writeFile(join(repository, path), saved);
      await writeFile(
        join(repository, "lombok.config"),
        "config.stopBubbling = true\nlombok.accessors.fluent = true\n",
      );
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repository });
      git("init", "-q");
      git("add", ".");
      git(...testGitIdentity, "commit", "-qm", "Initial");
      const session = await service.create(repository, "Lombok");
      const result = await dispatchDesktopRequest(
        {
          ...service.api,
          choose: async () => undefined,
          terminal: async () => {},
          terminalDrained: () => {},
          input: () => {},
          flushDraftStorage: () => {},
          reloadRenderer: async () => {},
          setDialogLanguage: () => {},
          pluginCatalog: async () => "[]",
        },
        "lombokSource",
        [
          session.id,
          path,
          crypto.randomUUID(),
          working,
          fileTextVersion(saved),
        ],
      );
      expect(result).toEqual({
        kind: "expanded",
        lombokVersion: "1.18.48",
        javaVersion: expect.stringMatching(/^\d+/),
        before: working,
        after: expect.stringMatching(
          /public int quantity\(\)\s*\{\s*return this\.quantity;/,
        ),
      });
      expect(await service.api.read(session.id, path)).toBe(saved);
    } finally {
      await service.shutdown();
      service.store.db.close();
      vi.unstubAllEnvs();
      await rm(directory, { force: true, recursive: true });
    }
  },
);
