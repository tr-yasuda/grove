import {
  access,
  mkdir,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { createQuarkusHome, removeQuarkusHome } from "./home.ts";

vi.mock("node:fs/promises", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...original,
    readdir: vi.fn(original.readdir),
    rm: vi.fn(original.rm),
  };
});

test.skipIf(process.platform !== "linux")(
  "片付け開始後に一時ホームが差し替わっても置換先を削除しない",
  async () => {
    const home = await createQuarkusHome();
    const original = home.path + "-moved";
    const release = deferred<void>();
    const actual =
      await vi.importActual<typeof import("node:fs/promises")>(
        "node:fs/promises",
      );
    const listHome = vi.mocked<(path: string) => Promise<string[]>>(readdir);
    let inspecting = false;
    listHome.mockImplementationOnce(async (path) => {
      inspecting = true;
      await release.promise;
      return actual.readdir(path);
    });
    const removeHome = vi.mocked(rm);
    removeHome.mockImplementationOnce(async (path, options) => {
      inspecting = true;
      await release.promise;
      return actual.rm(path, options);
    });
    let disposal: Promise<boolean> | undefined;
    try {
      await writeFile(join(home.path, "original"), "fixture");
      disposal = removeQuarkusHome(home);
      await vi.waitFor(() => expect(inspecting).toBe(true));
      await rename(home.path, original);
      await mkdir(home.path);
      const replacement = join(home.path, "preserve");
      await writeFile(replacement, "fixture");
      release.resolve();
      await expect(disposal).resolves.toBe(false);
      await access(replacement);
    } finally {
      release.resolve();
      await disposal;
      listHome.mockReset();
      await rm(home.path, { recursive: true, force: true });
      await rm(original, { recursive: true, force: true });
    }
  },
);
