import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { test, vi } from "vitest";
import { Codex } from "../src/codex.ts";

test.for([
  { caseName: "正常終了", prompt: "writer-complete" },
  { caseName: "異常終了", prompt: "writer-crash" },
  { caseName: "中断", prompt: "writer-interrupt" },
  { caseName: "別グループでの実行", prompt: "writer-detached" },
])(
  "Codexの終了後は同じプロセスグループの子だけが書き込みを停止する（$caseName）",
  { skip: process.platform === "win32", timeout: 10000 },
  async ({ prompt }, context) => {
    const cwd = mkdtempSync(join(tmpdir(), "grove-turn-group-"));
    context.onTestFinished(() => {
      vi.unstubAllEnvs();
      rmSync(cwd, { recursive: true, force: true });
    });
    vi.stubEnv(
      "PATH",
      join(import.meta.dirname, "fixtures") + delimiter + process.env.PATH,
    );
    vi.stubEnv("GROVE_FAKE", "1");
    writeFileSync(
      join(cwd, "writer.cjs"),
      `
const fs=require("node:fs");
process.on("SIGTERM",()=>{});
fs.writeFileSync("progress","started");
setInterval(()=>{
 if (!fs.existsSync("progress")) process.exit();
 if(fs.existsSync("released")){
   fs.appendFileSync("progress","-continued");
   process.exit();
 }
},20);
setTimeout(()=>process.exit(),8000);
process.stdout.write("ready");
`,
    );
    const agent = new Codex(
      cwd,
      (event) => {
        if (event.kind === "approval") agent.interrupt();
      },
      () => {},
      async () => {},
    );
    const running = agent.run(prompt);
    if (prompt === "writer-interrupt")
      await assert.rejects(running, { name: "AbortError" });
    else if (prompt === "writer-crash") await assert.rejects(running, /23/);
    else await running;
    const progress = () => readFileSync(join(cwd, "progress"), "utf8");
    assert.equal(progress(), "started");
    writeFileSync(join(cwd, "released"), "");
    if (prompt === "writer-detached") {
      await vi.waitFor(() => assert.equal(progress(), "started-continued"), {
        timeout: 3000,
      });
    } else {
      await sleep(500);
      assert.equal(progress(), "started");
    }
  },
);
