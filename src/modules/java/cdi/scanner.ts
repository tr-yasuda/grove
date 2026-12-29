import { cdiMetadata } from "./metadata.ts";

const cdiScanSource = String.raw`
import com.sun.source.tree.*;
import com.sun.source.util.*;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import javax.lang.model.element.*;
import javax.lang.model.type.*;
import javax.lang.model.util.*;
import javax.tools.*;

class CdiScan {
  private static final int MAX_CANDIDATES = 128;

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
    int active = Integer.parseInt(args[0]);
    int cursor = Integer.parseInt(args[1]);
    var names = Files.readAllLines(Path.of("Sources.txt"));
    var inputs = new ArrayList<JavaFileObject>();
    var indices = new HashMap<URI, Integer>();
    for (int index = 0; index < names.size(); index++) {
      var name = new String(Base64.getDecoder().decode(names.get(index)), StandardCharsets.UTF_8);
      var source = new Source("project/" + index + "/" + name, Files.readString(Path.of(index + ".txt")));
      inputs.add(source);
      indices.put(source.toUri(), index);
    }
    var api = CdiMetadata.api();
    for (var stub : api.entrySet())
      inputs.add(new Source(stub.getKey().replace('.', '/') + ".java", stub.getValue()));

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
        System.out.println("syntax");
        return;
      }
      var trees = Trees.instance(task);
      task.analyze();
      var elements = task.getElements();
      var types = task.getTypes();
      var index = new ArrayList<Declaration>();
      var typeNames = new HashSet<String>(api.keySet());
      for (var unit : units) {
        var number = indices.get(unit.getSourceFile().toUri());
        if (number == null) continue;
        var root = new TreePath(unit);
        for (var child : unit.getTypeDecls()) {
          if (child instanceof ClassTree tree && !collect(index, number, root, tree, trees, typeNames, "")) {
            System.out.println("unresolved");
            return;
          }
        }
      }
      inspect(index, trees, elements, types, active, cursor);
    }
  }

  private static boolean collect(List<Declaration> index, int source, TreePath parent,
      ClassTree tree, Trees trees, Set<String> names, String enclosingName) {
    var path = new TreePath(parent, tree);
    var packageName = path.getCompilationUnit().getPackageName();
    var prefix = enclosingName.isEmpty() && packageName != null ? packageName + "." : enclosingName;
    var name = prefix + tree.getSimpleName();
    if (!names.add(name)) return false;
    if (!(trees.getElement(path) instanceof TypeElement type)) return false;
    index.add(new Declaration(source, path, type, tree));
    for (var child : tree.getMembers()) {
      if (child instanceof ClassTree nested &&
          !collect(index, source, path, nested, trees, names, name + ".")) return false;
    }
    return true;
  }

  private record Declaration(int source, TreePath path, TypeElement type, ClassTree tree) {
    CompilationUnitTree unit() { return path.getCompilationUnit(); }
  }

  private static boolean isInjectionMethod(ExecutableElement method) {
    if (CdiMetadata.has(method, CdiMetadata.PRODUCES) || method.getModifiers().contains(Modifier.ABSTRACT) ||
        (method.getKind() == ElementKind.METHOD && !method.getTypeParameters().isEmpty())) return false;
    return method.getParameters().stream().noneMatch(CdiScan::observerOrDisposer);
  }

  private static boolean observerOrDisposer(VariableElement parameter) {
    return CdiMetadata.has(parameter, CdiMetadata.CDI + "Disposes") ||
        CdiMetadata.has(parameter, "jakarta.enterprise.event.Observes") ||
        CdiMetadata.has(parameter, "jakarta.enterprise.event.ObservesAsync");
  }

  private static VariableElement injection(Declaration declaration, Trees trees, int offset) {
    var positions = trees.getSourcePositions();
    long lastFieldEnd = -1;
    for (var member : declaration.tree().getMembers()) {
      var path = new TreePath(declaration.path(), member);
      var element = trees.getElement(path);
      if (element == null || element.getModifiers().contains(Modifier.STATIC) ||
          !CdiMetadata.has(element, CdiMetadata.INJECT)) continue;
      if (element instanceof VariableElement field) {
        if (field.getModifiers().contains(Modifier.FINAL) || CdiMetadata.has(field, CdiMetadata.PRODUCES)) continue;
        long start = positions.getStartPosition(declaration.unit(), member);
        long end = positions.getEndPosition(declaration.unit(), member);
        if (Math.max(start, lastFieldEnd) <= offset && offset < end) return field;
        lastFieldEnd = end;
      } else if (element instanceof ExecutableElement method && member instanceof MethodTree tree &&
          isInjectionMethod(method)) {
        for (var parameter : tree.getParameters()) {
          long start = positions.getStartPosition(declaration.unit(), parameter);
          long end = positions.getEndPosition(declaration.unit(), parameter);
          if (start <= offset && offset < end &&
              trees.getElement(new TreePath(path, parameter)) instanceof VariableElement variable)
            return variable;
        }
      }
    }
    return null;
  }

  private static void inspect(List<Declaration> index, Trees trees, Elements elements, Types types,
      int active, int cursor) {
    var metadata = new CdiMetadata(elements, types);
    for (var declaration : index) {
      if (declaration.source() != active) continue;
      var variable = injection(declaration, trees, cursor);
      if (variable == null) continue;
      try {
        CdiMetadata.requireSimpleType(variable.asType());
        if (CdiMetadata.has(variable, CdiMetadata.DELEGATE)) throw new CdiMetadata.Undecidable("unsupported");
        var qualifiers = metadata.qualifiers(variable, true);
        printMatches(index, trees, elements, metadata,
            variable, metadata.boxed(variable.asType()), qualifiers);
      } catch (CdiMetadata.Undecidable unknown) {
        System.out.println(unknown.kind);
      }
      return;
    }
    System.out.println("no-injection");
  }

  private static boolean managedClass(TypeElement type, Elements elements, CdiMetadata metadata) {
    if ((type.getKind() != ElementKind.CLASS && type.getKind() != ElementKind.RECORD) ||
        type.getModifiers().contains(Modifier.ABSTRACT) ||
        (type.getNestingKind().isNested() && !type.getModifiers().contains(Modifier.STATIC)) ||
        CdiMetadata.has(type, CdiMetadata.VETOED) ||
        CdiMetadata.has(elements.getPackageOf(type), CdiMetadata.VETOED) ||
        CdiMetadata.has(type, CdiMetadata.INTERCEPTOR) ||
        CdiMetadata.has(type, CdiMetadata.DECORATOR) || metadata.isExtension(type))
      return false;
    for (var item : type.getEnclosedElements()) {
      if (item.getKind() == ElementKind.CONSTRUCTOR && item instanceof ExecutableElement constructor &&
          (constructor.getParameters().isEmpty() || CdiMetadata.has(constructor, CdiMetadata.INJECT))) return true;
    }
    return false;
  }

  private record Candidate(Declaration owner, Tree tree, Element element, TypeMirror produced, String kind) {
    String label() {
      return kind.equals("bean") ? owner.type().getQualifiedName().toString()
          : owner.type().getQualifiedName() + "#" + element.getSimpleName();
    }
  }

  private static List<Candidate> declarations(Declaration owner, Trees trees) {
    var candidates = new ArrayList<Candidate>();
    candidates.add(new Candidate(owner, owner.tree(), owner.type(), owner.type().asType(), "bean"));
    for (var member : owner.tree().getMembers()) {
      var element = trees.getElement(new TreePath(owner.path(), member));
      if (element == null || !CdiMetadata.has(element, CdiMetadata.PRODUCES) ||
          CdiMetadata.has(element, CdiMetadata.INJECT)) continue;
      if (element instanceof VariableElement field && field.getKind() == ElementKind.FIELD)
        candidates.add(new Candidate(owner, member, field, field.asType(), "field"));
      if (element instanceof ExecutableElement method && method.getKind() == ElementKind.METHOD &&
          isValidProducerMethod(method))
        candidates.add(new Candidate(owner, member, method, method.getReturnType(), "method"));
    }
    return candidates;
  }

  private static boolean isValidProducerMethod(ExecutableElement method) {
    if (method.getModifiers().contains(Modifier.ABSTRACT) || method.getReturnType().getKind() == TypeKind.VOID)
      return false;
    return method.getParameters().stream().noneMatch(CdiScan::observerOrDisposer);
  }

  private static void printMatches(List<Declaration> index, Trees trees, Elements elements, CdiMetadata metadata,
      VariableElement injection, TypeMirror required, Map<String, String> qualifiers) {
    var positions = trees.getSourcePositions();
    var rows = new ArrayList<String>();
    var partial = new TreeSet<String>();
    for (var owner : index) {
      if (!managedClass(owner.type(), elements, metadata)) continue;
      boolean beanDefining = metadata.beanDefining(owner.type());
      boolean ownerAlternative = metadata.alternative(owner.type());
      for (var candidate : declarations(owner, trees)) {
        try {
          if (!metadata.provides(candidate.produced(), required) ||
              !metadata.contractContains(candidate.element(), required)) continue;
          if (CdiMetadata.has(candidate.element(), CdiMetadata.SPECIALIZES))
            throw new CdiMetadata.Undecidable("unsupported");
          var actual = metadata.qualifiers(candidate.element(), false);
          if (!actual.entrySet().containsAll(qualifiers.entrySet())) continue;
          if (rows.size() == MAX_CANDIDATES) {
            System.out.println("too-many");
            return;
          }
          boolean alternative = ownerAlternative || metadata.alternative(candidate.element());
          var availability = alternative ? (beanDefining ? "activation" : "discovery-activation")
              : (beanDefining ? "standard" : "discovery");
          long start = positions.getStartPosition(owner.unit(), candidate.tree());
          rows.add(owner.source() + "\t" + start + "\t" + candidate.kind() + "\t" + availability + "\t" +
              candidate.label());
        } catch (CdiMetadata.Undecidable unknown) {
          partial.add(unknown.kind);
        }
      }
    }
    var labels = new StringJoiner(",");
    qualifiers.forEach((name, value) -> labels.add(name.equals(CdiMetadata.NAMED)
        ? name + ":" + encodedText(value)
        : name));
    System.out.println("matches\t" + injection.getSimpleName() + "\t" + CdiMetadata.typeName(injection.asType()) +
        "\t" + String.join(",", partial) + "\t" + labels);
    rows.forEach(System.out::println);
  }

  private static String encodedText(String text) {
    var bytes = java.nio.ByteBuffer.allocate(text.length() * Character.BYTES)
        .order(java.nio.ByteOrder.LITTLE_ENDIAN);
    for (int index = 0; index < text.length(); index++) bytes.putChar(text.charAt(index));
    return Base64.getEncoder().encodeToString(bytes.array());
  }
}
`;

export const cdiScanner = cdiScanSource + cdiMetadata;
