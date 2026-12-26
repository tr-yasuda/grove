import { execFileSync } from "node:child_process";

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
  try {
    for (const module of ["jdk.compiler", "jdk.jdi"]) {
      execFileSync("java", ["--describe-module", module], { stdio: "ignore" });
    }
    return true;
  } catch {
    return false;
  }
}
