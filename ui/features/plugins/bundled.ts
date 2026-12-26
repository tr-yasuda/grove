import { createContext } from "react";
import { manifest } from "./sdk/manifest.ts";
import { install, type Installed } from "./installation.ts";
export const markdown = manifest.parse({
  api: 1,
  id: "grove.markdown",
  version: "1.0.0",
  name: "Markdown Preview",
  description: "Markdown プレビュー / Markdown preview",
  permissions: ["document"],
  commands: [],
  preview: ["md", "markdown"],
  source: "function activate({document}){return document}",
});
export const ActivePlugins = createContext<Installed[]>([install(markdown)]);
