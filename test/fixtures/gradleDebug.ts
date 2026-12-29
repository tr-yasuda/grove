import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { javaRunJdkAvailable } from "./javaRun.ts";

const exec = promisify(execFile);
export const gradle = process.env.GROVE_TEST_GRADLE;
export const gradleDebugAvailable =
  process.platform === "linux" && !!gradle && javaRunJdkAvailable();
export const debugReport =
  "app/build/test-results/test/TEST-example.AmountTest.xml";
export const debugSource = "app/src/test/java/example/AmountTest.java";
export const defaultPackageReport =
  "app/build/test-results/test/TEST-AmountTest.xml";
export const debugLine = 12;
export const debugJavaSource = `package example;
import org.junit.Test;
import static org.junit.Assert.assertEquals;
public class AmountTest {
    @Test public void rejectsNegativeAmount() throws Exception {
        System.out.println("SELECTED TEST");
        java.nio.file.Files.writeString(java.nio.file.Path.of("grove-debug-worker.pid"), Long.toString(ProcessHandle.current().pid()));
        int amount = -7;
        int[] samples = {amount, 19};
        var stages = java.util.List.of("before", "active", "after");
        try {
            assertEquals(0, amount);
        } finally {
            var hold = java.nio.file.Path.of("grove-debug-resume.hold");
            long deadline = System.nanoTime() + 15_000_000_000L;
            while (java.nio.file.Files.exists(hold) && System.nanoTime() < deadline) Thread.sleep(20);
        }
    }
    @Test public void anotherMethod() {
        System.out.println("OTHER METHOD");
    }
}
`;

export async function writeGradleDebugFixture(repo: string) {
  assert(gradle);
  const lib = join(dirname(dirname(gradle)), "lib");
  const jars = ["junit-4.13.2.jar", "hamcrest-core-1.3.jar"].map((file) =>
    join(lib, file),
  );
  await mkdir(dirname(join(repo, debugSource)), { recursive: true });
  await mkdir(join(repo, "other", "src/test/java/example"), {
    recursive: true,
  });
  await writeFile(
    join(repo, "settings.gradle"),
    "rootProject.name = 'fixture'\ninclude 'app', 'other'\n",
  );
  await writeFile(
    join(repo, "build.gradle"),
    `
subprojects {
    apply plugin: 'java'
    dependencies {
        testImplementation files(${jars.map((jar) => JSON.stringify(jar)).join(", ")})
    }
}
`,
  );
  await writeFile(join(repo, "app/build.gradle"), "");
  await writeFile(join(repo, "other/build.gradle"), "");
  await writeFile(
    join(repo, "other/src/test/java/example/AmountTest.java"),
    debugJavaSource.replaceAll("SELECTED TEST", "OTHER PROJECT"),
  );
  await writeFile(
    join(repo, debugSource),
    debugJavaSource.replace("SELECTED TEST", "PACKAGED TEST"),
  );
  await mkdir(join(repo, "app/src/test/java/Example"), { recursive: true });
  await writeFile(
    join(repo, "app/src/test/java/Example/AmountTest.java"),
    debugJavaSource
      .replace("package example;", "package Example;")
      .replace("SELECTED TEST", "UPPERCASE PACKAGE TEST"),
  );
  await writeFile(
    join(repo, "app/src/test/java/AmountTest.java"),
    debugJavaSource.replace("package example;", ""),
  );
  await writeFile(
    join(repo, ".gitignore"),
    "grove-debug-worker.pid\ngrove-debug-resume.hold\n",
  );
}

export async function produceGradleReport(cwd: string) {
  assert(gradle);
  await assert.rejects(
    exec(
      gradle,
      [
        "--offline",
        "--no-daemon",
        "--console=plain",
        "--max-workers=1",
        ":app:test",
      ],
      { cwd, timeout: 45_000 },
    ),
    (failure: unknown) => {
      assert(
        failure instanceof Error && "code" in failure && "stderr" in failure,
      );
      assert.equal(failure.code, 1);
      assert.match(String(failure.stderr), /There were failing tests/);
      return true;
    },
  );
}
