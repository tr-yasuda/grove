import { execFileSync } from "node:child_process";

export function jdkCompilerAvailable() {
  try {
    const module = execFileSync("java", ["--describe-module", "jdk.compiler"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const version = /^jdk\.compiler@(\d+)/.exec(module)?.[1];
    return version !== undefined && Number(version) >= 17;
  } catch {
    return false;
  }
}
