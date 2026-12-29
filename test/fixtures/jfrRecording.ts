import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const fixtureSource = `
import jdk.jfr.Event;
import jdk.jfr.Name;
import jdk.jfr.DataAmount;
import jdk.jfr.Unsigned;
import jdk.jfr.Recording;
import java.time.Duration;
import java.lang.management.ManagementFactory;
import java.lang.management.ThreadMXBean;
import java.nio.file.Files;
import java.nio.file.Path;

class GrooveProfileFixture {
    static volatile boolean running = true;
    static volatile long result;
    static class Marker extends Event {
        String data = "synthetic-private-event-value";
    }
    @Name("jdk.ExecutionSample")
    static class NonStandardSample extends Event {
        Thread sampledThread = Thread.currentThread();
        String state = "STATE_RUNNABLE";
    }
    @Name("jdk.DataLoss")
    static class NonStandardLoss extends Event {
        @Unsigned @DataAmount(DataAmount.BYTES) long amount = 1;
        @Unsigned @DataAmount(DataAmount.BYTES) long total = 1;
    }
    static void busyMain() { loop(4); }
    static void busyWorker() { loop(3); }
    static void loop(int level) {
        if (level != 0) {
            loop(level - 1);
            return;
        }
        long value = 0;
        while (running) {
            for (int i = 0; i < 2000; i++) value += Math.floorMod(i, 7);
            result = value;
        }
    }
    static void runLoaderVariants(Path directory) throws Exception {
        var cpu = ManagementFactory.getThreadMXBean();
        cpu.setThreadCpuTimeEnabled(true);
        for (String variant : new String[] { "first", "second", "without-lines", "with-zero-line" }) {
            String classes = variant.equals("first") || variant.equals("second") ? "with-lines" : variant;
            var bytes = Files.readAllBytes(directory.resolve(classes).resolve("DuplicateTask.class"));
            var loader = new ClassLoader("synthetic-private-loader-" + variant, ClassLoader.getPlatformClassLoader()) {
                Class<?> defineTask() { return defineClass("DuplicateTask", bytes, 0, bytes.length); }
            };
            loader.defineTask().getMethod("work", ThreadMXBean.class).invoke(null, cpu);
        }
    }
    public static void main(String[] args) throws Exception {
        try (var recording = new Recording()) {
            if (args[1].equals("samples") || args[1].equals("loaders")) {
                recording.enable("jdk.ExecutionSample")
                         .withPeriod(Duration.ofMillis(2))
                         .withStackTrace();
            }
            recording.enable(Marker.class);
            if (args[1].equals("collisions")) {
                recording.enable(NonStandardSample.class).withStackTrace();
                recording.enable(NonStandardLoss.class);
            }
            recording.start();
            new Marker().commit();
            if (args[1].equals("collisions")) {
                new NonStandardSample().commit();
                new NonStandardLoss().commit();
            }
            if (args[1].equals("samples")) {
                Thread first = new Thread(GrooveProfileFixture::busyMain, "synthetic-private-thread-a");
                Thread second = new Thread(GrooveProfileFixture::busyWorker, "synthetic-private-thread-b");
                first.start();
                second.start();
                Thread.sleep(1500);
                running = false;
                first.join();
                second.join();
            }
            if (args[1].equals("loaders")) runLoaderVariants(Path.of(args[2]));
            recording.stop();
            recording.dump(Path.of(args[0]));
        }
    }
}
`;

const duplicateTaskSource = `
import java.lang.management.ThreadMXBean;

public class DuplicateTask {
    static volatile long sink;
    public static void work(ThreadMXBean cpu) { long stop = cpu.getCurrentThreadCpuTime() + 750_000_000L; long value = 1;
        do { for (int i = 0; i < 10_000; i++) value = (value * 17 + i) ^ (value >> 3); } while (cpu.getCurrentThreadCpuTime() < stop); sink = value; }
}
`;

function recordLineZero(directory: string) {
  const className = "DuplicateTask.class";
  const bytes = readFileSync(join(directory, "with-lines", className));
  const workLine =
    duplicateTaskSource
      .split("\n")
      .findIndex((line) => line.includes("public static void work(")) + 1;
  // Keep the entry at bytecode offset 0 so HotSpot records the change to line 0 in the loop.
  const tablePrefix = Buffer.from([0, 0, 0, 10, 0, 2, 0, 0, 0, 0]);
  tablePrefix.writeUInt16BE(workLine, tablePrefix.length - 2);
  const tableOffset = bytes.indexOf(tablePrefix);
  const loopEntry = tableOffset + tablePrefix.length;
  if (
    workLine === 0 ||
    tableOffset < 0 ||
    tableOffset !== bytes.lastIndexOf(tablePrefix) ||
    bytes.readUInt16BE(loopEntry) === 0 ||
    bytes.readUInt16BE(loopEntry + 2) !== workLine + 1
  )
    throw Error(
      "DuplicateTask.work のループに対応する行番号表を確認できません。",
    );
  bytes.writeUInt16BE(0, loopEntry + 2);
  const classes = join(directory, "with-zero-line");
  mkdirSync(classes);
  writeFileSync(join(classes, className), bytes);
}

export function recordJavaExecution(
  directory: string,
  output: string,
  mode: "samples" | "empty" | "collisions" | "loaders" = "samples",
) {
  const source = join(directory, "GrooveProfileFixture.java");
  writeFileSync(source, fixtureSource);
  if (mode === "loaders") {
    const task = join(directory, "DuplicateTask.java");
    writeFileSync(task, duplicateTaskSource);
    for (const [subdirectory, debug] of [
      ["with-lines", "-g:lines"],
      ["without-lines", "-g:none"],
    ]) {
      const classes = join(directory, subdirectory);
      mkdirSync(classes);
      execFileSync("javac", [debug, "-d", classes, task], {
        timeout: 15_000,
        stdio: "pipe",
      });
    }
    recordLineZero(directory);
  }
  execFileSync(
    "java",
    ["-XX:ActiveProcessorCount=2", "-Xint", source, output, mode, directory],
    { timeout: 35_000, stdio: "pipe" },
  );
}
