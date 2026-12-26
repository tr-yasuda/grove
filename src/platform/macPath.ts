// Finder does not run the user's shell startup scripts.
export function macPath(inherited: string | undefined, arch: string) {
  const paths = (inherited ?? "").split(":").filter(Boolean);
  if (arch === "arm64") paths.push("/opt/homebrew/bin");
  paths.push("/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin");
  return [...new Set(paths)].join(":");
}
