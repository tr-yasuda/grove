// The run arguments carry all worktree values. This initialization script is fixed.
export const gradleDebugInit = String.raw`
import org.gradle.api.tasks.SourceSetContainer
import org.gradle.api.tasks.compile.JavaCompile
import org.gradle.api.tasks.testing.Test
import org.gradle.api.tasks.testing.junit.JUnitOptions
import org.gradle.api.tasks.testing.junitplatform.JUnitPlatformOptions
import org.gradle.util.GradleVersion

if (GradleVersion.current() < GradleVersion.version("7.6")) {
    throw new GradleException("Gradle test debugging requires Gradle 7.6 or newer.")
}

if (gradle.parent == null) {
    def output = new File(System.getProperty("grove.debug.output"))
    gradle.beforeProject { project ->
        def projectKey = Base64.getUrlEncoder().withoutPadding().encodeToString(project.path.getBytes("UTF-8"))
        project.layout.buildDirectory.set(new File(output, "project-" + projectKey))
    }
    gradle.projectsEvaluated {
        if (!gradle.includedBuilds.empty) {
            throw new GradleException("Grove test debugging requires a non-composite build.")
        }
        def directory = new File(System.getProperty("grove.debug.directory")).canonicalFile
        def projects = gradle.rootProject.allprojects.findAll { it.projectDir.canonicalFile == directory }
        def project = projects.size() == 1 ? projects.first() : null
        def selected = project?.tasks?.findByName(System.getProperty("grove.debug.task"))
        if (!(selected instanceof Test)) {
            throw new GradleException("The selected directory and task do not identify a Gradle Test task.")
        }
        def sourceRoot = new File(directory, "src/test/java").canonicalFile
        def source = new File(sourceRoot, System.getProperty("grove.debug.source")).canonicalFile
        def sourceSets = project.extensions.findByType(SourceSetContainer)
        def compile = project.tasks.findByName("compileTestJava")
        if (sourceSets?.findByName("test")?.java?.srcDirs?.collect { it.canonicalFile } != [sourceRoot]
            || !(compile instanceof JavaCompile)
            || !compile.source.files.contains(source)
            || !compile.source.files.every { it.canonicalFile.toPath().startsWith(sourceRoot.toPath()) }
            || !selected.testClassesDirs.files.contains(compile.destinationDirectory.get().asFile)) {
            throw new GradleException("The selected test must be compiled from the project's src/test/java directory.")
        }
        gradle.startParameter.setTaskNames([selected.path])
        gradle.taskGraph.whenReady { graph ->
            if (graph.allTasks.any { it instanceof Test && it != selected }) {
                throw new GradleException("The selected task depends on another Test task.")
            }
        }
        selected.configure {
            def className = System.getProperty("grove.debug.class")
            // Test filtering treats uppercase patterns as simple names. Limit class discovery to the reported binary name.
            setIncludes([className.replace('.', '/') + ".class"])
            setTestClassesDirs(project.files(compile.destinationDirectory))
            classpath = project.files(compile.destinationDirectory, classpath)
            if (!(options instanceof JUnitOptions || options instanceof JUnitPlatformOptions)) {
                throw new GradleException("Grove test debugging supports standard JUnit runners.")
            }
            doFirst {
                def urls = classpath.files.collect { it.toURI().toURL() } as URL[]
                new URLClassLoader(urls, ClassLoader.getPlatformClassLoader()).withCloseable { loader ->
                    def test = Class.forName(className, false, loader)
                    def compiled = compile.destinationDirectory.get().asFile.canonicalFile
                    def sourceLocation = test.protectionDomain.codeSource.location
                    if (new File(sourceLocation.toURI()).canonicalFile != compiled) {
                        throw new GradleException("The loaded test class has a different compilation directory.")
                    }
                    if (test.annotations.any { it.annotationType().name == "org.junit.runner.RunWith" }) {
                        throw new GradleException("Grove test debugging does not support custom JUnit runners.")
                    }
                }
            }
            filter {
                setIncludePatterns()
                setExcludePatterns()
                setFailOnNoMatchingTests(true)
                // A leading wildcard selects the qualified-name matcher even when a package starts uppercase.
                includeTestsMatching("*" + className + "." + System.getProperty("grove.debug.method"))
            }
            maxParallelForks = 1
            forkEvery = 0
            if (jvmArgs.any { it.startsWith("-agentlib:jdwp") || it.startsWith("-Xrunjdwp") }) {
                throw new GradleException("The selected test already configures a JDWP agent.")
            }
            jvmArgs("-Dgrove.debug.worker=" + System.getProperty("grove.debug.worker"))
            debugOptions {
                enabled = true
                host = "127.0.0.1"
                port = Integer.parseInt(System.getProperty("grove.debug.port"))
                server = false
                suspend = true
            }
            testLogging.showStandardStreams = true
            binaryResultsDirectory.set(new File(output, "binary"))
            reports.junitXml.outputLocation.set(new File(output, "xml"))
            reports.html.outputLocation.set(new File(output, "html"))
            outputs.upToDateWhen { false }
        }
    }
}
`;
