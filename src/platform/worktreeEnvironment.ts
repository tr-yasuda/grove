// Match git rev-parse --local-env-vars, plus namespace and per-command
// config entries. A hook can start Grove with its own index and checkout.
// Preserve user authentication, SSH and global configuration for interactive Git.
const repositorySettings = new Set([
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_COMMON_DIR",
  "GIT_CONFIG",
  "GIT_CONFIG_COUNT",
  "GIT_CONFIG_PARAMETERS",
  "GIT_DIR",
  "GIT_GRAFT_FILE",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_NAMESPACE",
  "GIT_NO_REPLACE_OBJECTS",
  "GIT_OBJECT_DIRECTORY",
  "GIT_PREFIX",
  "GIT_REPLACE_REF_BASE",
  "GIT_SHALLOW_FILE",
  "GIT_WORK_TREE",
]);

export function worktreeEnvironment(cwd: string, inherited = process.env) {
  const environment: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(inherited)) {
    const key = name.toUpperCase();
    if (
      repositorySettings.has(key) ||
      /^GIT_CONFIG_(KEY|VALUE)_\d+$/.test(key) ||
      key === "PWD"
    )
      continue;
    environment[name] = value;
  }
  environment.PWD = cwd;
  return environment;
}
