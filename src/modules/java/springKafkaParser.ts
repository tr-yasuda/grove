import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { inJavaScratchDirectory, runJavaAnalysis } from "./java.ts";

const MAX_KAFKA_OCCURRENCES = 2048;

const occurrence = (sourceCount: number) =>
  z.tuple([
    z.coerce
      .number()
      .int()
      .min(0)
      .max(sourceCount - 1),
    z.enum(["send", "receive"]),
    z.coerce.number().int().positive(),
    z.coerce.number().int().positive(),
    z.string(),
  ]);

type Source = { content: string; fileName: string };
type Occurrence = {
  sourceIndex: number;
  direction: "send" | "receive";
  line: number;
  column: number;
  topic?: string;
};

export async function parseSpringKafkaSources(
  sources: readonly Source[],
  signal: AbortSignal,
): Promise<
  | { kind: "occurrences"; occurrences: Occurrence[] }
  | { kind: "syntax" | "tooMany" }
> {
  return inJavaScratchDirectory(async (directory) => {
    await writeFile(join(directory, "KafkaSourceScan.java"), scanner);
    const manifest = [];
    for (const [index, source] of sources.entries()) {
      signal.throwIfAborted();
      await writeFile(
        join(directory, index + ".txt"),
        source.content.replace(/^\ufeff/, ""),
      );
      manifest.push(Buffer.from(source.fileName, "utf8").toString("base64"));
    }
    await writeFile(join(directory, "Sources.txt"), manifest.join("\n"));
    signal.throwIfAborted();
    const output = await runJavaAnalysis(
      directory,
      ["--source", "17", "KafkaSourceScan.java", String(MAX_KAFKA_OCCURRENCES)],
      signal,
    );
    const lines = output.replace(/\r?\n$/u, "").split(/\r?\n/u);
    if (lines[0] === "syntax") return { kind: "syntax" };
    if (lines[0] === "too-many") return { kind: "tooMany" };
    if (lines[0] !== "occurrences")
      throw Error("Kafka トピックの解析結果を読み取れませんでした。");
    const rowFormat = occurrence(sources.length);
    return {
      kind: "occurrences",
      occurrences: lines.slice(1).map((row) => {
        const [sourceIndex, direction, line, column, topic] = rowFormat.parse(
          row.split("\t"),
        );
        return {
          sourceIndex,
          direction,
          line,
          column,
          topic: topic || undefined,
        };
      }),
    };
  });
}

const scanner = String.raw`
import com.sun.source.tree.*;
import com.sun.source.util.*;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import java.util.regex.Pattern;
import javax.lang.model.element.*;
import javax.lang.model.type.*;
import javax.tools.*;

class KafkaSourceScan {
  private static final String TEMPLATE = "org.springframework.kafka.core.KafkaTemplate";
  private static final String LISTENER = "org.springframework.kafka.annotation.KafkaListener";
  private static final Pattern TOPIC = Pattern.compile("[A-Za-z0-9._-]{1,249}");

  // The analysis uses these signatures with an empty external classpath.
  private static final String TEMPLATE_SOURCE = """
    package org.springframework.kafka.core;
    import java.util.Map;
    import java.util.concurrent.CompletableFuture;
    import org.springframework.kafka.support.SendResult;
    import org.springframework.beans.factory.*;
    import org.springframework.context.*;
    import org.springframework.context.event.ContextStoppedEvent;
    public class KafkaTemplate<K, V> implements KafkaOperations<K, V>, ApplicationContextAware,
        BeanNameAware, ApplicationListener<ContextStoppedEvent>, DisposableBean, SmartInitializingSingleton {
      public void setBeanName(String name) {}
      public void setApplicationContext(ApplicationContext context) {}
      public void onApplicationEvent(ContextStoppedEvent event) {}
      public void destroy() {}
      public void afterSingletonsInstantiated() {}
      public KafkaTemplate(ProducerFactory<K, V> producerFactory) {}
      public KafkaTemplate(ProducerFactory<K, V> producerFactory, boolean autoFlush) {}
      public KafkaTemplate(ProducerFactory<K, V> producerFactory, Map<String, Object> overrides) {}
      public KafkaTemplate(ProducerFactory<K, V> producerFactory, boolean autoFlush, Map<String, Object> overrides) {}
      public CompletableFuture<SendResult<K,V>> send(String topic, V value) { return null; }
      public CompletableFuture<SendResult<K,V>> send(String topic, K key, V value) { return null; }
      public CompletableFuture<SendResult<K,V>> send(String topic, Integer partition, K key, V value) { return null; }
      public CompletableFuture<SendResult<K,V>> send(String topic, Integer partition, Long timestamp, K key, V value) { return null; }
    }
    """;

  private static final String LISTENER_SOURCE = """
    package org.springframework.kafka.annotation;
    import java.lang.annotation.*;
    @Target({ElementType.TYPE, ElementType.METHOD, ElementType.ANNOTATION_TYPE})
    @Repeatable(KafkaListeners.class)
    public @interface KafkaListener {
      String[] topics() default {};
      String topicPattern() default "";
      TopicPartition[] topicPartitions() default {};
      String id() default "";
      String containerFactory() default "";
      String containerGroup() default "";
      String errorHandler() default "";
      String groupId() default "";
      boolean idIsGroup() default true;
      String clientIdPrefix() default "";
      String beanRef() default "__listener";
      String concurrency() default "";
      String autoStartup() default "";
      String[] properties() default {};
      boolean splitIterables() default true;
      String contentTypeConverter() default "";
      String batch() default "";
      String filter() default "";
      String info() default "";
      String containerPostProcessor() default "";
      String ackMode() default "";
    }
    """;

  private static final class Source extends SimpleJavaFileObject {
    final String content;

    Source(String name, String content) throws Exception {
      super(new URI("memory", null, "/" + name, null), Kind.SOURCE);
      this.content = content;
    }

    @Override public CharSequence getCharContent(boolean ignoreEncodingErrors) {
      return content;
    }
  }

  public static void main(String[] args) throws Exception {
    var names = Files.readAllLines(Path.of("Sources.txt"));
    var inputs = new ArrayList<JavaFileObject>();
    var sourceIndices = new HashMap<URI, Integer>();
    for (int index = 0; index < names.size(); index++) {
      var name = new String(Base64.getDecoder().decode(names.get(index)), StandardCharsets.UTF_8);
      var source = new Source("project/" + index + "/" + name, Files.readString(Path.of(index + ".txt")));
      inputs.add(source);
      sourceIndices.put(source.toUri(), index);
    }
    var template = apiSource(TEMPLATE, TEMPLATE_SOURCE);
    var listener = apiSource(LISTENER, LISTENER_SOURCE);
    inputs.add(template);
    inputs.add(listener);
    inputs.add(apiSource("org.springframework.kafka.core.ProducerFactory", """
      package org.springframework.kafka.core;
      public interface ProducerFactory<K,V> {}
      """));
    inputs.add(apiSource("org.springframework.kafka.support.SendResult", """
      package org.springframework.kafka.support;
      public class SendResult<K,V> {}
      """));
    inputs.add(apiSource("org.springframework.kafka.annotation.KafkaListeners", """
      package org.springframework.kafka.annotation;
      import java.lang.annotation.*;
      @Target({ElementType.TYPE, ElementType.METHOD, ElementType.ANNOTATION_TYPE})
      public @interface KafkaListeners { KafkaListener[] value(); }
      """));
    inputs.add(apiSource("org.springframework.kafka.annotation.TopicPartition", """
      package org.springframework.kafka.annotation;
      public @interface TopicPartition {
        String topic();
        String[] partitions() default {};
        PartitionOffset[] partitionOffsets() default {};
      }
      """));
    inputs.add(apiSource("org.springframework.kafka.annotation.PartitionOffset", """
      package org.springframework.kafka.annotation;
      public @interface PartitionOffset {
        String partition();
        String initialOffset();
        String relativeToCurrent() default "false";
        String seekPosition() default "";
      }
      """));

    // javac needs the public supertypes to choose a user-defined send overload.
    inputs.addAll(List.of(
        apiDeclaration("org.springframework.kafka.core.KafkaOperations", "interface KafkaOperations<K,V> {}"),
        apiDeclaration("org.springframework.beans.factory.Aware", "interface Aware {}"),
        apiDeclaration("org.springframework.beans.factory.BeanNameAware",
            "interface BeanNameAware extends Aware { void setBeanName(String name); }"),
        apiDeclaration("org.springframework.beans.factory.DisposableBean",
            "interface DisposableBean { void destroy() throws Exception; }"),
        apiDeclaration("org.springframework.beans.factory.SmartInitializingSingleton",
            "interface SmartInitializingSingleton { void afterSingletonsInstantiated(); }"),
        apiDeclaration("org.springframework.context.ApplicationContext", "interface ApplicationContext {}"),
        apiDeclaration("org.springframework.context.ApplicationContextAware",
            "interface ApplicationContextAware extends org.springframework.beans.factory.Aware { void setApplicationContext(ApplicationContext context); }"),
        apiDeclaration("org.springframework.context.ApplicationListener",
            "interface ApplicationListener<E extends ApplicationEvent> extends java.util.EventListener { void onApplicationEvent(E event); }"),
        apiDeclaration("org.springframework.context.ApplicationEvent",
            "abstract class ApplicationEvent extends java.util.EventObject { public ApplicationEvent(Object source) { super(source); } }"),
        apiDeclaration("org.springframework.context.event.ApplicationContextEvent",
            "abstract class ApplicationContextEvent extends org.springframework.context.ApplicationEvent { public ApplicationContextEvent(org.springframework.context.ApplicationContext source) { super(source); } }"),
        apiDeclaration("org.springframework.context.event.ContextStoppedEvent",
            "class ContextStoppedEvent extends ApplicationContextEvent { public ContextStoppedEvent(org.springframework.context.ApplicationContext source) { super(source); } }")
    ));

    var compiler = ToolProvider.getSystemJavaCompiler();
    var diagnostics = new DiagnosticCollector<JavaFileObject>();
    try (var files = compiler.getStandardFileManager(diagnostics, Locale.ROOT, StandardCharsets.UTF_8)) {
      files.setLocationFromPaths(StandardLocation.CLASS_PATH, List.of());
      files.setLocationFromPaths(StandardLocation.SOURCE_PATH, List.of());
      // Without this javac option, parse() can fold a concatenation into a single LiteralTree.
      var task = (JavacTask) compiler.getTask(null, files, diagnostics,
          List.of("-proc:none", "-XDallowStringFolding=false"), null, inputs);
      var units = task.parse();
      if (diagnostics.getDiagnostics().stream().anyMatch(d -> d.getKind() == Diagnostic.Kind.ERROR)) {
        System.out.println("syntax");
        return;
      }
      task.analyze();
      var trees = Trees.instance(task);
      var errors = new HashMap<URI, List<Long>>();
      for (var diagnostic : diagnostics.getDiagnostics()) {
        if (diagnostic.getKind() == Diagnostic.Kind.ERROR && diagnostic.getSource() != null) {
          errors.computeIfAbsent(diagnostic.getSource().toUri(), key -> new ArrayList<>()).add(diagnostic.getPosition());
        }
      }
      var rows = new ArrayList<String>();
      int maxOccurrences = Integer.parseInt(args[0]);
      for (var unit : units) {
        var source = unit.getSourceFile().toUri();
        var index = sourceIndices.get(source);
        if (index == null) continue;
        var positions = errors.getOrDefault(source, List.of());
        new Scanner(trees, unit, template.toUri(), listener.toUri(), positions, index, rows).scan(unit, null);
        if (rows.size() > maxOccurrences) {
          System.out.println("too-many");
          return;
        }
      }
      System.out.println("occurrences");
      for (String row : rows) System.out.println(row);
    }
  }

  private static Source apiSource(String qualifiedName, String definition) throws Exception {
    return new Source("api/" + qualifiedName.replace('.', '/') + ".java", definition);
  }

  private static Source apiDeclaration(String qualifiedName, String declaration) throws Exception {
    var packageName = qualifiedName.substring(0, qualifiedName.lastIndexOf('.'));
    return apiSource(qualifiedName, "package " + packageName + "; public " + declaration);
  }

  private static final class Scanner extends TreePathScanner<Void, Void> {
    private final Trees trees;
    private final CompilationUnitTree unit;
    private final URI templateSource;
    private final URI listenerSource;
    private final List<Long> errors;
    private final int index;
    private final List<String> rows;
    private final Map<TypeElement, Boolean> knownTypes = new HashMap<>();

    Scanner(Trees trees, CompilationUnitTree unit, URI templateSource, URI listenerSource,
        List<Long> errors, int index, List<String> rows) {
      this.trees = trees;
      this.unit = unit;
      this.templateSource = templateSource;
      this.listenerSource = listenerSource;
      this.errors = errors;
      this.index = index;
      this.rows = rows;
    }

    @Override public Void visitMethodInvocation(MethodInvocationTree call, Void unused) {
      Element method = trees.getElement(getCurrentPath());
      if (call.getArguments().size() >= 2 && method instanceof ExecutableElement executable
          && executable.getSimpleName().contentEquals("send")
          && fromSource(executable.getEnclosingElement(), templateSource)
          && !hasErrorWithin(call)
          && call.getArguments().stream().allMatch(this::resolved)
          && hasKnownReceiver(call)
          && hasKnownEnclosingTypes()) {
        var argument = call.getArguments().get(0);
        add("send", argument, argument);
      }
      return super.visitMethodInvocation(call, unused);
    }

    @Override public Void visitAnnotation(AnnotationTree annotation, Void unused) {
      var type = trees.getElement(new TreePath(getCurrentPath(), annotation.getAnnotationType()));
      var parent = getCurrentPath().getParentPath();
      var declaration = parent.getParentPath().getLeaf();
      if (parent.getLeaf() instanceof ModifiersTree
          && (declaration instanceof MethodTree
              || (declaration instanceof ClassTree && declaration.getKind() != Tree.Kind.ANNOTATION_TYPE))
          && fromSource(type, listenerSource)
          && !hasErrorWithin(annotation)
          && hasKnownEnclosingTypes()) {
        receiver(annotation);
      }
      return super.visitAnnotation(annotation, unused);
    }

    private void receiver(AnnotationTree annotation) {
      ExpressionTree topics = null;
      for (var argument : annotation.getArguments()) {
        if (!(argument instanceof AssignmentTree assign && assign.getVariable() instanceof IdentifierTree member)) continue;
        var name = member.getName().toString();
        if (name.equals("topicPattern") || name.equals("topicPartitions")) {
          add("receive", annotation, null);
          return;
        }
        if (name.equals("topics")) topics = assign.getExpression();
      }
      if (topics instanceof NewArrayTree array) {
        var names = array.getInitializers();
        if (names.isEmpty()) add("receive", annotation, null);
        else for (var name : names) add("receive", name, name);
      } else if (topics != null) {
        add("receive", topics, topics);
      } else {
        add("receive", annotation, null);
      }
    }

    private boolean resolved(ExpressionTree expression) {
      return hasKnownType(trees.getTypeMirror(new TreePath(getCurrentPath(), expression)), new HashSet<>());
    }

    private boolean hasErrorWithin(Tree tree) {
      var positions = trees.getSourcePositions();
      long start = positions.getStartPosition(unit, tree);
      long end = positions.getEndPosition(unit, tree);
      return errors.stream().anyMatch(position -> start <= position && position < end);
    }

    private boolean hasKnownReceiver(MethodInvocationTree call) {
      if (!(call.getMethodSelect() instanceof MemberSelectTree select)) return true;
      var selector = new TreePath(getCurrentPath(), select);
      var receiver = trees.getTypeMirror(new TreePath(selector, select.getExpression()));
      return hasKnownType(receiver, new HashSet<>()) && hasKnownHierarchy(receiver, new HashSet<>());
    }

    // A missing superclass or interface may supply nested Kafka types or a competing overload.
    private boolean hasKnownEnclosingTypes() {
      for (var path = getCurrentPath(); path != null; path = path.getParentPath()) {
        if (path.getLeaf() instanceof ClassTree) {
          if (!(trees.getElement(path) instanceof TypeElement type)
              || !knownTypes.computeIfAbsent(type, key -> hasKnownHierarchy(key.asType(), new HashSet<>()))) return false;
        }
      }
      return true;
    }

    private boolean hasKnownType(TypeMirror mirror, Set<Element> variables) {
      if (mirror == null || mirror.getKind() == TypeKind.ERROR) return false;
      if (mirror instanceof ArrayType array)
        return hasKnownType(array.getComponentType(), variables);
      if (mirror instanceof DeclaredType declared)
        return hasKnownType(declared.getEnclosingType(), variables)
            && declared.getTypeArguments().stream().allMatch(argument -> hasKnownType(argument, variables));
      if (mirror instanceof TypeVariable variable)
        return !variables.add(variable.asElement()) || hasKnownType(variable.getUpperBound(), variables);
      if (mirror instanceof IntersectionType intersection)
        return intersection.getBounds().stream().allMatch(bound -> hasKnownType(bound, variables));
      if (mirror instanceof WildcardType wildcard)
        return (wildcard.getExtendsBound() == null || hasKnownType(wildcard.getExtendsBound(), variables))
            && (wildcard.getSuperBound() == null || hasKnownType(wildcard.getSuperBound(), variables));
      return true;
    }

    private boolean hasKnownHierarchy(TypeMirror mirror, Set<TypeElement> visited) {
      if (mirror == null || mirror.getKind() == TypeKind.ERROR) return false;
      if (mirror instanceof TypeVariable variable)
        return hasKnownHierarchy(variable.getUpperBound(), visited);
      if (mirror instanceof IntersectionType intersection)
        return intersection.getBounds().stream().allMatch(bound -> hasKnownHierarchy(bound, visited));
      if (!(mirror instanceof DeclaredType declared) || !(declared.asElement() instanceof TypeElement type)
          || !visited.add(type)) return true;
      return hasKnownHierarchy(type.getSuperclass(), visited)
          && type.getInterfaces().stream().allMatch(parent -> hasKnownHierarchy(parent, visited));
    }

    private boolean fromSource(Element type, URI source) {
      var declaration = type == null ? null : trees.getPath(type);
      return declaration != null && source.equals(declaration.getCompilationUnit().getSourceFile().toUri());
    }

    private void add(String direction, Tree target, ExpressionTree expression) {
      var start = trees.getSourcePositions().getStartPosition(unit, target);
      if (start < 0) return;
      var line = unit.getLineMap().getLineNumber(start);
      var column = start - unit.getLineMap().getStartPosition(line) + 1;
      var topic = expression instanceof LiteralTree literal && literal.getValue() instanceof String value
          && TOPIC.matcher(value).matches() && !value.equals(".") && !value.equals("..") ? value : "";
      rows.add(index + "\t" + direction + "\t" + line + "\t" + column + "\t" + topic);
    }
  }
}
`;
