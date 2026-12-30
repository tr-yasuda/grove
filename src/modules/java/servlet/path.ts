export const servletDescriptorPath = /(?:^|\/)WEB-INF\/web\.xml$/u;

export function servletJavaDirectory(path: string) {
  const webapp = /^(.*\/)?src\/main\/webapp\/WEB-INF\/web\.xml$/u.exec(path);
  return webapp ? `${webapp[1] ?? ""}src/main/java` : undefined;
}
