import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";

const child = spawn(process.execPath, ["-e", "setTimeout(()=>{},15000)"], {
  detached: true,
  stdio: "ignore",
});
child.once("spawn", () => {
  writeFileSync(process.argv[2], String(child.pid));
  if (process.argv[3] === "fail") process.exit(1);
  process.on("SIGTERM", () => {});
  setTimeout(() => {}, 15000);
});
