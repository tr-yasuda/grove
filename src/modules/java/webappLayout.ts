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
