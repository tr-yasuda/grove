import { posix } from "node:path";
import {
  fileTextVersion,
  type WorktreeLocation,
} from "../../editor/location.ts";
import { git, nulFields } from "../../git/cli.ts";
import { checked, readCheckedBytes } from "../../git/files.ts";
import { text } from "../../git/validation.ts";

const MAX_JAVA_SCAN_FILES = 1024;
const MAX_JAVA_SCAN_BYTES = 16 * 1024 * 1024;

type ControllerSource = {
  content: string;
  path: string;
  fileName: string;
  version: string;
};

export async function scanFxmlControllerSources(
  cwd: string,
  controller: string,
  signal?: AbortSignal,
) {
  const paths = nulFields(
    await git(
      cwd,
      [
        "--no-literal-pathspecs",
        "ls-files",
        "--cached",
        "--others",
        "--exclude-standard",
        "--deduplicate",
        "-z",
        "--",
        ":(glob)**/*.java",
      ],
      undefined,
      undefined,
      signal,
    ),
  );
  if (paths.length > MAX_JAVA_SCAN_FILES)
    return { kind: "projectTooLarge" } as const;
  const sources: ControllerSource[] = [];
  const binaryName = controller.slice(controller.lastIndexOf(".") + 1);
  const memberSeparator = binaryName.indexOf("$", 1);
  const outerName =
    memberSeparator < 0 ? binaryName : binaryName.slice(0, memberSeparator);
  let bytes = 0;
  for (const path of paths.sort()) {
    signal?.throwIfAborted();
    let content;
    try {
      const file = await checked(cwd, path);
      bytes += file.stat.size;
      if (bytes > MAX_JAVA_SCAN_BYTES)
        return { kind: "projectTooLarge" } as const;
      content = text(await readCheckedBytes(file));
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        continue;
      return { kind: "incomplete" } as const;
    }
    // javac reads Unicode escapes and ignores identifier-ignorable characters.
    if (
      content.includes(outerName) ||
      content.includes("javafx") ||
      /\\u|\p{Cf}|(?=\S)\p{Cc}/u.test(content)
    )
      sources.push({
        content,
        path,
        fileName: posix.basename(path),
        version: fileTextVersion(content),
      });
  }
  const version = fileTextVersion(
    JSON.stringify(sources.map(({ path, version }) => [path, version])),
  );
  return { kind: "sources", sources, version } as const;
}

export async function matchesFxmlControllerSources(
  cwd: string,
  { controller, version }: NonNullable<WorktreeLocation["fxmlScope"]>,
) {
  const current = await scanFxmlControllerSources(cwd, controller);
  return current.kind === "sources" && current.version === version;
}
