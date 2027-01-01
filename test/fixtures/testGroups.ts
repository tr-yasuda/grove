import { execFileSync } from "node:child_process";
export function killTestGroup(pid: number) {
  try {
    process.kill(process.platform === "win32" ? pid : -pid, "SIGKILL");
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ESRCH"))
      throw error;
  }
}

// Playwright は接続完了前から Electron を別グループで起動する。
// 試験の Node を停止した後では親子関係が失われるため、停止要求時にその子孫のグループだけを記録する。
export function descendantGroups(root: number) {
  const rows = execFileSync(
    process.platform === "darwin" ? "/bin/ps" : "ps",
    ["-ax", "-o", "pid=,ppid=,pgid="],
    { encoding: "utf8", timeout: 1000, killSignal: "SIGKILL" },
  );
  const children = new Map<number, number[]>();
  const leaders = new Set<number>();
  for (const line of rows.trim().split("\n")) {
    const [pid, parent, group] = line.trim().split(/\s+/).map(Number);
    if (!(pid > 1)) continue;
    const siblings = children.get(parent) ?? [];
    siblings.push(pid);
    children.set(parent, siblings);
    if (pid === group) leaders.add(pid);
  }
  const groups: number[] = [];
  const descendants = new Set([root]);
  for (const pid of descendants) {
    if (pid !== root && leaders.has(pid)) groups.push(pid);
    for (const child of children.get(pid) ?? []) descendants.add(child);
  }
  return groups;
}

export function stopDescendants(pid: number) {
  if (process.platform === "win32") return;
  for (const group of descendantGroups(pid).reverse()) killTestGroup(group);
}
