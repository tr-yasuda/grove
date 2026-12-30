import { fileTextVersion } from "../editor/location.ts";
import { checkoutEntryStat, read } from "../git/files.ts";
import { MAX_WEB_XML_BYTES } from "../java/servlet/descriptor.ts";
import { jspWebappRoot } from "./webappPath.ts";

export async function readJspConfigurationFile(cwd: string, webapp: string) {
  const directory = `${webapp}/WEB-INF`;
  const parent = await checkoutEntryStat(cwd, directory);
  if (!parent) return undefined;
  if (!parent.isDirectory())
    throw Error("WEB-INF のディレクトリーを確認できませんでした。");
  const path = `${directory}/web.xml`;
  const stat = await checkoutEntryStat(cwd, path);
  return stat ? read(cwd, path, MAX_WEB_XML_BYTES) : undefined;
}

export async function matchesJspConfiguration(
  cwd: string,
  source: string,
  destination: string,
  expectedVersion: string | null,
) {
  const webapp = jspWebappRoot(source);
  if (!webapp || webapp !== jspWebappRoot(destination)) return false;
  const descriptor = await readJspConfigurationFile(cwd, webapp);
  const current = descriptor === undefined ? null : fileTextVersion(descriptor);
  return current === expectedVersion;
}
