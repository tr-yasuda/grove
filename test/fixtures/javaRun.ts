import { spawnSync } from "node:child_process";
import {
  javaEnvironment,
  javaRuntime,
} from "../../src/modules/java/runTarget.ts";

export const javaRunPath = "src/example/Example.java";
export const javaDebugSource = `package example;
import java.nio.file.Files;
import java.nio.file.Path;
public class Example {
  public static void main(String[] args) throws Exception {
    int input = 7;
    int result = calculate(input);
    Files.writeString(Path.of("observed.txt"), Integer.toString(result));
    System.out.println(result + ":" + String.join("|", args));
  }
  static int calculate(int value) {
    int doubled = value * 2;
    int total = doubled + 1;
    return total;
  }
}
`;

export function javaRunJdkAvailable() {
  if (process.platform !== "linux" && process.platform !== "darwin")
    return false;
  const runtime = javaRuntime();
  const available =
    !!runtime &&
    ["jdk.compiler", "jdk.jdi"].every(
      (module) =>
        spawnSync(runtime.executable, ["--describe-module", module], {
          env: javaEnvironment(),
          stdio: "ignore",
        }).status === 0,
    );
  if (!available && process.env.GITHUB_ACTIONS === "true")
    throw Error(
      "Java の試験に必要な JDK 17 以降のコンパイラーと JDI を Grove の起動環境で利用できません。",
    );
  return available;
}
