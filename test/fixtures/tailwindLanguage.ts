import { execFileSync } from "node:child_process";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { LanguageServerConfig } from "../../src/modules/lsp/contracts.ts";
import { testGitIdentity } from "./gitIdentity.ts";

export const tailwindStylesheet = "styles/app.css";
export const tsxFile = "Card.tsx";
export const htmlFile = "index.html";
export const tsxClassStart = 'export const card = <div className="';
export const htmlClassStart = '<div class="';
export const tsxSource = tsxClassStart + '" />;\n';
export const htmlSource = htmlClassStart + '"></div>\n';

export async function tailwindRepository(repo: string) {
  await mkdir(join(repo, "styles"), { recursive: true });
  await writeFile(
    join(repo, "package.json"),
    '{"dependencies":{"tailwindcss":"4.3.5"}}\n',
  );
  await writeFile(join(repo, tailwindStylesheet), stylesheet("mint"));
  await writeFile(join(repo, ".gitignore"), "node_modules/\n");
  await writeFile(
    join(repo, "tsconfig.json"),
    '{"compilerOptions":{"jsx":"preserve"},"files":["Card.tsx","jsx.d.ts"]}\n',
  );
  await writeFile(
    join(repo, "jsx.d.ts"),
    "declare namespace JSX { interface IntrinsicElements { div: { className?: string } } }\n",
  );
  await writeFile(join(repo, tsxFile), tsxSource);
  await writeFile(join(repo, htmlFile), htmlSource);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
}

export function stylesheet(color: "mint" | "plum") {
  return `@import "tailwindcss";\n@theme { --color-worktree-${color}: #0bf; }\n`;
}

export async function linkTailwind(cwd: string, nodeModules: string) {
  await mkdir(join(cwd, "node_modules"));
  await symlink(
    join(nodeModules, "tailwindcss"),
    join(cwd, "node_modules", "tailwindcss"),
    "junction",
  );
}

export function tailwindServerConfig(
  nodeModules: string,
): LanguageServerConfig {
  return {
    executable: join(
      nodeModules,
      "@tailwindcss/language-server/bin/tailwindcss-language-server",
    ),
    args: ["--stdio"],
    language: "typescriptreact",
    suffix: ".tsx",
    tailwindStylesheet,
  };
}
