import type { LanguageServerConfig } from "./contracts.ts";

export function languageForDocument(
  config: LanguageServerConfig,
  path: string,
) {
  if (config.tailwindStylesheet !== undefined) {
    if (path.endsWith(".tsx")) return "typescriptreact";
    if (path.endsWith(".html")) return "html";
    return;
  }
  const project = config.angularProject;
  if (project === undefined) {
    if (path.endsWith(config.suffix)) return config.language;
  } else if (project === "." || path.startsWith(project + "/")) {
    if (path.endsWith(".ts")) return "typescript";
    if (path.endsWith(".html")) return "html";
  }
}
