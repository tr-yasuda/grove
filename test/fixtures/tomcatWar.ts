import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const testTomcatHome = process.env.GROVE_TEST_TOMCAT_HOME;

export async function createTestWar(directory: string, repository: string) {
  const contents = join(directory, "war-content");
  await mkdir(contents);
  await writeFile(join(contents, "index.html"), "Grove Tomcat sample");
  packWar(contents, join(repository, "sample.war"));
}

export async function createDiagnosticWar(
  directory: string,
  repository: string,
  tomcatHome: string,
) {
  const contents = join(directory, "war-diagnostic");
  const classes = join(contents, "WEB-INF", "classes");
  await mkdir(classes, { recursive: true });
  await mkdir(join(contents, "META-INF"));
  await writeFile(
    join(contents, "META-INF", "context.xml"),
    `
<Context>
  <Parameter name="fixture-config" value="inherited"/>
</Context>`,
  );
  await writeFile(
    join(contents, "WEB-INF", "web.xml"),
    `
<web-app xmlns="https://jakarta.ee/xml/ns/jakartaee" version="6.0">
  <env-entry>
    <env-entry-name>fixture-resource</env-entry-name>
    <env-entry-type>java.lang.String</env-entry-type>
    <env-entry-value>declared</env-entry-value>
  </env-entry>
</web-app>`,
  );
  const sleep = execFileSync("/bin/sh", ["-c", "command -v sleep"], {
    encoding: "utf8",
  }).trim();
  const childRelease = join(directory, "release-tomcat-child");
  const waitForRelease = 'while [ ! -f "$1" ]; do "$2" 0.05; done';
  const source = join(directory, "StatusServlet.java");
  await writeFile(
    source,
    `
import java.io.IOException;
import javax.naming.InitialContext;
import javax.naming.NamingException;
import jakarta.servlet.annotation.WebServlet;
import jakarta.servlet.http.*;

@WebServlet(value="/", loadOnStartup=1)
public class StatusServlet extends HttpServlet {
  @Override public void init() { System.out.println("test-fixture-started port=1"); }
  @Override protected void doGet(HttpServletRequest request, HttpServletResponse response) throws IOException {
    response.reset();
    response.setStatus(503);
    response.setContentType("text/plain");
    var out = response.getWriter();
    out.println("env=" + System.getenv("GROVE_TEST_TOMCAT_SECRET"));
    out.println("jvm=" + System.getProperty("grove.test.injected"));
    out.println("context=" + getServletContext().getInitParameter("fixture-config"));
    try {
      out.println(new InitialContext().lookup("java:comp/env/fixture-resource"));
    } catch (NamingException expected) {
      out.println("naming=disabled");
    }
    out.println("base=" + System.getProperty("catalina.base"));
    out.println("home=" + System.getProperty("user.home"));
    if ("yes".equals(request.getParameter("child"))) {
      var descendant = new ProcessBuilder(
          "/bin/sh", "-c", ${JSON.stringify(waitForRelease)}, "grove-tomcat-fixture-child",
          ${JSON.stringify(childRelease)}, ${JSON.stringify(sleep)}).inheritIO().start();
      out.println("child-alive=" + descendant.isAlive());
    }

  }
}`,
  );
  execFileSync("javac", [
    "-cp",
    join(tomcatHome, "lib", "servlet-api.jar"),
    "-d",
    classes,
    source,
  ]);
  packWar(contents, join(repository, "diagnostic.war"));
  return { releaseChild: () => writeFile(childRelease, "") };
}

export async function createFailedWar(directory: string, repository: string) {
  const contents = join(directory, "war-failed");
  await mkdir(join(contents, "WEB-INF"), { recursive: true });
  await writeFile(join(contents, "WEB-INF", "web.xml"), "<web-app><broken>");
  packWar(contents, join(repository, "broken.war"));
}

function packWar(contents: string, war: string) {
  execFileSync("jar", [
    "--create",
    "--file",
    war,
    "--no-manifest",
    "-C",
    contents,
    ".",
  ]);
}

export async function createTomcatProcessFixture(directory: string) {
  const jdk = join(directory, "fixture-jdk");
  const bin = join(jdk, "bin");
  const home = join(directory, "fixture-tomcat");
  const exitMarker = join(directory, "fixture-exit");
  const quote = (text: string) => "'" + text.replaceAll("'", "'\\''") + "'";
  const [move, link, sleep] = ["mv", "ln", "sleep"].map((utility) => {
    const path = execFileSync(
      "/bin/sh",
      ["-c", 'command -v "$1"', "fixture", utility],
      {
        encoding: "utf8",
      },
    ).trim();
    return quote(path);
  });
  await mkdir(bin, { recursive: true });
  await mkdir(join(jdk, "lib"));
  await writeFile(
    join(jdk, "release"),
    'JAVA_VERSION="21"\nMODULES="jdk.compiler jdk.jdi"\n',
  );
  await writeFile(join(jdk, "lib", "modules"), "test fixture");
  await writeFile(
    join(bin, "java"),
    `#!/bin/sh
IFS= read -r result < application.war
case "$result" in
  exit) exit 1 ;;
  resist-term)
    trap '' TERM
    printf '45678' > status.pending ;;
  exits)
    printf '45678' > status.pending ;;
  linked)
    printf '65500' > status.pending
    ${link} -s status.pending status
    while IFS= read -r input; do :; done
    exit 0 ;;
  waiting)
    printf 'fixture waiting for stop\n'
    while IFS= read -r input; do :; done
    exit 0 ;;
  *) printf '%s' "$result" > status.pending ;;
esac
${move} status.pending status
printf 'fixture directory=%s\\nfixture pid=%s fixture process: %s\\n' "$PWD" "$$" "$result"
if [ "$result" = exits ]; then
  while [ ! -f ${quote(exitMarker)} ]; do ${sleep} 0.05; done
  exit 1
fi
while IFS= read -r input; do :; done
`,
    { mode: 0o700 },
  );
  await mkdir(join(home, "bin"), { recursive: true });
  await mkdir(join(home, "lib"));
  await writeFile(
    join(home, "RELEASE-NOTES"),
    "Apache Tomcat Version 10.1.63\n",
  );
  await writeFile(join(home, "bin", "tomcat-juli.jar"), "test fixture");
  await writeFile(join(home, "lib", "catalina.jar"), "test fixture");
  return { bin, home, exitMarker };
}
