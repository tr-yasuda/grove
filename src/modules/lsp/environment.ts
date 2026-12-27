import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

export function languageServerEnvironment(cwd: string, language: string) {
  const env: NodeJS.ProcessEnv = { PWD: cwd };
  for (const name of [
    "PATH",
    "HOME",
    "USER",
    "USERPROFILE",
    "TMPDIR",
    "TEMP",
    "TMP",
    "SystemRoot",
    "LANG",
    "LC_ALL",
    "GOCACHE",
    "GOMODCACHE",
    "GOROOT",
    "GOPATH",
  ])
    if (process.env[name] !== undefined) env[name] = process.env[name];
  if (language !== "go") return { env, dispose: () => {} };

  const profile = mkdtempSync(join(tmpdir(), "grove-gopls-"));
  const dispose = () => rmSync(profile, { force: true, recursive: true });
  try {
    const config =
      process.platform === "darwin"
        ? join(profile, "Library", "Application Support")
        : process.platform === "win32"
          ? join(profile, "AppData", "Roaming")
          : profile;
    const telemetry = join(config, "go", "telemetry");
    mkdirSync(telemetry, { recursive: true });
    writeFileSync(join(telemetry, "mode"), "off\n");
    const cacheRoot =
      process.platform === "darwin"
        ? join(homedir(), "Library", "Caches")
        : process.platform === "win32"
          ? process.env.LOCALAPPDATA
          : process.env.XDG_CACHE_HOME || join(homedir(), ".cache");
    Object.assign(env, {
      XDG_CONFIG_HOME: config,
      ...(process.platform === "darwin" ? { HOME: profile } : {}),
      ...(process.platform === "win32"
        ? { APPDATA: config, LOCALAPPDATA: cacheRoot }
        : {}),
      GOPATH: env.GOPATH || join(homedir(), "go"),
      ...(cacheRoot
        ? { GOCACHE: env.GOCACHE || join(cacheRoot, "go-build") }
        : {}),
      GOENV: "off",
      GOPROXY: "off",
      GOSUMDB: "off",
      GOTOOLCHAIN: "local",
      GOVCS: "*:off",
    });
    return { env, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
