import { basename } from "node:path";
import { openScriptSnapshot, SCRIPT_SOURCE_FD } from "./scriptSnapshot.ts";

// The JVM can decode native arguments using a non-UTF-8 locale, and Groovy 4
// expands @files on its command line. Send user input through the descriptor.
export const groovyLauncher = `
System.setOut(new PrintStream(System.out, true, 'UTF-8'))
System.setErr(new PrintStream(System.err, true, 'UTF-8'))
new File('/dev/fd/${SCRIPT_SOURCE_FD}').withReader('UTF-8') { reader ->
    def request = new groovy.json.JsonSlurper().parseText(reader.readLine())
    // Match GroovyShell.run(File, ...) so the context loader can find script classes.
    def shell = new GroovyShell(getClass().classLoader)
    Thread.currentThread().contextClassLoader = shell.classLoader
    shell.run(reader, request.name, request.args as String[])
}
`;

export function openGroovySnapshot(
  path: string,
  args: string[],
  bytes: Buffer,
) {
  const header = JSON.stringify({ name: basename(path), args }) + "\n";
  return openScriptSnapshot(Buffer.concat([Buffer.from(header), bytes]));
}
