import {
  MAX_JAVA_VALUE_PAGE_SIZE,
  MAX_JAVA_VALUE_REFERENCES,
} from "./runContract.ts";

// This fixed source is launched by the selected JDK. The project source is a compiler input only.
export const javaRunHelper = String.raw`
import com.sun.jdi.*;
import com.sun.jdi.connect.*;
import com.sun.jdi.event.*;
import com.sun.jdi.request.*;
import com.sun.source.util.JavacTask;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.stream.*;
import javax.tools.*;

class GroveJavaRun {
  static final int MAX_FRAMES = 12;
  private static final int STACK_SCAN_BATCH_FRAMES = 64;
  private static final int MAX_VARIABLES = 24;
  private static final int MAX_LABEL_UNITS = 240;
  private static final Base64.Encoder ENCODER = Base64.getEncoder();

  private record Program(Path classes, String mainClass, Set<String> classNames) {}
  record IndexedFrame(int index, StackFrame frame) {}
  private record DebugStops(Set<Integer> lines, boolean notifyCaught, boolean notifyUncaught) {
    boolean stopsOnExceptions() { return notifyCaught || notifyUncaught; }
  }

  public static void main(String[] args) throws Exception {
    if (args[0].equals("--gradle-debug")) {
      GroveGradleDebug.run(Arrays.copyOfRange(args, 1, args.length));
      return;
    }
    if (!args[8].equals("\u00e9\u6f22\ud83c\udf31")) {
      emit("failure", "encoding");
      return;
    }
    var staging = Path.of(args[0]);
    var snapshot = staging.resolve("source").resolve(args[1]);
    var cwd = Path.of(args[2]);
    var java = args[3];
    boolean debug = args[4].equals("debug");
    Set<Integer> lines = Arrays.stream(args[5].split(","))
        .filter(line -> !line.isEmpty()).map(Integer::valueOf).collect(Collectors.toSet());
    String[] programArgs = Arrays.copyOfRange(args, 9, args.length);
    var commands = new LinkedBlockingQueue<String>();
    Thread control = new Thread(() -> {
      try (var input = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8))) {
        String command;
        while ((command = input.readLine()) != null) commands.put(command);
      } catch (IOException | InterruptedException ignored) {
      } finally {
        commands.offer("closed");
      }
    }, "grove-control");
    control.setDaemon(true);
    control.start();

    Program program = compile(staging, snapshot);
    if (program == null) {
      emit("failure", "compile");
      commands.take();
      return;
    }
    emit("compiled");
    if (!commands.take().equals("start")) return;
    List<String> command = new ArrayList<>(List.of(java, "-Dfile.encoding=UTF-8", "-Xmx256m"));
    if (debug) {
      try {
        var stops = new DebugStops(lines, Boolean.parseBoolean(args[6]), Boolean.parseBoolean(args[7]));
        debug(command, cwd, program, stops, programArgs, commands);
      } catch (Exception failure) {
        emit("stderr", label(failure.toString()));
        emit("failure", "debugger");
      }
    } else {
      run(launch(command, cwd, program, programArgs));
    }
    while (!commands.take().equals("closed")) { }
  }

  private static Program compile(Path staging, Path snapshot) throws IOException {
    var compiler = ToolProvider.getSystemJavaCompiler();
    if (compiler == null) return null;
    var classes = Files.createDirectory(staging.resolve("classes"));
    var diagnostics = new DiagnosticCollector<JavaFileObject>();
    String mainClass;
    try (var files = compiler.getStandardFileManager(diagnostics, Locale.ROOT, StandardCharsets.UTF_8)) {
      files.setLocationFromPaths(StandardLocation.CLASS_OUTPUT, List.of(classes));
      files.setLocationFromPaths(StandardLocation.CLASS_PATH, List.of());
      files.setLocationFromPaths(StandardLocation.SOURCE_PATH, List.of());
      var task = (JavacTask) compiler.getTask(null, files, diagnostics,
          List.of("-proc:none", "-implicit:none", "-g", "-Xmaxerrs", "100"), null,
          files.getJavaFileObjects(snapshot));
      var unit = task.parse().iterator().next();
      String file = snapshot.getFileName().toString();
      String name = file.substring(0, file.length() - ".java".length());
      mainClass = unit.getPackageName() == null ? name : unit.getPackageName() + "." + name;
      task.analyze();
      task.generate();
    }
    boolean failed = false;
    for (var diagnostic : diagnostics.getDiagnostics()) {
      if (diagnostic.getKind() == Diagnostic.Kind.ERROR) failed = true;
      String message = diagnostic.getLineNumber() + ": " + diagnostic.getMessage(Locale.ROOT) + "\n";
      emit("stderr", encode(message.substring(0, Math.min(message.length(), 4096))));
    }
    if (failed) return null;
    Set<String> names;
    try (var entries = Files.walk(classes)) {
      names = entries.filter(file -> file.toString().endsWith(".class"))
          .map(file -> classes.relativize(file).toString().replace(File.separatorChar, '.'))
          .map(file -> file.substring(0, file.length() - ".class".length())).collect(Collectors.toSet());
    }
    if (!names.contains(mainClass)) {
      emit("stderr", encode("No class matches the Java source file name.\n"));
      return null;
    }
    return new Program(classes, mainClass, names);
  }

  private static Process launch(List<String> command, Path cwd, Program program, String[] args) throws IOException {
    command.addAll(List.of("-cp", program.classes().toString(), program.mainClass()));
    command.addAll(Arrays.asList(args));
    Process target = new ProcessBuilder(command).directory(cwd.toFile()).start();
    target.getOutputStream().close();
    return target;
  }

  private static void run(Process target) throws InterruptedException {
    Thread stdout = forward("stdout", target.getInputStream());
    Thread stderr = forward("stderr", target.getErrorStream());
    emit("online");
    int code = target.waitFor();
    // A descendant can inherit a pipe even after the target has exited.
    stdout.join(300);
    stderr.join(300);
    emit("exit", Integer.toString(code));
  }

  private static void debug(List<String> command, Path cwd, Program program, DebugStops stops,
      String[] args, BlockingQueue<String> commands) throws Exception {
    var connector = Bootstrap.virtualMachineManager().listeningConnectors().stream()
        .filter(candidate -> candidate.name().equals("com.sun.jdi.SocketListen")).findFirst().orElseThrow();
    var settings = connector.defaultArguments();
    settings.get("localAddress").setValue("127.0.0.1");
    settings.get("port").setValue("0");
    settings.get("timeout").setValue("6000");
    String address = connector.startListening(settings);
    int port = Integer.parseInt(address.substring(address.lastIndexOf(':') + 1));
    Process target;
    VirtualMachine vm;
    try {
      command.add("-agentlib:jdwp=transport=dt_socket,server=n,suspend=y,address=127.0.0.1:" + port);
      target = launch(command, cwd, program, args);
      vm = connector.accept(settings);
      if (!GroveDebugSocket.ownedBy(target.toHandle(), port)) throw new IOException("Debug connection ownership mismatch");
    } finally {
      connector.stopListening(settings);
    }
    Thread stdout = forward("stdout", target.getInputStream());
    Thread stderr = forward("stderr", target.getErrorStream());
    emit("online");
    try {
      target.onExit().thenRun(() -> commands.offer("target-exit"));
      receiveEvents(vm, program, stops, commands);
    } catch (VMDisconnectedException exited) {
    }
    int code = target.waitFor();
    stdout.join(300);
    stderr.join(300);
    emit("exit", Integer.toString(code));
  }

  private static void receiveEvents(VirtualMachine vm, Program program, DebugStops stops,
      BlockingQueue<String> commands) throws Exception {
    var manager = vm.eventRequestManager();
    for (String name : program.classNames()) {
      var prepare = manager.createClassPrepareRequest();
      prepare.addClassFilter(name);
      prepare.setSuspendPolicy(EventRequest.SUSPEND_ALL);
      prepare.enable();
    }
    StepRequest stepping = null;
    ClassLoaderReference applicationLoader = null;
    var pendingTypes = new ArrayList<ReferenceType>();
    var sourceTypes = new HashSet<ReferenceType>();
    while (true) {
      EventSet events = vm.eventQueue().remove();
      LocatableEvent pause = null;
      for (Event event : events) {
        if (event instanceof VMDisconnectEvent) return;
        if (event instanceof ClassPrepareEvent prepared) {
          var type = prepared.referenceType();
          if (applicationLoader == null) {
            pendingTypes.add(type);
            if (type.name().equals(program.mainClass())) {
              applicationLoader = type.classLoader();
              if (applicationLoader == null) throw new IOException("Missing application class loader");
              for (var pending : pendingTypes) {
                if (applicationLoader.equals(pending.classLoader())) {
                  sourceTypes.add(pending);
                  installBreakpoints(manager, pending, program.mainClass(), stops);
                }
              }
              pendingTypes.clear();
              if (stops.stopsOnExceptions()) {
                var exceptions = manager.createExceptionRequest(null, stops.notifyCaught(), stops.notifyUncaught());
                exceptions.setSuspendPolicy(EventRequest.SUSPEND_ALL);
                exceptions.enable();
              }
            }
          } else if (applicationLoader.equals(type.classLoader())) {
            sourceTypes.add(type);
            installBreakpoints(manager, type, program.mainClass(), stops);
          }
        }
        if (event instanceof BreakpointEvent hit) pause = hit;
        if (event instanceof StepEvent stepped && pause == null && stepping != null
            && stepping.equals(stepped.request())) pause = stepped;
        if (event instanceof ExceptionEvent thrown) pause = thrown;
      }
      if (pause != null) {
        var thread = pause.thread();
        int frameCount = thread.frameCount();
        var visibleFrames = thread.frames(0, Math.min(MAX_FRAMES, frameCount));
        IndexedFrame sourceFrame = null;
        if (pause instanceof ExceptionEvent && visibleFrames.stream().noneMatch(
            frame -> sourceTypes.contains(frame.location().declaringType()))) {
          sourceFrame = findSourceFrame(thread, visibleFrames.size(), frameCount, sourceTypes);
          if (sourceFrame == null) {
            events.resume();
            continue;
          }
        }
        if (stepping != null) manager.deleteEventRequest(stepping);
        stepping = null;
        var frames = new ArrayList<IndexedFrame>(visibleFrames.size());
        int firstFrames = sourceFrame == null ? visibleFrames.size() : MAX_FRAMES - 1;
        for (int index = 0; index < firstFrames; index++) {
          frames.add(new IndexedFrame(index, visibleFrames.get(index)));
        }
        if (sourceFrame != null) frames.add(sourceFrame);
        String command = inspectPause(pause, frames, sourceTypes, commands);
        if (command.equals("closed") || command.equals("target-exit")) return;
        int depth = switch (command) {
          case "over" -> StepRequest.STEP_OVER;
          case "into" -> StepRequest.STEP_INTO;
          case "out" -> StepRequest.STEP_OUT;
          default -> 0;
        };
        if (!command.equals("continue")) {
          stepping = manager.createStepRequest(thread, StepRequest.STEP_LINE, depth);
          for (String prefix : List.of("java.", "javax.", "jdk.", "sun.", "com.sun.")) {
            if (program.classNames().stream().noneMatch(name -> name.startsWith(prefix)))
              stepping.addClassExclusionFilter(prefix + "*");
          }
          stepping.addCountFilter(1);
          stepping.setSuspendPolicy(EventRequest.SUSPEND_ALL);
          stepping.enable();
        }
      }
      events.resume();
      if (pause != null) emit("resumed");
    }
  }

  private static void installBreakpoints(EventRequestManager manager, ReferenceType type, String mainClass,
      DebugStops stops) throws AbsentInformationException {
    if (!stops.stopsOnExceptions() && stops.lines().isEmpty() && type.name().equals(mainClass)) {
      for (var main : type.methodsByName("main", "([Ljava/lang/String;)V")) {
        if (main.isPublic() && main.isStatic() && main.location() != null) {
          var request = breakpoint(manager, main.location());
          request.addCountFilter(1);
          request.enable();
        }
      }
    }
    for (int line : stops.lines()) {
      var locations = type.locationsOfLine(line);
      for (var location : locations) breakpoint(manager, location).enable();
      if (!locations.isEmpty()) emit("bound", Integer.toString(line));
    }
  }

  static BreakpointRequest breakpoint(EventRequestManager manager, Location location) {
    var request = manager.createBreakpointRequest(location);
    request.setSuspendPolicy(EventRequest.SUSPEND_ALL);
    return request;
  }

  static String inspectPause(LocatableEvent event, List<IndexedFrame> frames,
      Set<ReferenceType> sourceTypes, BlockingQueue<String> commands) throws InterruptedException {
    var values = new PausedValues();
    reportPause(event, frames, sourceTypes, values);
    String command = commands.take();
    while (command.startsWith("inspect\t")) {
      values.inspect(command);
      command = commands.take();
    }
    return command;
  }

  private static void reportPause(LocatableEvent event, List<IndexedFrame> frames,
      Set<ReferenceType> sourceTypes, PausedValues references) {
    for (var indexed : frames) {
      var frame = indexed.frame();
      var location = frame.location();
      String type = location.declaringType().name();
      String source;
      try { source = location.sourceName(); }
      catch (AbsentInformationException absent) { source = ""; }
      emit("frame", label(type + "." + location.method().name()), label(source),
          Integer.toString(location.lineNumber()), sourceTypes.contains(location.declaringType()) ? "1" : "0",
          Integer.toString(indexed.index()));
      var receiver = frame.thisObject();
      if (receiver != null) emit("local", label("this"), label(display(receiver)), references.reference(receiver));
      try {
        var visible = frame.visibleVariables();
        var selected = visible.subList(0, Math.min(MAX_VARIABLES, visible.size()));
        var values = frame.getValues(selected);
        for (var variable : selected) {
          var value = values.get(variable);
          emit("local", label(variable.name()), label(display(value)), references.reference(value));
        }
      } catch (AbsentInformationException absent) { }
    }
    if (event instanceof ExceptionEvent thrown) {
      var thread = thrown.thread();
      emit("paused", label(thrown.exception().referenceType().name()),
          thrown.catchLocation() != null ? "1" : "0", Long.toString(thread.uniqueID()), label(thread.name()));
    } else emit("paused");
  }

  private static IndexedFrame findSourceFrame(ThreadReference thread, int firstHiddenFrame,
      int frameCount, Set<ReferenceType> sourceTypes) throws IncompatibleThreadStateException {
    for (int start = firstHiddenFrame; start < frameCount; start += STACK_SCAN_BATCH_FRAMES) {
      int count = Math.min(STACK_SCAN_BATCH_FRAMES, frameCount - start);
      var batch = thread.frames(start, count);
      for (int offset = 0; offset < batch.size(); offset++) {
        var frame = batch.get(offset);
        if (sourceTypes.contains(frame.location().declaringType())) return new IndexedFrame(start + offset, frame);
      }
    }
    return null;
  }

  private static final class PausedValues {
    private static final int MAX_REFERENCES = ${MAX_JAVA_VALUE_REFERENCES};
    private static final int PAGE_SIZE = ${MAX_JAVA_VALUE_PAGE_SIZE};
    private final Map<Long, Integer> handles = new HashMap<>();
    private final List<ObjectReference> references = new ArrayList<>();

    private String reference(Value value) {
      if (!(value instanceof ObjectReference object) || value instanceof StringReference) return "-";
      long objectId = object.uniqueID();
      Integer existing = handles.get(objectId);
      if (existing != null) return existing.toString();
      if (references.size() == MAX_REFERENCES) return "limit";
      references.add(object);
      int handle = references.size();
      handles.put(objectId, handle);
      return Integer.toString(handle);
    }

    private void inspect(String command) {
      String[] parts = command.split("\t");
      String request = parts[1];
      int handle = Integer.parseInt(parts[2]);
      int offset = Integer.parseInt(parts[3]);
      if (handle < 1 || handle > references.size() || offset < 0) {
        emit("inspected", request, "unavailable");
        return;
      }
      var row = new ArrayList<String>(List.of("inspected", request, "-"));
      try {
        var object = references.get(handle - 1);
        if (object instanceof ArrayReference array) {
          var page = GroveJavaIndexedValues.arrayPage(array, array.length(), offset, PAGE_SIZE);
          addIndexedPage(row, page, offset);
        } else {
          boolean showFields = parts.length == 5 && parts[4].equals("fields");
          var page = showFields ? null : GroveJavaIndexedValues.listPage(object, offset, PAGE_SIZE);
          if (page != null) {
            row.set(0, "inspectedList");
            addIndexedPage(row, page, offset);
          } else addFields(row, object, offset);
        }
      } catch (ObjectCollectedException | ClassNotPreparedException unavailable) {
        emit("inspected", request, "unavailable");
        return;
      }
      emit(row.toArray(String[]::new));
    }

    private void addIndexedPage(List<String> row, GroveJavaIndexedValues.Page page, int offset) {
      if (offset > page.size()) {
        row.set(2, "unavailable");
        return;
      }
      int index = offset;
      for (var value : page.values()) addValue(row, "[" + index++ + "]", value, "");
      if (index < page.size()) row.set(2, Integer.toString(index));
    }

    private void addFields(List<String> row, ObjectReference object, int offset) {
      var fields = object.referenceType().allFields().stream().filter(field -> !field.isStatic()).toList();
      if (offset > fields.size()) {
        row.set(2, "unavailable");
        return;
      }
      int end = offset + Math.min(fields.size() - offset, PAGE_SIZE);
      var selected = fields.subList(offset, end);
      var values = object.getValues(selected);
      for (var field : selected) {
        addValue(row, field.name(), values.get(field), declaringTypeLabel(field.declaringType()));
      }
      if (end < fields.size()) row.set(2, Integer.toString(end));
    }

    private String declaringTypeLabel(ReferenceType type) {
      String name = type.name();
      if (name.length() <= MAX_LABEL_UNITS) return name;
      String identity = " [#" + type.classObject().uniqueID() + "]";
      int prefixEnd = MAX_LABEL_UNITS / 3;
      int tailStart = name.length() - (MAX_LABEL_UNITS - prefixEnd - identity.length() - 1);
      if (Character.isHighSurrogate(name.charAt(prefixEnd - 1))) prefixEnd--;
      if (Character.isLowSurrogate(name.charAt(tailStart))) tailStart++;
      return name.substring(0, prefixEnd) + "…" + name.substring(tailStart) + identity;
    }

    private void addValue(List<String> row, String name, Value value, String declaringType) {
      row.add(label(name));
      row.add(label(display(value)));
      row.add(reference(value));
      row.add(label(declaringType));
    }
  }

  private static String display(Value value) {
    if (value == null) return "null";
    if (value instanceof StringReference string) {
      // StringReference.value() returns the whole value. Only request it when the VM exposes
      // bounded backing storage; some JDK implementations may require the type-only display.
      var storageField = string.referenceType().fieldByName("value");
      if (storageField != null && string.getValue(storageField) instanceof ArrayReference storage
          && storage.length() <= MAX_LABEL_UNITS - 2) return "\"" + string.value() + "\"";
      return string.referenceType().name();
    }
    if (value instanceof ArrayReference array) return array.referenceType().name() + " (" + array.length() + ")";
    if (value instanceof ObjectReference object) return object.referenceType().name() + " @" + object.uniqueID();
    return value.toString();
  }

  static Thread forward(String stream, InputStream input) {
    Thread thread = new Thread(() -> {
      try (input) {
        byte[] bytes = new byte[4096];
        int count;
        while ((count = input.read(bytes)) != -1) emit(stream, ENCODER.encodeToString(Arrays.copyOf(bytes, count)));
      } catch (IOException ignored) { }
    }, "grove-" + stream);
    thread.setDaemon(true);
    thread.start();
    return thread;
  }

  static String label(String field) {
    return encode(field.substring(0, Math.min(field.length(), MAX_LABEL_UNITS)));
  }
  private static String encode(String field) { return ENCODER.encodeToString(field.getBytes(StandardCharsets.UTF_8)); }
  static synchronized void emit(String... row) { System.out.println(String.join("\t", row)); }
}

class GroveDebugSocket {
  static boolean ownedBy(ProcessHandle target, int port) throws IOException, InterruptedException {
    if (!target.isAlive()) return false;
    if (Files.isDirectory(Path.of("/proc/self/fd"))) return linux(target.pid(), port);
    if (System.getProperty("os.name").equals("Mac OS X")) return mac(target.pid(), port);
    return false;
  }

  private static boolean linux(long child, int port) throws IOException {
    Path target = Path.of("/proc", Long.toString(child));
    if (!Files.readSymbolicLink(Path.of("/proc/self/ns/net")).equals(Files.readSymbolicLink(target.resolve("ns/net")))) return false;
    String listener = "0100007F:" + String.format(Locale.ROOT, "%04X", port);
    Set<String> accepted = new HashSet<>();
    Set<String> client = new HashSet<>();
    Set<String> hostSockets = socketDescriptors(Path.of("/proc/self/fd"));
    Set<String> childSockets = socketDescriptors(target.resolve("fd"));
    try (var sockets = Files.lines(Path.of("/proc/self/net/tcp"))) {
      sockets.skip(1).forEach(row -> {
        String[] fields = row.trim().split("\\s+");
        if (fields.length < 10 || !fields[3].equals("01")) return;
        String inode = "socket:[" + fields[9] + "]";
        if (fields[1].equals(listener) && hostSockets.contains(inode)) accepted.add(fields[2]);
        if (fields[2].equals(listener) && childSockets.contains(inode)) client.add(fields[1]);
      });
    }
    return !Collections.disjoint(accepted, client);
  }

  private static Set<String> socketDescriptors(Path directory) throws IOException {
    Set<String> result = new HashSet<>();
    try (var descriptors = Files.list(directory)) {
      for (Path fd : descriptors.toList()) {
        try { result.add(Files.readSymbolicLink(fd).toString()); }
        catch (NoSuchFileException closed) { }
      }
    }
    return result;
  }

  private static boolean mac(long child, int port) throws IOException, InterruptedException {
    long host = ProcessHandle.current().pid();
    String address = "127.0.0.1:" + port;
    var query = new ProcessBuilder("/usr/sbin/lsof", "-nP", "-a", "-p", host + "," + child,
        "-iTCP@" + address, "-sTCP:ESTABLISHED", "-Fpn").start();
    if (!query.waitFor(2, TimeUnit.SECONDS)) {
      query.destroyForcibly();
      return false;
    }
    String[] rows = new String(query.getInputStream().readNBytes(8192), StandardCharsets.UTF_8).split("\n");
    String owner = "";
    Set<String> clients = new HashSet<>();
    Set<String> accepted = new HashSet<>();
    for (String row : rows) {
      if (row.startsWith("p")) owner = row.substring(1);
      if (owner.equals(Long.toString(host)) && row.startsWith("n" + address + "->"))
        accepted.add(row.substring(address.length() + 3));
      if (owner.equals(Long.toString(child)) && row.startsWith("n127.0.0.1:") && row.endsWith("->" + address))
        clients.add(row.substring(1, row.length() - address.length() - 2));
    }
    return !Collections.disjoint(accepted, clients);
  }
}
`;
