import { pathToFileURL } from "node:url";
import { gitReadLocalText } from "../git/cli.ts";
import { revision } from "../git/validation.ts";

export type SarifSourceRevision =
  | { kind: "supplied"; revision: string }
  | { kind: "recorded"; revision: string; repositoryUri: string };

function repositoryIdentity(value: string, configuredRemote = false) {
  const scp = configuredRemote && /^([^@/:]+)@([^:/]+):(.+)$/.exec(value);
  if (scp && scp[2].toLowerCase() !== "github.com" && !scp[3].startsWith("/"))
    return;
  const uri = scp
    ? `ssh://${scp[1]}@${scp[2]}${scp[3].startsWith("/") ? "" : "/"}${scp[3]}`
    : value;
  try {
    const parsed = new URL(uri);
    if (parsed.search || parsed.hash || !parsed.pathname) return;
    if (parsed.protocol === "file:") {
      if (parsed.host || parsed.username || parsed.password) return;
      return parsed.href.replace(/\/$/, "");
    }
    if (
      !["https:", "http:", "ssh:", "git:"].includes(parsed.protocol) ||
      !parsed.hostname
    )
      return;
    if (
      parsed.protocol !== "ssh:" &&
      !configuredRemote &&
      (parsed.username || parsed.password)
    )
      return;
    const githubPath = parsed.pathname.replace(/\/$/, "").replace(/\.git$/, "");
    if (
      parsed.hostname === "github.com" &&
      !parsed.port &&
      /^\/[\w.-]+\/[\w.-]+$/.test(githubPath) &&
      (parsed.protocol === "https:" ||
        (parsed.protocol === "ssh:" && parsed.username === "git"))
    )
      return `https://github.com${githubPath.toLowerCase()}`;
    const user =
      parsed.protocol === "ssh:" && parsed.username
        ? parsed.username + "@"
        : "";
    return `${parsed.protocol}//${user}${parsed.host}${parsed.pathname}`;
  } catch {
    return;
  }
}

async function matchesRepository(
  cwd: string,
  repo: string,
  repositoryUri: string,
) {
  const recorded = repositoryIdentity(repositoryUri);
  if (!recorded) return false;
  if (
    [cwd, repo].some(
      (directory) =>
        repositoryIdentity(pathToFileURL(directory).href) === recorded,
    )
  )
    return true;
  const remotes = await gitReadLocalText(cwd, [
    "config",
    "--local",
    "-z",
    "--get-regexp",
    "^remote\\..*\\.url$",
  ]).catch(() => "");
  return remotes.split("\0").some((entry) => {
    const value = entry.slice(entry.indexOf("\n") + 1);
    return repositoryIdentity(value, true) === recorded;
  });
}

async function reachableCommit(cwd: string, id: string) {
  const resolved = await gitReadLocalText(cwd, [
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${id}^{commit}`,
  ]).catch(() => "");
  if (resolved !== id) return false;
  const fromHead = await gitReadLocalText(cwd, [
    "merge-base",
    "--is-ancestor",
    id,
    "HEAD",
  ]).then(
    () => true,
    () => false,
  );
  if (fromHead) return true;
  return !!(await gitReadLocalText(cwd, [
    "for-each-ref",
    "--count=1",
    "--format=%(refname)",
    `--contains=${id}`,
    "refs/heads",
    "refs/remotes",
    "refs/tags",
  ]).catch(() => ""));
}

export async function verifySarifRevision(
  cwd: string,
  repo: string,
  selection: SarifSourceRevision,
  sessionCheckpoint: boolean,
): Promise<"repository" | "revision" | undefined> {
  const id = revision(selection.revision);
  if (selection.kind === "supplied" && sessionCheckpoint) return;
  if (
    selection.kind === "recorded" &&
    !(await matchesRepository(cwd, repo, selection.repositoryUri))
  )
    return "repository";
  if (!(await reachableCommit(cwd, id))) return "revision";
}
