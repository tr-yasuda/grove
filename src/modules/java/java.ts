import { execFile, type ExecFileException } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { readBytes } from "../../git.ts";
import {
  jakartaRestParser,
  readJakartaRestResult,
  type JakartaRestResult,
} from "./jakartaRestParser.ts";
import {
  javaHttpSyntax,
  MAX_JAVA_HTTP_SOURCE_BYTES,
} from "./javaHttpSyntax.ts";
import {
  micronautHttpParser,
  readMicronautHttpResult,
  type MicronautHttpResult,
} from "./micronautHttpParser.ts";
import { springHttpSyntax } from "./springHttpSyntax.ts";
import {
  openFeignParser,
  readOpenFeignResult,
  type OpenFeignResult,
} from "./openFeignParser.ts";
import {
  readSpringMvcResult,
  springMvcParser,
  type SpringMvcResult,
} from "./springMvcParser.ts";
import {
  JAVA_STRUCTURE_INPUT_MAX_BYTES,
  javaStructureParser,
  readJavaStructure,
  type JavaStructureResult,
} from "./javaStructureParser.ts";
import {
  JAVA_CODE_PATTERN_MAX_EXPRESSION_BYTES,
  JAVA_CODE_PATTERN_MAX_SOURCE_BYTES,
  readJavaCodePattern,
  type JavaCodePatternQuery,
  type JavaCodePatternResult,
} from "./javaCodePatternContract.ts";
import {
  javaBundleReferenceParser,
  MAX_JAVA_BUNDLE_SOURCE_BYTES,
  readJavaBundleLiteral,
  type JavaBundleLiteral,
} from "./javaBundleReferenceParser.ts";
import { javaCodePatternParser } from "./javaCodePatternParser.ts";
import {
  JAVA_VALUE_FLOW_MAX_SOURCE_BYTES,
  javaValueFlowQuery,
  readJavaValueFlow,
  type JavaValueFlowQuery,
  type JavaValueFlowResult,
} from "./javaValueFlowContract.ts";
import { javaValueFlowParser } from "./javaValueFlowParser.ts";
import {
  readSpringRepositoryUnit,
  springRepositoryParser,
} from "./springRepositoryParser.ts";
import {
  readSpringModulithUnit,
  springModulithParser,
} from "./springModulithParser.ts";
import { beanValidationParser } from "./beanValidationParser.ts";

import {
  jpaParser,
  MAX_JPA_SOURCE_BYTES,
  readJpaDeclarations,
  type JpaResult,
} from "./jpaDeclarations.ts";

import {
  fxmlControllerParser,
  readFxmlDeclarations,
} from "./fxml/javaDeclarations.ts";

import {
  javaExternalizationParser,
  readJavaExternalizationCandidate,
  type JavaExternalizationCandidate,
} from "./javaExternalizationParser.ts";

import {
  javaTypeDeclarations,
  readJavaTypeDeclarations,
} from "./javaTypeDeclarations.ts";

const exec = promisify(execFile);
export const JAVA_PROCESS_TIMEOUT_MS = 20_000;
const MAX_JAVA_DIAGNOSTIC_ERRORS = 100;
const MAX_JAVA_OUTPUT_BYTES = 8 * 1024 * 1024;
const MAX_JAVA_FILE_BYTES = 8 * 1024 * 1024;
const JAVA_REQUIRED = "JDK 17 以降の java を PATH に追加してください。";

// Only this constant source is launched. Input.java is passed to javac as data.
type JavaParseMode =
  | JavaInspectionMode
  | "spring-mvc"
  | "openfeign"
  | "jakarta-rest"
  | "micronaut-http"
  | "structure"
  | "jpa"
  | "code-pattern"
  | "value-flow"
  | "fxml"
  | "type-declarations"
  | "spring-repository"
  | "spring-modulith"
  | "bundle-reference"
  | "externalize";

export class JavaUnavailable extends Error {}
export class JavaAnalysisOutputLimit extends Error {}
export class JavaAnalysisTimeout extends Error {}
class JavaProcessFailed extends Error {}

const rejectSyntaxErrors = String.raw`
      if (diagnostics.getDiagnostics().stream().anyMatch(d -> d.getKind() == Diagnostic.Kind.ERROR)) {
        System.out.println("syntax");
        return;
      }
`;
const inspectSpringMvc = String.raw`
      ${rejectSyntaxErrors}
      for (var unit : units) new SpringMvcParser(unit, Trees.instance(task).getSourcePositions()).printEndpoints();
`;
const inspectOpenFeign = String.raw`
      ${rejectSyntaxErrors}
      for (var unit : units) new OpenFeignParser(unit, Trees.instance(task).getSourcePositions()).printEndpoints();
`;
const inspectMicronautHttp = String.raw`
      ${rejectSyntaxErrors}
      for (var unit : units) new MicronautHttpParser(unit, Trees.instance(task).getSourcePositions()).printEndpoints();
`;
const inspectJakartaRest = String.raw`
      ${rejectSyntaxErrors}
      for (var unit : units) new JakartaRestParser(unit, Trees.instance(task).getSourcePositions()).printEndpoints();
`;
const inspectJpa = String.raw`
      ${rejectSyntaxErrors}
      for (var unit : units) new JpaParser(unit, Trees.instance(task).getSourcePositions()).printDeclarations(args.length == 3);
`;
const inspectTypeDeclarations = String.raw`
      ${rejectSyntaxErrors}
      for (var unit : units) JavaTypeDeclarations.print(unit, Trees.instance(task).getSourcePositions());
`;
const inspectFxml = String.raw`
      ${rejectSyntaxErrors}
      var controller = Files.readString(Path.of("Controller.txt"));
      for (var unit : units) new FxmlControllerParser(unit, Trees.instance(task).getSourcePositions(), controller).printDeclarations();
`;
const inspectSpringRepository = String.raw`
      ${rejectSyntaxErrors}
      for (var unit : units) new SpringRepositoryParser(unit, Trees.instance(task).getSourcePositions(), source).printUnit();
`;
const inspectSpringModulith = String.raw`
      ${rejectSyntaxErrors}
      for (var unit : units) SpringModulithParser.print(unit, Trees.instance(task).getSourcePositions());
`;
const inspectStructure = String.raw`
      if (diagnostics.getDiagnostics().stream().anyMatch(d -> d.getKind() == Diagnostic.Kind.ERROR)) {
        System.out.println("syntax");
        return;
      }
      System.out.println("declarations");
      for (var unit : units) {
        new JavaStructureParser(unit, Trees.instance(task).getSourcePositions(), source.length()).printDeclarations();
      }
`;
const inspectBundleReference = String.raw`
      ${rejectSyntaxErrors}
      var offset = Integer.parseInt(Files.readString(Path.of("Offset.txt")));
      task.analyze();
      for (var unit : units) new JavaBundleReferenceParser(unit, task, offset).printReference();
`;
const inspectExternalization = String.raw`
      ${rejectSyntaxErrors}
      var selection = Files.readString(Path.of("Offset.txt")).split(" ");
      task.analyze();
      for (var unit : units) new JavaExternalizationParser(unit, task, source,
          Integer.parseInt(selection[0]), Integer.parseInt(selection[1])).printCandidate();
`;
const inspectCodePattern = String.raw`
      if (diagnostics.getDiagnostics().stream().anyMatch(d -> d.getKind() == Diagnostic.Kind.ERROR)) {
        System.out.println("source-syntax");
        return;
      }
      for (var unit : units) JavaCodePatternParser.print(unit, Trees.instance(task).getSourcePositions(), source, directory);
`;
const inspectValueFlow = String.raw`
      if (diagnostics.getDiagnostics().stream().anyMatch(d -> d.getKind() == Diagnostic.Kind.ERROR)) {
        System.out.println("source-syntax");
        return;
      }
      var offset = Integer.parseInt(Files.readString(directory.resolve("Offset.txt")));
      task.analyze();
      // At the javac error cap, an earlier method can hide errors in the selected method.
      if (diagnostics.getDiagnostics().stream().filter(d -> d.getKind() == Diagnostic.Kind.ERROR)
          .count() >= ${MAX_JAVA_DIAGNOSTIC_ERRORS}) {
        System.out.println("unresolved");
        return;
      }
      for (var unit : units) JavaValueFlowParser.print(task, unit, diagnostics, source, offset);
`;
const inspectDiagnostics = String.raw`
      if (args[1].equals("types")) task.analyze();
      for (var d : diagnostics.getDiagnostics()) {
        if (d.getKind() != Diagnostic.Kind.ERROR) continue;
        String message = d.getMessage(locale).replaceAll("[\\r\\n\\t]+", " ");
        System.out.println(d.getPosition() + "\t" + message);
      }
`;

const inspectBeanValidation = String.raw`
      if (diagnostics.getDiagnostics().stream().anyMatch(d -> d.getKind() == Diagnostic.Kind.ERROR)) {
        ${inspectDiagnostics}
      } else {
        var positions = Trees.instance(task).getSourcePositions();
        for (var unit : units) new BeanValidationParser(unit, positions, locale).printFindings();
      }
`;

const inspectJava = {
  syntax: inspectDiagnostics,
  types: inspectDiagnostics,
  "bean-validation": inspectBeanValidation,
  "spring-mvc": inspectSpringMvc,
  openfeign: inspectOpenFeign,
  "jakarta-rest": inspectJakartaRest,
  "micronaut-http": inspectMicronautHttp,
  jpa: inspectJpa,
  fxml: inspectFxml,
  "type-declarations": inspectTypeDeclarations,
  "spring-repository": inspectSpringRepository,
  "spring-modulith": inspectSpringModulith,
  structure: inspectStructure,
  "code-pattern": inspectCodePattern,
  "value-flow": inspectValueFlow,
  "bundle-reference": inspectBundleReference,
  externalize: inspectExternalization,
};

function parser(mode: JavaParseMode) {
  // javac の定数畳み込みで連結した文字列が単一のリテラルになり、構文検索の範囲や
  // 注釈の引数、翻訳キーを誤って判定する。
  const bundleAnalysis = mode === "bundle-reference" || mode === "externalize";
  const httpAnalysis = [
    "spring-mvc",
    "openfeign",
    "jakarta-rest",
    "micronaut-http",
  ].includes(mode);
  const preserveStringExpressions =
    mode === "code-pattern" ||
    mode === "value-flow" ||
    mode === "spring-modulith" ||
    bundleAnalysis ||
    mode === "jakarta-rest" ||
    mode === "micronaut-http"
      ? ', "-XDallowStringFolding=false"'
      : "";
  const inspect = String.raw`var units = task.parse(); ${inspectJava[mode]}`;
  const boundedInspect =
    mode === "code-pattern" || mode === "value-flow"
      ? String.raw`
      try {
        ${inspect}
      } catch (RuntimeException | StackOverflowError error) {
        // Some javac versions wrap parser stack exhaustion in RuntimeException.
        if (!(error instanceof StackOverflowError) && !(error.getCause() instanceof StackOverflowError)) throw error;
        System.out.println("depth-limit");
      }
`
      : inspect;
  return String.raw`
import com.sun.source.tree.*;
import com.sun.source.util.*;
${bundleAnalysis || mode === "value-flow" ? "import javax.lang.model.element.*;\nimport javax.lang.model.type.*;" : ""}
import javax.tools.*;
import java.util.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

class GroveParser {
  public static void main(String[] args) throws Exception {
    var locale = args[0].equals("en") ? Locale.ENGLISH : Locale.JAPANESE;
    if (args.length == 2) {
      inspect(args, locale, Path.of(""));
    } else {
      for (var index = 0; index < Integer.parseInt(args[2]); index++) {
        inspect(args, locale, Path.of(Integer.toString(index)));
        System.out.println("--end-source--");
      }
    }
  }

  private static void inspect(String[] args, Locale locale, Path directory) throws Exception {
    var compiler = ToolProvider.getSystemJavaCompiler();
    var diagnostics = new DiagnosticCollector<JavaFileObject>();
    try (var files = compiler.getStandardFileManager(diagnostics, locale, StandardCharsets.UTF_8)) {
      var source = Files.readString(directory.resolve("Input.java"));
      var task = task(compiler, files, diagnostics, Files.readString(directory.resolve("Name.txt")), source);
      ${boundedInspect}
    }
  }

  static JavacTask task(JavaCompiler compiler, StandardJavaFileManager files,
      DiagnosticCollector<JavaFileObject> diagnostics, String name, String source) throws Exception {
    files.setLocationFromPaths(StandardLocation.CLASS_PATH, List.of());
    files.setLocationFromPaths(StandardLocation.SOURCE_PATH, List.of());
    var uri = new java.net.URI("memory", null, "/" + name, null);
    var input = new SimpleJavaFileObject(uri, JavaFileObject.Kind.SOURCE) {
      public CharSequence getCharContent(boolean ignoreEncodingErrors) { return source; }
    };
    // For module-info.java, javac checks source membership via contains().
    // The standard file manager cannot convert the in-memory input to a Path.
    var manager = new ForwardingJavaFileManager<>(files) {
      @Override public boolean contains(Location location, FileObject file) throws java.io.IOException {
        if (uri.equals(file.toUri())) return location == StandardLocation.SOURCE_PATH;
        return super.contains(location, file);
      }
    };
    return (JavacTask) compiler.getTask(null, manager, diagnostics,
        List.of("-proc:none", "-Xmaxerrs", "${MAX_JAVA_DIAGNOSTIC_ERRORS}"${preserveStringExpressions}), null, List.of(input));
  }
}
${httpAnalysis ? javaHttpSyntax : ""}
${mode === "spring-mvc" || mode === "openfeign" ? springHttpSyntax : ""}
${mode === "spring-mvc" ? springMvcParser : ""}
${mode === "openfeign" ? openFeignParser : ""}
${mode === "jakarta-rest" ? jakartaRestParser : ""}
${mode === "micronaut-http" ? micronautHttpParser : ""}
${mode === "bean-validation" ? beanValidationParser : ""}
${mode === "structure" ? javaStructureParser : ""}
${mode === "jpa" ? jpaParser : ""}
${mode === "code-pattern" ? javaCodePatternParser : ""}
${mode === "value-flow" ? javaValueFlowParser : ""}
${bundleAnalysis ? javaBundleReferenceParser : ""}
${mode === "externalize" ? javaExternalizationParser : ""}
${mode === "fxml" ? fxmlControllerParser : ""}
${mode === "type-declarations" ? javaTypeDeclarations : ""}
${mode === "spring-repository" ? springRepositoryParser : ""}
${mode === "spring-modulith" ? springModulithParser : ""}
`;
}

export async function inJavaScratchDirectory<T>(
  fn: (dir: string) => Promise<T>,
) {
  const dir = await mkdtemp(join(tmpdir(), "grove-java-"));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function runJavaAnalysis(
  cwd: string,
  args: string[],
  signal?: AbortSignal,
) {
  const env = { ...process.env };
  for (const variable of [
    "CLASSPATH",
    "JAVA_TOOL_OPTIONS",
    "JDK_JAVA_OPTIONS",
    "_JAVA_OPTIONS",
  ])
    delete env[variable];
  const execution = exec(
    "java",
    ["-Xmx256m", "-Dfile.encoding=UTF-8", "-Dstdout.encoding=UTF-8", ...args],
    {
      cwd,
      env,
      signal,
      timeout: JAVA_PROCESS_TIMEOUT_MS,
      killSignal: "SIGKILL",
      windowsHide: true,
      maxBuffer: MAX_JAVA_OUTPUT_BYTES,
    },
  );
  // execFile can reject as soon as cancellation is requested. Keep the analysis
  // slot and staged source until the child and its output streams have closed.
  const closed =
    signal &&
    new Promise<void>((resolve) =>
      execution.child.once("close", () => resolve()),
    );
  try {
    return (await execution).stdout;
  } catch (error) {
    signal?.throwIfAborted();
    const err = error as ExecFileException;
    if (err.code === "ENOENT")
      throw new JavaUnavailable("Java が見つかりません。" + JAVA_REQUIRED);
    if (err.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
      throw new JavaAnalysisOutputLimit("解析結果が 8 MiB を超えました。");
    if (err.killed)
      throw new JavaAnalysisTimeout("Java の解析がタイムアウトしました。");
    const message = `Java の解析に失敗しました。JDK と対象ファイルを確認してください。\n${err.message}`;
    if (typeof err.code === "number") throw new JavaProcessFailed(message);
    throw Error(message);
  } finally {
    await closed;
  }
}
export const javaSourceName = z
  .string()
  .max(255)
  .regex(/^[^/\\\0]+\.java$/i, "Java ファイル名が無効です。");

export const javaInspection = z.strictObject({
  fileName: javaSourceName,
  locale: z.enum(["ja", "en"]),
  mode: z.enum(["syntax", "types", "bean-validation"]),
});
export type JavaInspectionMode = z.infer<typeof javaInspection>["mode"];
export async function diagnose(
  text: string,
  options?: z.infer<typeof javaInspection>,
): Promise<{ line: number; column: number; message: string }[]> {
  if (Buffer.byteLength(text) > MAX_JAVA_FILE_BYTES)
    throw Error("8 MiB を超える Java ファイルは解析できません。");
  const { locale, fileName, mode } = javaInspection.parse(
    options ?? { locale: "ja", fileName: "Input.java", mode: "syntax" },
  );
  const output = await parseJava(text, fileName, locale, mode);
  // Monaco uses UTF-16 offsets. javac's visual columns would expand tabs.
  const starts = [0];
  for (const match of text.matchAll(/\r\n?|\n/g))
    starts.push(match.index + match[0].length);
  return output
    .split(/\r?\n/)
    .filter(Boolean)
    .map((row) => {
      const sep = row.indexOf("\t");
      const offset = Number(row.slice(0, sep));
      if (sep < 1 || !Number.isInteger(offset))
        throw Error("Java の診断結果を読み取れませんでした。");
      const pos = Math.max(0, offset);
      let low = 0,
        high = starts.length;
      while (low + 1 < high) {
        const middle = (low + high) >>> 1;
        if (starts[middle] <= pos) low = middle;
        else high = middle;
      }
      return {
        line: low + 1,
        column: pos - starts[low] + 1,
        message: row.slice(sep + 1),
      };
    });
}

async function stageJavaInput(
  directory: string,
  text: string,
  fileName: string,
) {
  await writeFile(join(directory, "Input.java"), text);
  await writeFile(join(directory, "Name.txt"), fileName);
}

async function parseJava(
  text: string,
  fileName: string,
  locale: "ja" | "en",
  mode: Exclude<
    JavaParseMode,
    "fxml" | "spring-repository" | "spring-modulith" | "type-declarations"
  >,
  signal?: AbortSignal,
  stage?: (dir: string) => Promise<void>,
) {
  signal?.throwIfAborted();
  return inJavaScratchDirectory(async (dir) => {
    await writeFile(join(dir, "GroveParser.java"), parser(mode));
    await stageJavaInput(dir, text, fileName);
    await stage?.(dir);
    signal?.throwIfAborted();
    const args = ["GroveParser.java", locale, mode];
    if (
      mode !== "structure" &&
      mode !== "code-pattern" &&
      mode !== "value-flow" &&
      mode !== "bundle-reference" &&
      mode !== "externalize"
    )
      return runJavaAnalysis(dir, args, signal);

    return runJavaSourceAnalysis(dir, args, signal);
  });
}

type JavaProjectSource = { content: string; fileName: string };
type JavaProjectCheck =
  | {
      mode:
        | "jpa"
        | "spring-repository"
        | "spring-modulith"
        | "type-declarations";
    }
  | { mode: "fxml"; controller: string };

async function parseJavaProject(
  sources: readonly JavaProjectSource[],
  check: JavaProjectCheck,
  signal?: AbortSignal,
) {
  if (!sources.length) return [];
  return inJavaScratchDirectory(async (directory) => {
    await writeFile(join(directory, "GroveParser.java"), parser(check.mode));
    if (check.mode === "fxml")
      await writeFile(join(directory, "Controller.txt"), check.controller);
    for (const [index, { content, fileName }] of sources.entries()) {
      signal?.throwIfAborted();
      const sourceDirectory = join(directory, String(index));
      await mkdir(sourceDirectory);
      await stageJavaInput(
        sourceDirectory,
        content.replace(/^\ufeff/, ""),
        javaSourceName.parse(fileName),
      );
    }
    signal?.throwIfAborted();
    const args = ["GroveParser.java", "en", check.mode, String(sources.length)];
    const output =
      check.mode === "spring-modulith" || check.mode === "type-declarations"
        ? await runJavaSourceAnalysis(directory, args, signal)
        : await runJavaAnalysis(directory, args, signal);
    const results = output.split(/^--end-source--\r?\n/gm);
    if (results.pop() !== "" || results.length !== sources.length)
      throw Error("Java の作業ツリー解析結果を読み取れませんでした。");
    return results;
  });
}

export async function javaJpaProjectDeclarations(
  sources: readonly JavaProjectSource[],
  signal?: AbortSignal,
): Promise<JpaResult[]> {
  return (await parseJavaProject(sources, { mode: "jpa" }, signal)).map(
    readJpaDeclarations,
  );
}

export async function javaSpringModulithSources(
  sources: readonly JavaProjectSource[],
  signal: AbortSignal,
) {
  try {
    const results = await parseJavaProject(
      sources,
      { mode: "spring-modulith" },
      signal,
    );
    return {
      kind: "parsed" as const,
      units: results.map((output, index) =>
        readSpringModulithUnit(
          output,
          sources[index].content.replace(/^\ufeff/, "").length,
        ),
      ),
    };
  } catch (error) {
    if (error instanceof JavaUnavailable) return { kind: "jdk" as const };
    throw error;
  }
}

export async function javaSpringRepositorySources(
  sources: readonly JavaProjectSource[],
  signal?: AbortSignal,
) {
  return (
    await parseJavaProject(sources, { mode: "spring-repository" }, signal)
  ).map(readSpringRepositoryUnit);
}

export async function findJavaFxmlDeclarations(
  sources: readonly JavaProjectSource[],
  controller: string,
  signal: AbortSignal,
) {
  return (
    await parseJavaProject(sources, { mode: "fxml", controller }, signal)
  ).map(readFxmlDeclarations);
}

export async function runSingleScanJavaAnalysis(
  directory: string,
  args: string[],
  signal: AbortSignal,
) {
  // Limit JIT warmup for a JVM that exits after scanning one snapshot.
  const option = "-XX:TieredStopAtLevel=1";
  try {
    return await runJavaAnalysis(directory, [option, ...args], signal);
  } catch (error) {
    if (!(error instanceof JavaProcessFailed)) throw error;
    // Some JVMs reject HotSpot options. Probe without running the scanner again.
    signal.throwIfAborted();
    try {
      await runJavaAnalysis(directory, [option, "-version"], signal);
    } catch (probeError) {
      if (!(probeError instanceof JavaProcessFailed)) throw probeError;
      signal.throwIfAborted();
      return runJavaAnalysis(directory, args, signal);
    }
    throw error;
  }
}

export async function runJavaSourceAnalysis(
  directory: string,
  args: string[],
  signal?: AbortSignal,
) {
  try {
    return await runJavaAnalysis(
      directory,
      ["--source", "17", ...args],
      signal,
    );
  } catch (error) {
    if (
      error instanceof JavaProcessFailed &&
      !(await hasSourceCompiler(directory, signal))
    )
      throw new JavaUnavailable(JAVA_REQUIRED);
    throw error;
  }
}

export async function findJavaTypeDeclarations(
  sources: readonly JavaProjectSource[],
  signal: AbortSignal,
) {
  return (
    await parseJavaProject(sources, { mode: "type-declarations" }, signal)
  ).map(readJavaTypeDeclarations);
}

async function hasSourceCompiler(dir: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  try {
    const description = await runJavaAnalysis(
      dir,
      ["--describe-module", "jdk.compiler"],
      signal,
    );
    const compilerModule = /^jdk\.compiler(?:@(\d+)\S*)?(?:\s|$)/.exec(
      description,
    );
    return (
      !!compilerModule &&
      (!compilerModule[1] || Number(compilerModule[1]) >= 17)
    );
  } catch (error) {
    if (error instanceof JavaUnavailable || error instanceof JavaProcessFailed)
      return false;
    throw error;
  }
}

export async function springMvcEndpoints(
  text: string,
  fileName: string,
  signal?: AbortSignal,
): Promise<SpringMvcResult> {
  const name = javaSourceName.parse(fileName);
  if (Buffer.byteLength(text) > MAX_JAVA_HTTP_SOURCE_BYTES)
    return { kind: "tooLarge" };
  return readSpringMvcResult(
    await parseJava(text, name, "en", "spring-mvc", signal),
  );
}

export async function openFeignEndpoints(
  text: string,
  fileName: string,
  signal?: AbortSignal,
): Promise<OpenFeignResult> {
  const name = javaSourceName.parse(fileName);
  if (Buffer.byteLength(text) > MAX_JAVA_HTTP_SOURCE_BYTES)
    return { kind: "tooLarge" };
  return readOpenFeignResult(
    await parseJava(text, name, "en", "openfeign", signal),
  );
}

export async function jakartaRestEndpoints(
  text: string,
  fileName: string,
  signal?: AbortSignal,
): Promise<JakartaRestResult> {
  const name = javaSourceName.parse(fileName);
  if (Buffer.byteLength(text) > MAX_JAVA_HTTP_SOURCE_BYTES)
    return { kind: "tooLarge" };
  return readJakartaRestResult(
    await parseJava(text, name, "en", "jakarta-rest", signal),
  );
}

export async function micronautHttpEndpoints(
  text: string,
  fileName: string,
  signal?: AbortSignal,
): Promise<MicronautHttpResult> {
  const name = javaSourceName.parse(fileName);
  if (Buffer.byteLength(text) > MAX_JAVA_HTTP_SOURCE_BYTES)
    return { kind: "tooLarge" };
  return readMicronautHttpResult(
    await parseJava(text, name, "en", "micronaut-http", signal),
  );
}

export async function javaJpaDeclarations(
  text: string,
  fileName: string,
  signal?: AbortSignal,
): Promise<JpaResult> {
  const name = javaSourceName.parse(fileName);
  if (Buffer.byteLength(text) > MAX_JPA_SOURCE_BYTES)
    return { kind: "tooLarge" };
  return readJpaDeclarations(await parseJava(text, name, "en", "jpa", signal));
}

export async function javaFileStructure(
  text: string,
  fileName: string,
  signal?: AbortSignal,
): Promise<JavaStructureResult> {
  const name = javaSourceName.parse(fileName);
  if (Buffer.byteLength(text) > JAVA_STRUCTURE_INPUT_MAX_BYTES)
    return { kind: "limit" };
  try {
    const output = await parseJava(text, name, "en", "structure", signal);
    return readJavaStructure(output, text.length);
  } catch (error) {
    if (error instanceof JavaUnavailable) return { kind: "jdk" };
    throw error;
  }
}

export async function inspectJavaBundleLiteral(
  text: string,
  fileName: string,
  offset: number,
  signal?: AbortSignal,
): Promise<JavaBundleLiteral> {
  const name = javaSourceName.parse(fileName);
  if (Buffer.byteLength(text) > MAX_JAVA_BUNDLE_SOURCE_BYTES)
    return { kind: "limit" };
  try {
    return readJavaBundleLiteral(
      await parseJava(
        text,
        name,
        "en",
        "bundle-reference",
        signal,
        async (directory) => {
          await writeFile(join(directory, "Offset.txt"), String(offset));
        },
      ),
    );
  } catch (error) {
    if (error instanceof JavaUnavailable) return { kind: "jdk" };
    if (error instanceof JavaProcessFailed)
      throw Error("Java の翻訳参照を解析できませんでした。");
    throw error;
  }
}

export async function inspectJavaExternalization(
  text: string,
  fileName: string,
  start: number,
  end: number,
  signal?: AbortSignal,
): Promise<JavaExternalizationCandidate> {
  const name = javaSourceName.parse(fileName);
  if (Buffer.byteLength(text) > MAX_JAVA_BUNDLE_SOURCE_BYTES)
    return { kind: "limit" };
  try {
    return readJavaExternalizationCandidate(
      await parseJava(
        text,
        name,
        "en",
        "externalize",
        signal,
        async (directory) => {
          await writeFile(join(directory, "Offset.txt"), `${start} ${end}`);
        },
      ),
    );
  } catch (error) {
    if (error instanceof JavaUnavailable) return { kind: "jdk" };
    if (error instanceof JavaProcessFailed)
      throw Error("Java の文字列を解析できませんでした。");
    throw error;
  }
}

export async function inspectJavaCodePattern(
  fileName: string,
  query: JavaCodePatternQuery,
  signal?: AbortSignal,
): Promise<JavaCodePatternResult> {
  const name = javaSourceName.parse(fileName);
  const { text, pattern, replace } = query;
  if (
    Buffer.byteLength(text) > JAVA_CODE_PATTERN_MAX_SOURCE_BYTES ||
    Buffer.byteLength(pattern) > JAVA_CODE_PATTERN_MAX_EXPRESSION_BYTES ||
    (replace &&
      Buffer.byteLength(replace.expression) >
        JAVA_CODE_PATTERN_MAX_EXPRESSION_BYTES)
  ) {
    return { kind: "limit" };
  }
  const loneSurrogate = /[\uD800-\uDFFF]/u;
  if (loneSurrogate.test(text)) return { kind: "source-syntax" };
  if (loneSurrogate.test(pattern)) return { kind: "pattern-syntax" };
  if (replace && loneSurrogate.test(replace.expression))
    return { kind: "replacement-syntax" };
  try {
    const output = await parseJava(
      text,
      name,
      "en",
      "code-pattern",
      signal,
      async (directory) => {
        await writeFile(join(directory, "Pattern.txt"), pattern.trim());
        if (replace) {
          await writeFile(
            join(directory, "Replacement.txt"),
            replace.expression.trim(),
          );
          const selection = replace.ranges
            .map(({ start, end }) => `${start}\t${end}`)
            .join("\n");
          await writeFile(join(directory, "Selection.txt"), selection);
        }
      },
    );
    return readJavaCodePattern(output, query);
  } catch (error) {
    if (error instanceof JavaUnavailable) return { kind: "jdk" };
    if (error instanceof JavaProcessFailed)
      throw Error("Java の構文検索を実行できませんでした。");
    throw error;
  }
}

export async function inspectJavaValueFlow(
  fileName: string,
  query: JavaValueFlowQuery,
  signal?: AbortSignal,
): Promise<JavaValueFlowResult> {
  const name = javaSourceName.parse(fileName);
  if (Buffer.byteLength(query.text) > JAVA_VALUE_FLOW_MAX_SOURCE_BYTES)
    return { kind: "limit" };
  const { text, offset } = javaValueFlowQuery.parse(query);
  if (/[\uD800-\uDFFF]/u.test(text)) return { kind: "source-syntax" };
  try {
    const output = await parseJava(
      text,
      name,
      "en",
      "value-flow",
      signal,
      async (directory) => {
        await writeFile(join(directory, "Offset.txt"), String(offset));
      },
    );
    return readJavaValueFlow(output, query);
  } catch (error) {
    if (error instanceof JavaUnavailable) return { kind: "jdk" };
    if (error instanceof JavaAnalysisTimeout) return { kind: "timeout" };
    if (error instanceof JavaAnalysisOutputLimit) return { kind: "limit" };
    if (error instanceof JavaProcessFailed)
      throw Error("Java の値の解析を実行できませんでした。");
    throw error;
  }
}

export function disassembleStagedClass(
  directory: string,
  file: string,
  signal?: AbortSignal,
) {
  // The javap module can be present even when its standalone binary isn't on PATH.
  return runJavaAnalysis(
    directory,
    ["-m", "jdk.jdeps/com.sun.tools.javap.Main", "-c", "-p", file],
    signal,
  );
}

export async function bytecode(cwd: string, path: string): Promise<string> {
  if (!/\.class$/i.test(path))
    throw Error(".class ファイルを選択してください。");
  const data = await readBytes(cwd, path);
  if (
    data.length > MAX_JAVA_FILE_BYTES ||
    data.length < 4 ||
    data.readUInt32BE(0) !== 0xcafebabe
  )
    throw Error("無効な Java クラスファイルです。");
  return inJavaScratchDirectory(async (dir) => {
    await writeFile(join(dir, "Input.class"), data);
    return disassembleStagedClass(dir, "Input.class");
  });
}
