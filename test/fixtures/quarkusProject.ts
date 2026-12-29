import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const quarkusVersion = "3.40.1";
export const quarkusSource = "src/main/java/example/GreetingResource.java";

export function quarkusPom() {
  return `<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion>
  <groupId>example</groupId>
  <artifactId>grove-quarkus-fixture</artifactId>
  <version>1.0.0</version>
  <properties>
    <maven.compiler.release>17</maven.compiler.release>
    <quarkus.platform.group-id>io.quarkus.platform</quarkus.platform.group-id>
    <quarkus.platform.version>${quarkusVersion}</quarkus.platform.version>
    <project.build.sourceEncoding>UTF-8</project.build.sourceEncoding>
  </properties>
  <dependencyManagement><dependencies><dependency>
    <groupId>\${quarkus.platform.group-id}</groupId>
    <artifactId>quarkus-bom</artifactId>
    <version>\${quarkus.platform.version}</version>
    <type>pom</type><scope>import</scope>
  </dependency></dependencies></dependencyManagement>
  <dependencies><dependency>
    <groupId>io.quarkus</groupId>
    <artifactId>quarkus-rest</artifactId>
  </dependency><dependency>
    <groupId>io.quarkus</groupId>
    <artifactId>quarkus-smallrye-health</artifactId>
  </dependency></dependencies>
  <build><plugins>
    <plugin>
      <groupId>\${quarkus.platform.group-id}</groupId>
      <artifactId>quarkus-maven-plugin</artifactId>
      <version>\${quarkus.platform.version}</version>
      <extensions>true</extensions>
      <executions><execution><goals>
        <goal>build</goal><goal>generate-code</goal><goal>generate-code-tests</goal>
      </goals></execution></executions>
    </plugin>
    <plugin>
      <groupId>org.apache.maven.plugins</groupId>
      <artifactId>maven-compiler-plugin</artifactId>
      <version>3.14.1</version>
    </plugin>
  </plugins></build>
</project>
`;
}

export async function writeQuarkusProject(repository: string, port: number) {
  await mkdir(join(repository, "src/main/java/example"), { recursive: true });
  await mkdir(join(repository, "src/main/resources"), { recursive: true });
  await writeFile(join(repository, "pom.xml"), quarkusPom());
  await writeFile(join(repository, ".gitignore"), "target/\n");
  await writeFile(
    join(repository, "greeting.http"),
    `GET http://127.0.0.1:${port}/greeting\n`,
  );
  await writeFile(
    join(repository, quarkusSource),
    `package example;
import jakarta.ws.rs.GET;
import jakarta.ws.rs.Path;
@Path("/greeting")
public class GreetingResource {
    @GET
    public String greeting() {
        return "greeting before save";
    }
}
`,
  );
  await writeFile(
    join(repository, "src/main/resources/application.properties"),
    `quarkus.http.port=${port}
quarkus.http.host=0.0.0.0
quarkus.management.enabled=true
quarkus.management.port=0
quarkus.management.host=0.0.0.0
quarkus.banner.enabled=false
`,
  );
}
