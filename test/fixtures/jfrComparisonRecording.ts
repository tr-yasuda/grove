import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const callers = Array.from({ length: 36 }, (_, index) => {
  const next = index === 35 ? "work" : `call${index + 1}`;
  return `static void call${index}(boolean changed) { ${next}(changed); }`;
}).join("\n");

const fixtureSource = `
import java.lang.management.ManagementFactory;
import java.lang.management.ThreadMXBean;
import java.nio.file.Path;
import java.time.Duration;
import jdk.jfr.Event;
import jdk.jfr.Recording;

class ComparisonFixture {
    static volatile long sink;
    static final ThreadMXBean cpu = ManagementFactory.getThreadMXBean();

    ${callers}

    static class Marker extends Event {
        String data = "synthetic-private-event-value";
    }

    static void hotspot(long budget) {
        long deadline = cpu.getCurrentThreadCpuTime() + budget;
        long value = 0;
        do {
            for (int i = 0; i < 3000; i++) value = value * 31 + i;
        } while (cpu.getCurrentThreadCpuTime() < deadline);
        sink = value;
    }

    static void work(boolean changed) {
        hotspot(changed ? 600_000_000L : 150_000_000L);
        if (changed) variant(0L);
        else variant();
    }

    static void variant() { hotspot(600_000_000L); }
    static void variant(long ignored) { hotspot(300_000_000L); }

    static void record(String path, boolean changed) throws Exception {
        try (var recording = new Recording()) {
            recording.enable("jdk.ExecutionSample")
                     .withPeriod(Duration.ofMillis(2))
                     .withStackTrace();
            recording.enable(Marker.class);
            recording.start();
            new Marker().commit();
            call0(changed);
            recording.stop();
            recording.dump(Path.of(path));
        }
    }

    public static void main(String[] args) throws Exception {
        cpu.setThreadCpuTimeEnabled(true);
        record(args[0], false);
        record(args[1], true);
    }
}
`;

export function recordJfrComparison(
  directory: string,
  baseline: string,
  comparison: string,
) {
  const source = join(directory, "ComparisonFixture.java");
  writeFileSync(source, fixtureSource);
  execFileSync(
    "java",
    [
      "-XX:ActiveProcessorCount=2",
      "-XX:FlightRecorderOptions=stackdepth=64",
      "-Xint",
      source,
      baseline,
      comparison,
    ],
    { timeout: 35_000, stdio: "pipe" },
  );
}

type ExecutionSample = {
  values: {
    stackTrace: {
      frames: {
        method: { type: { name: string }; name: string; descriptor: string };
      }[];
    } | null;
  };
};

export function readFixtureSamples(recording: string) {
  const oracle: { recording: { events: ExecutionSample[] } } = JSON.parse(
    execFileSync(
      "jfr",
      [
        "print",
        "--json",
        "--events",
        "jdk.ExecutionSample",
        "--stack-depth",
        "64",
        recording,
      ],
      { timeout: 15_000, maxBuffer: 64 * 1024 * 1024, encoding: "utf8" },
    ),
  );
  return oracle.recording.events.map(({ values }) =>
    (values.stackTrace?.frames ?? []).map(
      ({ method }) => `${method.type.name}.${method.name}${method.descriptor}`,
    ),
  );
}
