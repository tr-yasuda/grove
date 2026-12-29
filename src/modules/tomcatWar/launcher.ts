export const tomcatWarLauncher = String.raw`
import java.io.IOException;
import java.net.InetAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.regex.Pattern;
import java.util.concurrent.TimeUnit;
import jakarta.servlet.ServletException;
import org.apache.catalina.connector.Connector;
import org.apache.catalina.connector.Request;
import org.apache.catalina.connector.Response;
import org.apache.catalina.core.StandardContext;
import org.apache.catalina.core.StandardHost;
import org.apache.catalina.startup.Tomcat;
import org.apache.catalina.util.ServerInfo;
import org.apache.catalina.valves.ValveBase;
import org.apache.coyote.AbstractProtocol;

class GroveTomcat {
  public static void main(String[] args) throws Exception {
    // A guardian crash closes the sole writer even when application startup has stalled.
    Thread guard = new Thread(() -> {
      try {
        while (System.in.read() != -1) { }
      } catch (IOException ignored) { }
      stopOrphanedGroup();
      Runtime.getRuntime().halt(1);
    }, "grove-tomcat-guardian");
    guard.setDaemon(true);
    guard.start();
    Path base = Path.of(args[0]);
    if (!ServerInfo.getServerNumber().startsWith(args[2] + ".")
        && !ServerInfo.getServerNumber().equals(args[2])) {
      report(base, "changed");
      return;
    }

    Tomcat tomcat = new Tomcat();
    tomcat.setBaseDir(base.toString());
    StandardHost host = (StandardHost) tomcat.getHost();
    host.setAppBase(base.resolve("webapps").toString());
    host.setAutoDeploy(false);
    host.setDeployOnStartup(false);
    host.setDeployXML(false);
    host.setUnpackWARs(false);
    Connector connector = tomcat.getConnector();
    var protocol = (AbstractProtocol<?>) connector.getProtocolHandler();
    var loopback = InetAddress.getByAddress(new byte[] {127, 0, 0, 1});
    protocol.setAddress(loopback);
    connector.setPort(0);
    StandardContext app = (StandardContext) tomcat.addWebapp("", args[1]);
    // addWebapp sets configFile even with Host.deployXML disabled.
    app.setConfigFile(null);
    app.setUseNaming(false);
    app.setXmlBlockExternal(true);
    tomcat.getEngine().getPipeline().addValve(new ProbeValve(args[3], base.resolve("probes")));
    Runtime.getRuntime().addShutdownHook(new Thread(() -> {
      try {
        tomcat.stop();
        tomcat.destroy();
      } catch (Exception failure) {
        failure.printStackTrace(System.err);
      }
    }, "grove-tomcat-stop"));
    tomcat.start();

    if (!app.getState().isAvailable()) {
      report(base, "deployment");
      return;
    }
    int port = connector.getLocalPort();
    if (!connector.getState().isAvailable() || port <= 0
        || !loopback.equals(protocol.getAddress())) {
      report(base, "startup");
      return;
    }
    report(base, Integer.toString(port));
  }

  private static void stopOrphanedGroup() {
    ProcessHandle self = ProcessHandle.current();
    // The detached JVM is the group leader while it signals its own group.
    try {
      new ProcessBuilder("/bin/sh", "-c", "kill -s KILL -- \"-$1\"",
          "grove-tomcat-stop", Long.toString(self.pid()))
          .start().waitFor(1, TimeUnit.SECONDS);
    } catch (IOException | InterruptedException ignored) { }
    self.descendants().forEach(ProcessHandle::destroyForcibly);
  }

  private static void report(Path base, String result) throws IOException {
    Path temporary = base.resolve("status.pending");
    Files.writeString(temporary, result, StandardCharsets.US_ASCII, StandardOpenOption.CREATE_NEW);
    Files.move(temporary, base.resolve("status"), StandardCopyOption.ATOMIC_MOVE);
  }

  private static class ProbeValve extends ValveBase {
    private static final Pattern UUID = Pattern.compile(
        "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}");
    private final String prefix;
    private final Path receipts;

    ProbeValve(String requestKey, Path receipts) {
      super(true);
      this.prefix = requestKey + ".";
      this.receipts = receipts;
    }

    @Override
    public void invoke(Request request, Response response) throws IOException, ServletException {
      String proof = request.getHeader("X-Grove-Tomcat-Probe");
      if (proof != null && proof.startsWith(prefix)) {
        String nonce = proof.substring(prefix.length());
        // A servlet may clear HTTP headers with response.reset() before committing.
        if (UUID.matcher(nonce).matches()) Files.createFile(receipts.resolve(nonce));
      }
      getNext().invoke(request, response);
    }
  }
}
`;
