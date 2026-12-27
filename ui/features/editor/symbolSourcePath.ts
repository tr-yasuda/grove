export function isSymbolSource(path: string) {
  return /\.(?:[cm]?[jt]s|[jt]sx)$/i.test(path);
}

export function parentDirectories(path: string) {
  const directories: string[] = [];
  for (
    let slash = path.indexOf("/");
    slash !== -1;
    slash = path.indexOf("/", slash + 1)
  )
    directories.push(path.slice(0, slash + 1));
  return directories;
}

export function pathsWithCaseConflicts(paths: string[]) {
  const byCanonicalPath = new Map<string, string>();
  const conflicts = new Set<string>();
  for (const path of paths) {
    // TypeScript also keys its module-resolution cache by containing directory.
    // Match its file-name casing, which preserves dotted I, dotless i, and sharp s.
    for (const entry of [...parentDirectories(path), path]) {
      const canonical = entry.replace(
        /[^\u0130\u0131\u00dfa-z0-9\\/:\-_. ]+/g,
        (part) => part.toLowerCase(),
      );
      const previousPath = byCanonicalPath.get(canonical);
      if (previousPath === undefined) byCanonicalPath.set(canonical, entry);
      else if (previousPath !== entry) {
        conflicts.add(previousPath);
        conflicts.add(entry);
      }
    }
  }
  return new Set(
    paths.filter(
      (path) =>
        conflicts.has(path) ||
        parentDirectories(path).some((directory) => conflicts.has(directory)),
    ),
  );
}
