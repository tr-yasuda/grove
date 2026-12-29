// Source-file launch keeps the parser in the application bundle and requires
// only the installed JDK. This fixed source is the only input java executes.
export const jfrReaderSource = String.raw`
import java.io.BufferedWriter;
import java.io.IOException;
import java.io.OutputStreamWriter;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.IdentityHashMap;
import java.util.Map;
import java.util.List;
import java.util.Objects;
import jdk.jfr.EventType;
import jdk.jfr.FlightRecorder;
import jdk.jfr.consumer.RecordingFile;

class GroveJfrReader {
    private static final int MAX_EVENTS = 500_000;
    private static final int MAX_SAMPLES = 100_000;
    private static final int MAX_FRAMES = 64;
    private static final int MAX_METHODS = 20_000;
    private static final int MAX_STACKS = 20_000;
    private static final int MAX_SYMBOL_UTF16 = 512;

    private record Method(String type, String name, String descriptor) {}

    private static boolean validSymbol(String value) {
        return !value.isEmpty() && value.length() <= MAX_SYMBOL_UTF16 &&
               value.codePoints().noneMatch(codePoint -> switch (Character.getType(codePoint)) {
                   case Character.CONTROL, Character.FORMAT, Character.LINE_SEPARATOR,
                        Character.PARAGRAPH_SEPARATOR -> true;
                   default -> false;
               });
    }

    private static final String EXECUTION_SAMPLE = "jdk.ExecutionSample";
    private static final String DATA_LOSS = "jdk.DataLoss";

    private static boolean standardLayout(EventType candidate, EventType standard) {
        if (standard == null ||
            candidate.getField("eventThread") != null ||
            candidate.getField("duration") != null) return false;
        var required = candidate.getName().equals(EXECUTION_SAMPLE)
            ? List.of("startTime", "sampledThread", "stackTrace", "state")
            : List.of("startTime", "amount", "total");
        for (var name : required) {
            var expected = standard.getField(name);
            var actual = candidate.getField(name);
            if (expected == null || actual == null || actual.isArray() ||
                !actual.getTypeName().equals(expected.getTypeName()) ||
                !Objects.equals(actual.getContentType(), expected.getContentType())) return false;
        }
        return true;
    }

    private static void read(RecordingFile recording, BufferedWriter output) throws IOException {
        Map<String, EventType> standard = new HashMap<>();
        for (var event : FlightRecorder.getFlightRecorder().getEventTypes()) {
            var name = event.getName();
            if (name.equals(EXECUTION_SAMPLE) || name.equals(DATA_LOSS)) standard.put(name, event);
        }
        Map<EventType, Boolean> matchingLayouts = new IdentityHashMap<>();
        Map<Method, Integer> methods = new HashMap<>();
        Map<String, Integer> stacks = new HashMap<>();
        int events = 0;
        int samples = 0;
        int dataLoss = 0;
        while (recording.hasMoreEvents()) {
            var event = recording.readEvent();
            if (++events > MAX_EVENTS) System.exit(3);
            var type = event.getEventType();
            var name = type.getName();
            if (!name.equals(EXECUTION_SAMPLE) && !name.equals(DATA_LOSS)) continue;
            if (!matchingLayouts.computeIfAbsent(type, candidate -> standardLayout(candidate, standard.get(name))))
                continue;
            if (name.equals(DATA_LOSS)) {
                dataLoss++;
                continue;
            }
            if (++samples > MAX_SAMPLES) System.exit(3);
            var thread = event.getThread("sampledThread");
            var stack = event.getStackTrace();
            var frames = new StringBuilder();
            String sampledClass = "";
            int sampledLine = -1;
            boolean truncated = false;
            if (stack != null) {
                int depth = 0;
                truncated = stack.isTruncated();
                for (var frame : stack.getFrames()) {
                    var method = frame.getMethod();
                    if (depth == MAX_FRAMES || !frame.isJavaFrame() || method == null ||
                        !validSymbol(method.getType().getName()) ||
                        !validSymbol(method.getName()) ||
                        !validSymbol(method.getDescriptor())) {
                        truncated = true;
                        break;
                    }
                    var symbol = new Method(method.getType().getName(), method.getName(), method.getDescriptor());
                    var id = methods.get(symbol);
                    if (id == null) {
                        if (methods.size() == MAX_METHODS) System.exit(3);
                        id = methods.size();
                        methods.put(symbol, id);
                        output.write("M\t" + symbol.type() + "." + symbol.name() + "\t" + symbol.descriptor() + "\n");
                    }
                    if (depth == 0) {
                        sampledClass = Long.toUnsignedString(method.getType().getId());
                        sampledLine = frame.getLineNumber();
                    } else {
                        frames.append(',');
                    }
                    depth++;
                    frames.append(id);
                }
            }
            String stackId = "";
            if (!frames.isEmpty()) {
                var frameList = frames.toString();
                var id = stacks.get(frameList);
                if (id == null) {
                    if (stacks.size() == MAX_STACKS) System.exit(3);
                    id = stacks.size();
                    stacks.put(frameList, id);
                    output.write("F\t" + frameList + "\n");
                }
                stackId = Integer.toString(id);
            }
            output.write("S\t" + (thread == null ? "" : thread.getId()) + "\t" +
                         (truncated ? "1" : "0") + "\t" + stackId + "\t" + sampledClass + "\t" +
                         (sampledLine >= 0 ? Integer.toString(sampledLine) : "") + "\n");
        }
        output.write("E\t" + dataLoss + "\n");
    }

    public static void main(String[] args) throws IOException {
        var owner = ProcessHandle.current().parent()
            .filter(process -> process.pid() == Long.parseLong(args[1]));
        if (owner.isEmpty()) System.exit(4);
        owner.orElseThrow().onExit().thenRun(() -> Runtime.getRuntime().halt(4));
        try (var output = new BufferedWriter(new OutputStreamWriter(System.out, StandardCharsets.UTF_8))) {
            output.write("GroveJfr/3\n");
            output.flush();
            try (var recording = new RecordingFile(Path.of(args[0]))) {
                read(recording, output);
            } catch (IOException | RuntimeException invalidRecording) {
                System.exit(2);
            }
        }
    }
}
`;
