const webappDirectory = /(?:^|\/)src\/main\/webapp(?=\/)/g;

export function jspWebappRoot(path: string) {
  const [root, nestedRoot] = path.matchAll(webappDirectory);
  if (root && !nestedRoot) return path.slice(0, root.index + root[0].length);
}

export function jspJavaDirectory(path: string) {
  const webapp = jspWebappRoot(path);
  if (webapp && /\.jspx?$/.test(path))
    return webapp.slice(0, -"webapp".length) + "java";
}

export function resolveJspIncludePath(sourcePath: string, reference: string) {
  const root = jspWebappRoot(sourcePath);
  if (
    !root ||
    !reference ||
    reference.trim() !== reference ||
    /[\\:%?#;]|\p{Cc}|\$\{/u.test(reference)
  )
    return undefined;

  const components = reference.startsWith("/")
    ? []
    : sourcePath
        .slice(root.length + 1)
        .split("/")
        .slice(0, -1);
  const relativePath = reference.startsWith("/")
    ? reference.slice(1)
    : reference;
  const segments = relativePath.split("/");
  if (segments.at(-1) === "." || segments.at(-1) === "..") return undefined;
  for (const segment of segments) {
    if (!segment || /^\.git$/i.test(segment)) return undefined;
    if (segment === "..") {
      if (!components.pop()) return undefined;
    } else if (segment !== ".") {
      components.push(segment);
    }
  }
  const destination = `${root}/${components.join("/")}`;
  return jspWebappRoot(destination) === root ? destination : undefined;
}
