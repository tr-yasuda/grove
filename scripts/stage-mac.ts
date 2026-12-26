import { execFileSync } from "node:child_process";
import {
  accessSync,
  constants,
  copyFileSync,
  mkdirSync,
  renameSync,
  rmdirSync,
} from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { logger } from "../src/platform/logger.ts";

if (process.platform !== "darwin" || process.env.ELECTRON_OVERRIDE_DIST_PATH)
  throw Error("macOS で pnpm の Electron を使用してください。");
process.chdir(resolve(import.meta.dirname, ".."));
const require = createRequire(import.meta.url);
const electron: string = require("electron");
const bundle = "release/Grove.app";
const contents = join(bundle, "Contents");
const resources = join(contents, "Resources");
const plist = join(contents, "Info.plist");

mkdirSync("release", { recursive: true });
mkdirSync(bundle);
const runtime = resolve(electron, "../../..");
execFileSync("/usr/bin/ditto", [runtime, bundle]);
for (const file of ["LICENSE", "LICENSES.chromium.html"])
  copyFileSync(resolve(runtime, "..", file), join(resources, file));
execFileSync(process.execPath, ["scripts/stage-linux.ts", "--app-only"]);
const staged = "release/app-only";
renameSync(join(staged, "resources/app"), join(resources, "app"));
for (const file of ["LICENSE.grove", "notices"])
  renameSync(join(staged, file), join(resources, file));
rmdirSync(join(staged, "resources"));
rmdirSync(staged);

const binding = join(resources, "app/node_modules/node-pty/build/Release");
accessSync(join(binding, "spawn-helper"), constants.X_OK);
accessSync(join(binding, "pty.node"), constants.R_OK);
for (const [key, value] of Object.entries({
  CFBundleIdentifier: "com.github.tr-yasuda.grove",
  CFBundleName: "Grove",
  CFBundleDisplayName: "Grove",
  CFBundleShortVersionString: require("../package.json").version,
})) {
  execFileSync("/usr/bin/plutil", ["-replace", key, "-string", value, plist]);
}
execFileSync("/usr/bin/codesign", ["--force", "--deep", "--sign", "-", bundle]);
execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", bundle]);
logger.info(bundle);
