import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  mkdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import { setTimeout as sleep } from "node:timers/promises";
import { LocalJob } from "../src/modules/build/LocalJob.ts";
import { jobs } from "../src/modules/build/jobs.ts";

const revision = "a".repeat(40);
const finalDiagnostics = {
  revision,
  summary: "Tests  1 failed",
  locations: [{ path: "src/main.ts", line: 8 }],
};

// The background process owns another process group. It deliberately retains
// the wrapper's output pipes, but it never writes to the checkout after ready.
test.for(["interrupt", "complete"] as const)(
  "ジョブの終了時に独立したプロセスを停止せず継承されたパイプの読み取りを終える（%s）",
  {
    skip: process.platform === "win32",
    timeout: 15_000,
  },
  async (action, context) => {
    const directory = mkdtempSync(join(tmpdir(), "grove-inherited-"));
    const checkout = join(directory, "checkout");
    mkdirSync(checkout);
    context.onTestFinished(() =>
      rmSync(directory, { recursive: true, force: true }),
    );
    // The extensionless wrapper uses CommonJS even under an ESM TMPDIR.
    writeFileSync(
      join(checkout, "package.json"),
      JSON.stringify({ type: "commonjs" }),
    );
    writeFileSync(join(checkout, "build.gradle"), "");
    writeFileSync(
      join(checkout, "gradlew"),
      `#!/usr/bin/env node
require("node:child_process").spawn(process.execPath, ["helper.cjs"], {
 detached:true, stdio:["ignore","inherit","inherit"]
}).unref();
process.stdout.write("wrapper ready\\nTests  1 failed");
process.stderr.write(process.cwd()+"/src/main.ts:8:1");
${action === "interrupt" ? "setTimeout(()=>process.exit(),10000);" : ""}
`,
      { mode: 0o755 },
    );
    writeFileSync(
      join(checkout, "helper.cjs"),
      `
const fs=require("node:fs");
fs.writeFileSync("../ready","");
setInterval(()=>{ if(!fs.existsSync("../ready")) process.exit();
 if(fs.existsSync("../ping")){ fs.writeFileSync("../pong","");process.exit(); } },50);
setTimeout(()=>{fs.writeFileSync("../timed-out","");process.exit()},8000);
`,
    );
    const [definition] = await jobs(checkout);
    let output = "";
    const job = new LocalJob(checkout, definition.key, (kind, text) => {
      if (kind === "output") output += text;
    });
    const execution = job.run(
      async () => {},
      () => undefined,
    );
    const done =
      action === "interrupt"
        ? assert.rejects(execution, { name: "AbortError" })
        : execution;
    async function waitFor(marker: string) {
      const deadline = Date.now() + 5_000;
      while (!existsSync(join(directory, marker))) {
        assert(
          Date.now() < deadline,
          `missing detached helper marker: ${marker}`,
        );
        await sleep(20);
      }
    }
    await waitFor("ready");
    if (action === "interrupt") job.interrupt();
    await done;
    assert.match(output, /wrapper ready/);
    assert.deepEqual(job.evidence(revision), {
      command: definition.command,
      taskKey: definition.key,
      ...finalDiagnostics,
    });
    if (action === "complete") assert.match(output, /終了コード 0/);
    assert.equal(existsSync(join(directory, "timed-out")), false);
    writeFileSync(join(directory, "ping"), "");
    await waitFor("pong");
  },
);

test(
  "ビルド出力の保持上限が絵文字の途中に来ても壊れたサロゲートを保存しない",
  { skip: process.platform === "win32" },
  async (context) => {
    const checkout = mkdtempSync(join(tmpdir(), "grove-unicode-"));
    context.onTestFinished(() =>
      rmSync(checkout, { recursive: true, force: true }),
    );
    writeFileSync(join(checkout, "build.gradle"), "");
    writeFileSync(
      join(checkout, "gradlew"),
      '#!/usr/bin/env node\nprocess.stdout.write("🚀"+"a".repeat(32767))\n',
      { mode: 0o755 },
    );
    const [job] = await jobs(checkout);
    const output: string[] = [];
    await new LocalJob(checkout, job.key, (kind, text) => {
      if (kind === "output") output.push(text);
    }).run(
      async () => {},
      () => undefined,
    );
    assert.deepEqual(
      output.map((text) => text.length),
      [32767, "終了コード 0".length],
    );
    assert.equal(output[0], "a".repeat(32767));
  },
);

test(
  "通常終了でも標準出力と標準エラーの改行なしの最終行を個別に記録する",
  { skip: process.platform === "win32" },
  async (context) => {
    const checkout = mkdtempSync(join(tmpdir(), "grove-job-eof-"));
    context.onTestFinished(() =>
      rmSync(checkout, { recursive: true, force: true }),
    );
    writeFileSync(join(checkout, "build.gradle"), "");
    writeFileSync(
      join(checkout, "gradlew"),
      `#!/usr/bin/env node
process.stdout.write("Tests  1 failed");
process.stderr.write(process.cwd()+"/src/main.ts:8:1");
`,
      { mode: 0o755 },
    );
    const [definition] = await jobs(checkout);
    const job = new LocalJob(checkout, definition.key, () => {});
    await job.run(
      async () => {},
      () => undefined,
    );
    assert.deepEqual(job.evidence(revision), {
      command: definition.command,
      taskKey: definition.key,
      ...finalDiagnostics,
    });
  },
);
