import { basename, isAbsolute } from "node:path";
import { confirmProcessGroupExited } from "../../platform/processGroup.ts";
import { removeQuarkusHome } from "./home.ts";

const [groupId, path, identity] = process.argv.slice(2);
const group = Number(groupId);
if (
  Number.isSafeInteger(group) &&
  group > 1 &&
  path &&
  isAbsolute(path) &&
  basename(path).startsWith("grove-quarkus-") &&
  identity &&
  (await confirmProcessGroupExited(group))
) {
  await removeQuarkusHome({ path, identity });
}
