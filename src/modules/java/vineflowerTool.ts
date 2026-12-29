import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";
import { openForRead, readExactBytes } from "../git/files.ts";

// The pinned Maven Central artifact and upstream release asset publish this same SHA-256.
const VINEFLOWER_JAR_BYTES = 1633863;
const VINEFLOWER_SHA256 =
  "1dfcfe974395734fa467ce620661c7623d05ba83670de0529b1fbd63ff548b9d";

export async function verifiedVineflower() {
  const path = process.env.GROVE_VINEFLOWER_JAR;
  if (!path || !isAbsolute(path))
    throw Error(
      "Set GROVE_VINEFLOWER_JAR to an absolute path in Grove's launch environment.",
    );
  const file = await openForRead(path);
  const invalid = () =>
    Error("The JAR does not match the published Vineflower 1.12.0.");
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size !== VINEFLOWER_JAR_BYTES) throw invalid();
    const jar = await readExactBytes(file, stat.size, invalid);
    if (createHash("sha256").update(jar).digest("hex") !== VINEFLOWER_SHA256)
      throw invalid();
    return jar;
  } finally {
    await file.close();
  }
}
