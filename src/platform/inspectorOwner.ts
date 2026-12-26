import { execFile } from "node:child_process";
import { readFile, readdir, readlink } from "node:fs/promises";
import { promisify } from "node:util";

const lsof = promisify(execFile);
const INSPECTOR_OWNER_TIMEOUT_MS = 2_000;

async function ownsLinuxListener(pid: number, port: number) {
  const processDir = `/proc/${pid}`;
  const [parentNetwork, childNetwork] = await Promise.all([
    readlink("/proc/self/ns/net"),
    readlink(`${processDir}/ns/net`),
  ]);
  if (parentNetwork !== childNetwork) return false;
  const endpoint =
    "0100007F:" + port.toString(16).padStart(4, "0").toUpperCase();
  const [tcp, descriptors] = await Promise.all([
    readFile(`${processDir}/net/tcp`, "utf8"),
    readdir(`${processDir}/fd`),
  ]);
  const sockets = new Set<string>();
  for (const row of tcp.split("\n").slice(1)) {
    const columns = row.trim().split(/\s+/);
    // Linux procfs represents 127.0.0.1 as 0100007F and LISTEN as 0A.
    if (columns[1] === endpoint && columns[3] === "0A" && columns[9])
      sockets.add(`socket:[${columns[9]}]`);
  }
  if (!sockets.size) return false;
  for (const fd of descriptors) {
    const owned = await readlink(`${processDir}/fd/${fd}`).catch(() => "");
    if (sockets.has(owned)) return true;
  }
  return false;
}

async function ownsMacListener(pid: number, port: number) {
  const { stdout } = await lsof(
    "/usr/sbin/lsof",
    [
      "-nP",
      "-a",
      "-p",
      String(pid),
      `-iTCP@127.0.0.1:${port}`,
      "-sTCP:LISTEN",
      "-Fpn",
    ],
    {
      timeout: INSPECTOR_OWNER_TIMEOUT_MS,
      maxBuffer: 8192,
      env: { LC_ALL: "C" },
    },
  );
  const records = stdout.split("\n");
  return records.includes(`p${pid}`) && records.includes(`n127.0.0.1:${port}`);
}

export async function ownsLocalInspector(pid: number, port: number) {
  if (
    !Number.isSafeInteger(pid) ||
    pid <= 1 ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65_535
  )
    return false;
  try {
    if (process.platform === "linux") return await ownsLinuxListener(pid, port);
    if (process.platform === "darwin") return await ownsMacListener(pid, port);
  } catch {
    // A process can exit while the OS is reporting its open sockets.
    return false;
  }
  return false;
}
