import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";

const detached = process.argv[3] !== "same-group";
const child = spawn(process.execPath, ["-e", "setTimeout(()=>{},15000)"], {
  detached,
  stdio: "ignore",
});
child.once("spawn", () => {
  writeFileSync(process.argv[2], String(detached ? child.pid : process.pid));
  if (process.argv[3] !== "timeout") process.exit(1);
  process.on("SIGTERM", () => {});
  setTimeout(() => {}, 15000);
});
