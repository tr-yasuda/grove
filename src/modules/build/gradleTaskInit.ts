import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const GRADLE_TASK_PATH_ENV = "GROVE_GRADLE_TASK_PATH_BASE64";

const script = String.raw`
import java.nio.charset.StandardCharsets

if (gradle.parent == null) {
    // Java decodes launch arguments using the native locale, which can replace unrepresentable characters.
    def encoded = System.getenv("${GRADLE_TASK_PATH_ENV}")
    def requested = encoded == null ? null : new String(Base64.getDecoder().decode(encoded), StandardCharsets.UTF_8)
    if (gradle.startParameter.taskNames != [requested]) {
        throw new GradleException("Gradle did not receive the approved task path.")
    }
    gradle.projectsEvaluated {
        // Gradle abbreviates project paths even if the task request starts with a colon.
        def lastColon = requested.lastIndexOf(':')
        def projectPath = lastColon == 0 ? ':' : requested.substring(0, lastColon)
        def project = gradle.rootProject.findProject(projectPath)
        if (project?.path != projectPath) {
            throw new GradleException("No Gradle project matches the exact path " + projectPath)
        }
        gradle.taskGraph.whenReady { graph ->
            def planned = graph.allTasks as Set
            def selected = planned.find { it.path == requested && it.project == project }
            if (gradle.startParameter.taskNames != [requested] || selected == null) {
                throw new GradleException("The Gradle execution plan does not select the approved task " + requested)
            }

            // A task chosen by abbreviation can introduce the exact path as one of its dependencies.
            def reachable = new HashSet()
            def remaining = new ArrayDeque([selected])
            while (!remaining.empty) {
                def task = remaining.removeFirst()
                if (reachable.add(task)) {
                    remaining.addAll(graph.getDependencies(task).findAll { planned.contains(it) })
                    remaining.addAll(task.finalizedBy.getDependencies(task).findAll { planned.contains(it) })
                }
            }
            if (!reachable.containsAll(planned)) {
                throw new GradleException("The Gradle execution plan includes unrelated tasks for " + requested)
            }
        }
    }
}
`;

export function createGradleTaskInit() {
  const directory = mkdtempSync(join(tmpdir(), "grove-gradle-task-init-"));
  const path = join(directory, "select-task.gradle");
  const remove = () => rmSync(directory, { recursive: true, force: true });
  try {
    writeFileSync(path, script, { mode: 0o600, flag: "wx" });
    return { path, remove };
  } catch (error) {
    remove();
    throw error;
  }
}
