export function parentDirectory(path: string) {
  return path.slice(0, path.lastIndexOf("/") + 1);
}

export function directoryEntries(paths: readonly string[], directory: string) {
  const entries = new Set<string>();
  for (const path of paths) {
    if (!path.startsWith(directory)) continue;
    const name = path.slice(directory.length);
    const separator = name.indexOf("/");
    entries.add(separator === -1 ? name : name.slice(0, separator + 1));
  }
  return [...entries].sort();
}
