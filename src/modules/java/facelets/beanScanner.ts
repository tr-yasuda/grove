import { annotationBinding } from "../annotationBinding.ts";

export const faceletsBeanScanner = String.raw`
import com.sun.source.tree.*;
import com.sun.source.util.*;
import java.beans.Introspector;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import javax.lang.model.element.*;
import javax.lang.model.type.*;
import javax.lang.model.util.*;
import javax.tools.*;

class FaceletsScan {
  private static final String NAMED = "jakarta.inject.Named";
  private static final int MAX_DECLARATIONS = 4096;
${annotationBinding}

  private record Accessor(MethodTree tree, String kind, TypeMirror type) {}

  private static final class Source extends SimpleJavaFileObject {
    private final String content;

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
    var requested = new HashMap<String, Set<String>>();
    for (var line : Files.readAllLines(Path.of("Properties.txt"))) {
      int separator = line.indexOf('\t');
      requested.computeIfAbsent(line.substring(0, separator), ignored -> new HashSet<>())
          .add(line.substring(separator + 1));
    }
    var inputs = new ArrayList<JavaFileObject>();
    var indices = new HashMap<URI, Integer>();
    for (int index = 0; index < names.size(); index++) {
      var name = new String(Base64.getDecoder().decode(names.get(index)), StandardCharsets.UTF_8);
      var source = new Source("project/" + index + "/" + name, Files.readString(Path.of(index + ".txt")));
      inputs.add(source);
      indices.put(source.toUri(), index);
    }
    inputs.add(new Source("jakarta/inject/Named.java",
        "package jakarta.inject; public @interface Named { String value() default \"\"; }"));
    var compiler = ToolProvider.getSystemJavaCompiler();
    if (compiler == null) {
      System.out.println("jdk");
      return;
    }
    var diagnostics = new DiagnosticCollector<JavaFileObject>();
    try (var files = compiler.getStandardFileManager(diagnostics, Locale.ROOT, StandardCharsets.UTF_8)) {
      files.setLocationFromPaths(StandardLocation.CLASS_PATH, List.of());
      files.setLocationFromPaths(StandardLocation.SOURCE_PATH, List.of());
      var task = (JavacTask) compiler.getTask(null, files, diagnostics, List.of("-proc:none"), null, inputs);
      var units = new ArrayList<CompilationUnitTree>();
      task.parse().forEach(units::add);
      if (diagnostics.getDiagnostics().stream().anyMatch(d -> d.getKind() == Diagnostic.Kind.ERROR)) {
        System.out.println("incomplete");
        return;
      }
      var trees = Trees.instance(task);
      task.analyze();
      var elements = task.getElements();
      var types = task.getTypes();
      var mapType = types.erasure(elements.getTypeElement("java.util.Map").asType());
      var listType = types.erasure(elements.getTypeElement("java.util.List").asType());
      var errorsBySource = new HashMap<URI, List<Long>>();
      for (var diagnostic : diagnostics.getDiagnostics()) {
        if (diagnostic.getCode().equals("compiler.err.duplicate.class")) {
          System.out.println("incomplete");
          return;
        }
        if (diagnostic.getKind() == Diagnostic.Kind.ERROR && diagnostic.getSource() != null) {
          errorsBySource.computeIfAbsent(diagnostic.getSource().toUri(), ignored -> new ArrayList<>())
              .add(diagnostic.getPosition());
        }
      }
      var rows = new ArrayList<String>();
      for (var unit : units) {
        var uri = unit.getSourceFile().toUri();
        var index = indices.get(uri);
        if (index == null) continue;
        var errors = errorsBySource.getOrDefault(uri, List.of());
        var unitPath = new TreePath(unit);
        for (var child : unit.getTypeDecls()) {
          if (!(child instanceof ClassTree declaration)) continue;
          var path = new TreePath(unitPath, declaration);
          if (!(trees.getElement(path) instanceof TypeElement type) || type.getKind() != ElementKind.CLASS) continue;
          if (type.getModifiers().contains(Modifier.ABSTRACT)) continue;
          var bean = named(type, elements, trees, errors);
          var requestedProperties = requested.get(bean);
          if (requestedProperties == null) continue;
          print(rows, index, trees, unit, declaration, "bean", type.getQualifiedName().toString(), bean);
          var beanType = types.erasure(type.asType());
          // Faces resolves Map keys and List indexes before JavaBeans properties.
          Map<String, List<Accessor>> accessors =
              types.isSubtype(beanType, mapType) || types.isSubtype(beanType, listType)
              ? Map.of()
              : collectAccessors(type, requestedProperties, elements, types, trees);
          for (var property : accessors.entrySet()) {
            var methods = property.getValue();
            var getter = methods.stream().filter(method -> method.kind().equals("is")).findFirst()
                .orElseGet(() -> methods.stream().filter(method -> method.kind().equals("get")).findFirst().orElse(null));
            if (getter != null && getter.tree() != null) {
              print(rows, index, trees, unit, getter.tree(), "getter", getter.tree().getName().toString(), property.getKey());
            }
            for (var setter : methods) {
              if (setter.kind().equals("set") &&
                  (getter == null || compatibleSetter(getter.type(), setter.type(), types))) {
                print(rows, index, trees, unit, setter.tree(), "setter", setter.tree().getName().toString(), property.getKey());
              }
            }
          }
          if (rows.size() > MAX_DECLARATIONS) {
            System.out.println("tooManyDeclarations");
            return;
          }
        }
      }
      System.out.println("declarations");
      rows.forEach(System.out::println);
    }
  }

  private static String named(TypeElement type, Elements elements, Trees trees, List<Long> errors) {
    for (var annotation : type.getAnnotationMirrors()) {
      if (annotation.getAnnotationType().getKind() != TypeKind.DECLARED ||
          !annotation.getAnnotationType().toString().equals(NAMED) ||
          !annotationBindingConfirmed(trees, trees.getPath(type, annotation), NAMED, errors) ||
          !knownAnnotationParents(type)) continue;
      for (var value : elements.getElementValuesWithDefaults(annotation).values()) {
        if (!(value.getValue() instanceof String name) || !value.toString().startsWith("\"")) return null;
        if (!name.isEmpty()) return name;
        var simple = type.getSimpleName().toString();
        int first = simple.codePointAt(0);
        return new String(Character.toChars(Character.toLowerCase(first))) + simple.substring(Character.charCount(first));
      }
    }
    return null;
  }

  private static Map<String, List<Accessor>> collectAccessors(TypeElement owner,
      Set<String> properties, Elements elements, Types types, Trees trees) {
    var accessors = new LinkedHashMap<String, List<Accessor>>();
    var ownerType = (DeclaredType) owner.asType();
    for (var member : elements.getAllMembers(owner)) {
      if (!(member instanceof ExecutableElement method) || method.getKind() != ElementKind.METHOD ||
          !method.getModifiers().contains(Modifier.PUBLIC) || method.getModifiers().contains(Modifier.STATIC)) continue;
      var tree = method.getEnclosingElement().equals(owner) ? trees.getTree(method) : null;
      var name = method.getSimpleName().toString();
      var signature = (ExecutableType) types.asMemberOf(ownerType, method);
      var returns = signature.getReturnType().getKind();
      var parameters = signature.getParameterTypes();
      String kind;
      TypeMirror type;
      if (name.length() > 3 && name.startsWith("get") && parameters.isEmpty() && returns != TypeKind.VOID) {
        kind = "get";
        type = signature.getReturnType();
      } else if (name.length() > 2 && name.startsWith("is") && parameters.isEmpty() && returns == TypeKind.BOOLEAN) {
        kind = "is";
        type = signature.getReturnType();
      } else if (name.length() > 3 && name.startsWith("set") && tree != null && parameters.size() == 1 && returns == TypeKind.VOID) {
        kind = "set";
        type = parameters.get(0);
      } else continue;

      var property = Introspector.decapitalize(name.substring(kind.equals("is") ? 2 : 3));
      if (properties.contains(property))
        accessors.computeIfAbsent(property, ignored -> new ArrayList<>()).add(new Accessor(tree, kind, type));
    }
    return accessors;
  }

  private static boolean compatibleSetter(TypeMirror getter, TypeMirror setter, Types types) {
    if (getter.getKind() == TypeKind.ERROR || setter.getKind() == TypeKind.ERROR) return false;
    if (getter.getKind().isPrimitive() || setter.getKind().isPrimitive()) return types.isSameType(getter, setter);
    return types.isSubtype(types.erasure(setter), types.erasure(getter));
  }

  private static void print(List<String> rows, int source, Trees trees, CompilationUnitTree unit,
      Tree declaration, String kind, String name, String property) {
    var offset = trees.getSourcePositions().getStartPosition(unit, declaration);
    if (offset < 0) return;
    var lines = unit.getLineMap();
    var line = lines.getLineNumber(offset);
    var column = offset - lines.getStartPosition(line) + 1;
    rows.add(source + "\t" + line + "\t" + column + "\t" + kind + "\t" + name + "\t" + property);
  }
}
`;
