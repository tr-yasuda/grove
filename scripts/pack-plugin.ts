import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { Script } from "node:vm";
import {
  manifest,
  isBundled,
  MAX_PACKAGE_BYTES,
} from "../ui/features/plugins/sdk/manifest.ts";

const [metadata, entry] = process.argv.slice(2);
if (!metadata || !entry)
  throw Error("manifest.json と拡張のソースを指定してください。");
const source = readFileSync(entry, "utf8");
const fields: unknown = JSON.parse(readFileSync(metadata, "utf8"));
if (!fields || typeof fields !== "object" || Array.isArray(fields))
  throw Error("マニフェストが不正です。");
const plugin = manifest.parse({
  ...fields,
  source: entry.endsWith(".ts") ? stripTypeScriptTypes(source) : source,
});
if (isBundled(plugin)) throw Error("grove は同梱プラグイン専用です。");
new Script(plugin.source, { filename: entry });
const data = JSON.stringify(plugin);
if (Buffer.byteLength(data) > MAX_PACKAGE_BYTES)
  throw Error("パッケージを 1 MiB 以下にしてください。");
process.stdout.write(data);
