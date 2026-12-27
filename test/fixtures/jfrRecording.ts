import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const fixtureSource = `
import jdk.jfr.Event;
import jdk.jfr.Name;
import jdk.jfr.DataAmount;
import jdk.jfr.Unsigned;
import jdk.jfr.Recording;
import java.time.Duration;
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
    public static void main(String[] args) throws Exception {
        try (var recording = new Recording()) {
            if (args[1].equals("samples")) {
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
            recording.stop();
            recording.dump(Path.of(args[0]));
        }
    }
}
`;

export function recordJavaExecution(
  directory: string,
  output: string,
  mode: "samples" | "empty" | "collisions" = "samples",
) {
  const source = join(directory, "GrooveProfileFixture.java");
  writeFileSync(source, fixtureSource);
  execFileSync(
    "java",
    ["-XX:ActiveProcessorCount=2", "-Xint", source, output, mode],
    { timeout: 35_000, stdio: "pipe" },
  );
}
