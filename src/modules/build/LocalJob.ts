import { checkDependencyOutput } from "../mavenPom/navigation.ts";
import { MavenDependencyOutput } from "./mavenDependencyOutput.ts";
import { GradleWorkers } from "../../platform/gradleWorkers.ts";
import { worktreeEnvironment } from "../../platform/worktreeEnvironment.ts";
import { spawn, type ChildProcess } from "node:child_process";
import { isQuintJob, resolveQuintJob } from "./quint.ts";
import { stripVTControlCharacters } from "node:util";
import {
  JobDiagnostics,
  QUINT_OUTPUT_CHARS,
  type JobResult,
} from "./jobResult.ts";
import { findWorktreeJob, jobs, type Job } from "./jobs.ts";
import { buildModuleVersion } from "./moduleTarget.ts";
import { VitestFailures } from "./vitestFailures.ts";
import {
  findSelectedGradleJob,
  type GradleSelection,
} from "./gradleSelection.ts";
import {
  createGradleTaskInit,
  GRADLE_TASK_PATH_ENV,
} from "./gradleTaskInit.ts";
import { GradleDependencyCapture } from "./gradleDependencyOutput.ts";
import { KARMA_JUNIT_DIRECTORY, KarmaOutput } from "./karmaOutput.ts";
import type { KarmaTest } from "./karmaReport.ts";
// Retain only the tail of bursty output between UI updates.
const OUTPUT_TAIL_UTF16 = 32768;
const OUTPUT_FLUSH_MS = 300;
const TERMINATION_GRACE_MS = 2000;
const PIPE_DRAIN_GRACE_MS = 2000;
export class TaskDefinitionChanged extends Error {
  constructor() {
    super("タスクの定義が変更されています。もう一度選択してください。");
  }
}

export class TaskExitFailure extends Error {
  readonly reason: string;
  constructor(code: number | NodeJS.Signals | null) {
    super(`タスクが失敗しました（${code}）`);
    this.reason = String(code);
  }
}

export class KarmaReportRejected extends Error {
  constructor() {
    super("Karma の JUnit 結果を確認してください。");
  }
}

type KarmaRun = { id: string; save: (tests: KarmaTest[]) => void };

export class LocalJob {
  private readonly diagnostics: JobDiagnostics;
  private readonly vitestFailures: VitestFailures;
  private command?: string;
  private modulePath?: string;
  private readonly moduleVersion?: string;
  private quint?: JobResult["quint"];
  private readonly gradleSelection?: GradleSelection;
  private readonly gradleDependencies?: GradleDependencyCapture;
  private readonly karmaRun?: KarmaRun;
  private mavenDependencies?: JobResult["mavenDependencies"];
  private karma?: JobResult["karma"];
  evidence(revision: string) {
    if (!this.command) return;
    const testFailures = this.vitestFailures.evidence();
    return {
      ...this.diagnostics.evidence(this.command, revision),
      ...(!this.quint && { taskKey: this.key }),
      ...(this.modulePath && { modulePath: this.modulePath }),
      ...(testFailures && { testFailures }),
      ...(this.mavenDependencies && {
        mavenDependencies: this.mavenDependencies,
      }),
      ...(this.karma && { karma: this.karma }),
      ...(this.quint && { quint: { ...this.quint } }),
      ...(this.gradleSelection?.kind === "task" && {
        gradleTask: this.gradleSelection.query,
      }),
      ...(this.gradleDependencies && {
        gradleDependencies: { ...this.gradleDependencies.result },
      }),
    };
  }
  private child?: ChildProcess;
  private gradleWorkers?: GradleWorkers;
  private stopped = false;
  private interrupted = false;
  private grace?: NodeJS.Timeout;
  private escalated = false;
  private groupGone = false;
  private cwd: string;
  private key: string;
  private log: (kind: string, text: string) => void;
  constructor(
    cwd: string,
    key: string,
    log: (kind: string, text: string) => void,
    moduleVersion?: string,
    gradleSelection?: GradleSelection,
    karmaRun?: KarmaRun,
  ) {
    this.cwd = cwd;
    this.diagnostics = new JobDiagnostics(cwd);
    this.vitestFailures = new VitestFailures(cwd);
    this.key = key;
    this.log = log;
    this.moduleVersion = moduleVersion;
    this.karmaRun = karmaRun;
    this.gradleSelection = gradleSelection;
    if (gradleSelection?.kind === "dependencies")
      this.gradleDependencies = new GradleDependencyCapture(
        gradleSelection.query,
      );
  }
  get isQuint() {
    return isQuintJob(this.key);
  }
  async prepareQuintUnderLock(before: string) {
    const quint = await resolveQuintJob(this.cwd, this.key, before);
    return (verifyDirectory: () => undefined) => {
      this.quint = { path: quint.path, mode: quint.mode, output: "" };
      return this.startPreparedJob(quint, verifyDirectory);
    };
  }
  async findSelectedTask() {
    const job = this.gradleSelection
      ? await findSelectedGradleJob(this.cwd, this.gradleSelection)
      : this.moduleVersion
        ? await findWorktreeJob(this.cwd, this.key)
        : (await jobs(this.cwd)).find(
            (definition) => definition.key === this.key,
          );
    if (
      !job ||
      job.key !== this.key ||
      job.moduleVersion !== this.moduleVersion ||
      (this.karmaRun && (!("script" in job) || job.script === undefined))
    )
      throw new TaskDefinitionChanged();
    if ("mavenDependencies" in job && job.mavenDependencies) {
      const base = await checkDependencyOutput(this.cwd, job.modulePath);
      return { ...job, env: { MAVEN_BASEDIR: base, MAVEN_SKIP_RC: "1" } };
    }
    return job;
  }
  async run(
    verifyOwner: () => Promise<void>,
    verifyDirectory: () => undefined,
    prepare?: (
      dispatch: () => void,
      discover: () => Promise<void>,
    ) => Promise<void>,
  ) {
    await verifyOwner();
    if (!prepare)
      return this.startPreparedJob(
        await this.findSelectedTask(),
        verifyDirectory,
      );
    let matchedTask:
      | Awaited<ReturnType<LocalJob["findSelectedTask"]>>
      | undefined;
    let completion: Promise<void> | undefined;
    await prepare(
      () => {
        if (matchedTask)
          completion ??= this.startPreparedJob(matchedTask, verifyDirectory);
      },
      async () => {
        matchedTask = await this.findSelectedTask();
      },
    );
    if (!completion) throw Error("タスクの起動を確認できませんでした。");
    return completion;
  }
  startPreparedJob(
    job: Pick<
      Job,
      "command" | "modulePath" | "moduleVersion" | "mavenDependencies"
    > & {
      exe: string;
      args: string[];
      cwd?: string;
      moduleInputs?: string[];
      installedLauncher?: string;
      env?: NodeJS.ProcessEnv;
    },
    verifyDirectory: () => undefined,
  ) {
    if (this.stopped)
      throw new DOMException("実行を中断しました", "AbortError");
    this.log(
      "command",
      job.modulePath ? `${job.modulePath} · ${job.command}` : job.command,
    );
    verifyDirectory();
    const cwd = job.cwd ?? this.cwd;
    if (
      job.moduleVersion &&
      buildModuleVersion(cwd, job.moduleInputs, job.installedLauncher) !==
        job.moduleVersion
    )
      throw new TaskDefinitionChanged();
    if (this.stopped)
      throw new DOMException("実行を中断しました", "AbortError");
    const karmaRun = this.karmaRun;
    const karmaOutput = karmaRun ? new KarmaOutput() : undefined;
    const gradleTaskPath =
      this.gradleSelection?.kind === "task"
        ? this.gradleSelection.query.taskPath
        : undefined;
    const gradleTaskInit = gradleTaskPath ? createGradleTaskInit() : undefined;
    const mavenOutput = job.mavenDependencies
      ? new MavenDependencyOutput()
      : undefined;
    const args = gradleTaskInit
      ? ["--init-script", gradleTaskInit.path, ...job.args]
      : mavenOutput
        ? [...job.args, "-DoutputFile=" + mavenOutput.path]
        : job.args;
    let exitCode: number | null = null;
    const completion = new Promise<void>((resolve, reject) => {
      const environment = worktreeEnvironment(cwd);
      delete environment[KARMA_JUNIT_DIRECTORY];
      if (mavenOutput) delete environment.MAVEN_ARGS;
      if (job.exe === "pnpm") {
        // Approval covers running the script, not fetching another manager
        // or automatically installing missing dependencies before it runs.
        environment.COREPACK_ENABLE_NETWORK = "0";
        environment.pnpm_config_pm_on_fail = "error";
        environment.pnpm_config_verify_deps_before_run = "error";
        // pnpm 10 and earlier use the npm_config namespace.
        environment.npm_config_manage_package_manager_versions = "false";
      }
      const child = spawn(job.exe, args, {
        cwd,
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
        windowsHide: true,
        env: {
          ...environment,
          ...job.env,
          ...(gradleTaskPath && {
            [GRADLE_TASK_PATH_ENV]: Buffer.from(
              gradleTaskPath,
              "utf8",
            ).toString("base64"),
          }),
          ...(karmaOutput && { [KARMA_JUNIT_DIRECTORY]: karmaOutput.path }),
          NO_COLOR: "1",
        },
      });
      this.child = child;
      if (this.gradleSelection)
        this.gradleWorkers = GradleWorkers.track(child.pid);
      this.command = job.command;
      this.modulePath = job.modulePath;
      let buffer = "",
        timer: NodeJS.Timeout | undefined;
      // A stream or log failure must not free the session before child.close.
      let failure: Error | undefined;
      const failed = (e: unknown) => {
        failure ??= e instanceof Error ? e : new Error(String(e));
        this.close();
      };
      const flush = () => {
        clearTimeout(timer);
        timer = undefined;
        if (!buffer || failure) return;
        try {
          this.log("output", buffer);
        } catch (e) {
          failed(e);
        }
        buffer = "";
      };
      for (const pipe of [child.stdout, child.stderr]) {
        const collect = this.diagnostics.stream();
        const stream = pipe === child.stdout ? "stdout" : "stderr";
        const readsVitest =
          stream === "stdout" && !this.quint && !this.gradleSelection;
        const appendOutput = (chunk: string) => {
          if (!chunk) return;
          collect(chunk);
          mavenOutput?.observe(stream, chunk);
          this.gradleDependencies?.write(stream, chunk);
          if (this.quint) {
            const tail = (
              this.quint.output + stripVTControlCharacters(chunk)
            ).slice(-QUINT_OUTPUT_CHARS);
            this.quint.output = /^[\uDC00-\uDFFF]/.test(tail)
              ? tail.slice(1)
              : tail;
          }
          const tail = (buffer + chunk).slice(-OUTPUT_TAIL_UTF16);
          buffer = /^[\uDC00-\uDFFF]/.test(tail) ? tail.slice(1) : tail;
          timer ??= setTimeout(flush, OUTPUT_FLUSH_MS);
        };
        // destroy() skips end. Finalize each pipe once, before its close
        // can trigger child.close and publish the job's evidence.
        pipe.prependOnceListener("close", () => {
          if (readsVitest) appendOutput(this.vitestFailures.finish());
          if (stream === "stdout") this.gradleDependencies?.finishStdout();
          collect("\n");
        });
        pipe.once("error", failed);
        pipe.setEncoding("utf8").on("data", (chunk: string) => {
          appendOutput(readsVitest ? this.vitestFailures.write(chunk) : chunk);
        });
      }
      child.once("error", failed);
      let inheritedPipes: NodeJS.Timeout | undefined;
      child.once("exit", () => {
        // A silent child can still write after the wrapper exits. Target only
        // this job's dedicated POSIX group, never a detached helper.
        if (process.platform !== "win32") {
          this.kill("SIGKILL");
          this.groupGone = true;
        }
        this.releaseCancelledPipes();
        if (this.stopped) return;
        // Detached helpers can keep the pipes open. Drain buffered output first.
        inheritedPipes = setTimeout(() => {
          child.stdout.destroy();
          child.stderr.destroy();
        }, PIPE_DRAIN_GRACE_MS).unref();
      });
      const finish = (code: number | null, signal: NodeJS.Signals | null) => {
        clearTimeout(this.grace);
        flush();
        // A group leader can exit on TERM while silent workers ignore it.
        // Escalate before clearing the group ID and handing back the turn.
        if (this.stopped) this.escalate();
        this.gradleWorkers = undefined;
        this.child = undefined;
        if (!failure && !this.stopped) exitCode = code;
        if (failure) reject(failure);
        else if (this.stopped)
          reject(new DOMException("タスクを中断しました", "AbortError"));
        else if (code === 0) {
          try {
            this.log("output", "終了コード 0");
            resolve();
          } catch (e) {
            reject(e);
          }
        } else reject(new TaskExitFailure(signal ?? code));
      };
      child.once("close", (code, signal) => {
        clearTimeout(inheritedPipes);
        if (this.gradleWorkers)
          void this.gradleWorkers
            .drain(() => {
              if (this.stopped) return;
              try {
                this.log("gradleWorkersRunning", "");
              } catch (error) {
                failed(error);
              }
            })
            .then(() => finish(code, signal), reject);
        else finish(code, signal);
      });
    });
    if (mavenOutput)
      return completion.finally(async () => {
        try {
          this.mavenDependencies =
            exitCode === 0 && !this.stopped
              ? await mavenOutput.read()
              : { kind: "unavailable" };
          if (this.interrupted)
            throw new DOMException("タスクを中断しました", "AbortError");
          if (exitCode === 0 && this.mavenDependencies.kind !== "tree")
            throw Error(
              "Maven の依存ツリーを取得できませんでした。出力設定と実行ログを確認してください。",
            );
        } finally {
          mavenOutput.close();
        }
      });
    if (gradleTaskInit) return completion.finally(gradleTaskInit.remove);
    if (!karmaOutput || !karmaRun) return completion;
    return completion.finally(async () => {
      const capture =
        exitCode !== null && !this.stopped
          ? await karmaOutput.read()
          : undefined;
      try {
        await karmaOutput.close();
      } catch (error) {
        this.karma = { status: "cleanupFailed" };
        throw error;
      }
      if (this.interrupted) {
        this.karma = { status: "interrupted" };
        throw new DOMException("タスクを中断しました", "AbortError");
      }
      this.karma = capture?.summary ?? { status: "unavailable" };
      if (capture && "tests" in capture && capture.tests.length) {
        karmaRun.save(capture.tests);
        this.karma = { ...capture.summary, runId: karmaRun.id };
      }
      if (exitCode === 0 && this.karma.status !== "passed")
        throw new KarmaReportRejected();
    });
  }
  private kill(signal: NodeJS.Signals) {
    const child = this.child;
    if (!child?.pid || child.pid <= 1 || this.groupGone) return;
    try {
      if (process.platform === "win32") child.kill(signal);
      else process.kill(-child.pid, signal);
    } catch (error) {
      // Once the group disappears, never signal the recycled identifier.
      if ((error as NodeJS.ErrnoException).code === "ESRCH")
        this.groupGone = true;
    }
  }
  private releaseCancelledPipes() {
    const child = this.child;
    if (!child || !this.escalated) return;
    if (child.exitCode === null && child.signalCode === null) return;
    // Only after escalation and leader exit. The close event is still the
    // sole completion path, including flushing previously received output.
    child.stdout?.destroy();
    child.stderr?.destroy();
  }
  private escalate() {
    if (!this.child || this.escalated) return;
    this.escalated = true;
    this.gradleWorkers?.signal("SIGKILL");
    this.kill("SIGKILL");
    this.releaseCancelledPipes();
  }
  interrupt() {
    if (this.stopped) return;
    this.interrupted = true;
    this.stopped = true;
    if (!this.child) return;
    this.gradleWorkers?.signal("SIGTERM");
    this.kill("SIGTERM");
    this.grace = setTimeout(
      () => this.escalate(),
      TERMINATION_GRACE_MS,
    ).unref();
  }
  close() {
    this.stopped = true;
    clearTimeout(this.grace);
    this.escalate();
  }
}
