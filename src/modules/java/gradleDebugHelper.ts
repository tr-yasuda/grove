// Appended to GroveJavaRun.java because the JDK 17 source launcher compiles one file.
export const gradleDebugHelper = String.raw`
class GroveGradleDebug {
  private static final String TEST_WORKER = "worker.org.gradle.process.internal.worker.GradleWorkerMain";

  static void run(String[] args) throws Exception {
    var staging = args[0];
    var executable = args[1];
    var buildRoot = args[2];
    var directory = args[3];
    var task = args[4];
    var className = args[5];
    var method = args[6];
    int line = Integer.parseInt(args[7]);
    var sourcePath = args[8];
    var marker = UUID.randomUUID().toString();
    var commands = new LinkedBlockingQueue<String>();
    var gradle = new java.util.concurrent.atomic.AtomicReference<Process>();
    Thread control = new Thread(() -> {
      try (var input = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8))) {
        String command;
        while ((command = input.readLine()) != null) commands.put(command);
      } catch (IOException | InterruptedException ignored) {
      } finally {
        commands.offer("closed");
        stop(gradle.get());
      }
    }, "grove-gradle-control");
    control.setDaemon(true);
    control.start();

    GroveJavaRun.emit("compiled");
    if (!commands.take().equals("start")) return;
    var connector = Bootstrap.virtualMachineManager().listeningConnectors().stream()
        .filter(candidate -> candidate.name().equals("com.sun.jdi.SocketListen")).findFirst().orElseThrow();
    var settings = connector.defaultArguments();
    settings.get("localAddress").setValue("127.0.0.1");
    settings.get("port").setValue("0");
    settings.get("timeout").setValue("60000");
    String address = connector.startListening(settings);
    int port = Integer.parseInt(address.substring(address.lastIndexOf(':') + 1));

    List<String> invocation = List.of(executable, "--offline", "--no-daemon",
        "--no-scan", "--console=plain", "--no-configuration-cache", "--no-build-cache",
        "--max-workers=2", "--project-cache-dir", Path.of(staging, "project-cache").toString(),
        "--init-script", Path.of(staging, "debug.gradle").toString(),
        "-Dorg.gradle.debug=false",
        "-Dgrove.debug.directory=" + directory, "-Dgrove.debug.task=" + task,
        "-Dgrove.debug.class=" + className, "-Dgrove.debug.method=" + method,
        "-Dgrove.debug.source=" + sourcePath,
        "-Dgrove.debug.worker=" + marker, "-Dgrove.debug.port=" + port,
        "-Dgrove.debug.output=" + staging, "help");

    try {
      var build = new ProcessBuilder(invocation).directory(new File(buildRoot)).start();
      gradle.set(build);
      if (commands.peek() != null) return;
      build.getOutputStream().close();
      Thread stdout = GroveJavaRun.forward("stdout", build.getInputStream());
      Thread stderr = GroveJavaRun.forward("stderr", build.getErrorStream());
      // stopListening が accept に先行すると JDI は別の待受を開始する。
      // ビルド終了を接続待ちの終了条件にして、待受を閉じる順序に依存させない。
      var connection = new CompletableFuture<VirtualMachine>();
      build.onExit().thenRun(() -> {
        commands.offer("target-exit");
        connection.completeExceptionally(new IOException("Gradle exited before the test JVM connected"));
      });
      Thread listener = new Thread(() -> {
        try {
          connection.complete(connector.accept(settings));
        } catch (Exception failure) {
          connection.completeExceptionally(failure);
        }
      }, "grove-gradle-listener");
      listener.setDaemon(true);
      listener.start();
      boolean hit;
      try {
        var vm = connection.get();
        if (!ownedWorker(build, port, marker)) throw new IOException("Gradle test worker ownership mismatch");
        closeListener(connector, settings);
        GroveJavaRun.emit("online");
        if (!commands.take().equals("attach")) return;
        hit = stopAtTestLine(vm, className, method, line, sourcePath, commands);
      } catch (Exception failure) {
        stdout.join(300);
        stderr.join(300);
        GroveJavaRun.emit("stderr", GroveJavaRun.label(failure.toString()));
        GroveJavaRun.emit("failure", "gradle");
        return;
      }
      int code = build.waitFor();
      stdout.join(300);
      stderr.join(300);
      if (hit) GroveJavaRun.emit("exit", Integer.toString(code));
      else GroveJavaRun.emit("failure", "breakpoint");
    } finally {
      closeListener(connector, settings);
      stop(gradle.get());
    }
  }

  private static void closeListener(ListeningConnector connector, Map<String, Connector.Argument> settings) {
    try { connector.stopListening(settings); }
    catch (IOException | IllegalConnectorArgumentsException alreadyClosed) { }
  }

  private static void stop(Process build) {
    if (build == null) return;
    build.descendants().toList().forEach(ProcessHandle::destroyForcibly);
    build.destroyForcibly();
  }

  private static boolean ownedWorker(Process build, int port, String marker) throws IOException, InterruptedException {
    var expected = "-Dgrove.debug.worker=" + marker;
    for (var child : build.descendants().toList()) {
      var arguments = Arrays.asList(child.info().arguments().orElse(new String[0]));
      if (arguments.contains(expected) && arguments.contains(TEST_WORKER) && GroveDebugSocket.ownedBy(child, port))
        return true;
    }
    return false;
  }

  private static boolean stopAtTestLine(VirtualMachine vm, String className, String method, int line,
      String sourcePath, BlockingQueue<String> commands) throws Exception {
    var requests = vm.eventRequestManager();
    var prepare = requests.createClassPrepareRequest();
    prepare.addClassFilter(className);
    prepare.setSuspendPolicy(EventRequest.SUSPEND_ALL);
    prepare.enable();
    var breakpoints = new ArrayList<BreakpointRequest>();
    boolean hit = false;
    try {
      while (true) {
        EventSet events = vm.eventQueue().remove();
        boolean resumeRequested = false;
        for (Event event : events) {
          if (event instanceof VMDisconnectEvent) return hit;
          if (event instanceof ClassPrepareEvent prepared) {
            for (var candidate : prepared.referenceType().methodsByName(method, "()V")) {
              if (candidate.isAbstract()) continue;
              try {
                for (var location : candidate.locationsOfLine(line)) {
                  if (!sourcePath.equals(location.sourcePath())) continue;
                  var request = GroveJavaRun.breakpoint(requests, location);
                  breakpoints.add(request);
                  request.enable();
                  GroveJavaRun.emit("bound", Integer.toString(line));
                }
              } catch (AbsentInformationException ignored) { }
            }
          }
          if (event instanceof BreakpointEvent breakpoint && !hit) {
            hit = true;
            var thread = breakpoint.thread();
            var frames = thread.frames(0, Math.min(GroveJavaRun.MAX_FRAMES, thread.frameCount()));
            var visible = new ArrayList<GroveJavaRun.IndexedFrame>();
            for (int index = 0; index < frames.size(); index++) {
              visible.add(new GroveJavaRun.IndexedFrame(index, frames.get(index)));
            }
            String command = GroveJavaRun.inspectPause(
                breakpoint, visible, Set.of(breakpoint.location().declaringType()), commands);
            if (!command.equals("continue")) return hit;
            requests.deleteEventRequest(prepare);
            requests.deleteEventRequests(breakpoints);
            resumeRequested = true;
          }
        }
        events.resume();
        if (resumeRequested) GroveJavaRun.emit("resumed");
      }
    } catch (VMDisconnectedException disconnected) { return hit; }
  }
}
`;
