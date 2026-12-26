import { readFileSync } from "node:fs";
import {
  catalog,
  MAX_CATALOG_BYTES,
} from "../ui/features/plugins/sdk/manifest.ts";
const files = process.argv.slice(2);
if (!files.length) throw Error("配布する .grove.json を指定してください。");
const plugins = catalog.parse(
  files.map((file) => JSON.parse(readFileSync(file, "utf8"))),
);
const data = JSON.stringify(plugins);
if (Buffer.byteLength(data) > MAX_CATALOG_BYTES)
  throw Error("カタログを 4 MiB 以下に分割してください。");
process.stdout.write(data);
