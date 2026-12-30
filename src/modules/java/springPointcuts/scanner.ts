import { annotationBinding } from "../annotationBinding.ts";
import { javaFieldPosition } from "../javaFieldPosition.ts";
import { javaLiteralCursor } from "../springBeans/javaLiteralCursor.ts";

export const springPointcutScanner = String.raw`
import com.sun.source.tree.*;
import com.sun.source.util.*;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import javax.lang.model.element.*;
import javax.lang.model.type.TypeKind;
import javax.tools.*;

class SpringPointcutScan {
  static final String ASPECTJ_PACKAGE = "org.aspectj.lang.annotation";
  static final Set<String> POINTCUT = Set.of("Pointcut");
  static final Set<String> ANNOTATIONS = Set.of("Before", "After", "Around", "Pointcut");
  static final int MAX_DIAGNOSTICS = 2048;

  public static void main(String[] args) throws Exception {
    var names = Files.readAllLines(Path.of("Sources.txt"));
    var inputs = new ArrayList<JavaFileObject>();
    var project = new HashMap<URI, Integer>();
    for (int index = 0; index < names.size(); index++) {
      String name = new String(Base64.getDecoder().decode(names.get(index)), StandardCharsets.UTF_8);
      var file = source("project/" + index + "/" + name, Files.readString(Path.of(index + ".txt")));
      inputs.add(file);
      project.put(file.toUri(), index);
    }
    var annotations = new HashMap<URI, String>();
    for (var name : ANNOTATIONS) {
      var file = source("aspectj/" + name + ".java",
          "package " + ASPECTJ_PACKAGE + "; import java.lang.annotation.*;"
          + "@Target(ElementType.METHOD) public @interface " + name
          + "{ String value()" + (name.equals("Pointcut") ? " default \"\"" : "")
          + "; String argNames() default \"\"; }");
      inputs.add(file);
      annotations.put(file.toUri(), name);
    }
    var compiler = ToolProvider.getSystemJavaCompiler();
    var diagnostics = new DiagnosticCollector<JavaFileObject>();
    try (var files = compiler.getStandardFileManager(diagnostics, Locale.ROOT, StandardCharsets.UTF_8)) {
      files.setLocationFromPaths(StandardLocation.CLASS_PATH, List.of());
      files.setLocationFromPaths(StandardLocation.SOURCE_PATH, List.of());
      var task = (JavacTask) compiler.getTask(null, files, diagnostics,
          List.of("-proc:none", "-Xmaxerrs", Integer.toString(MAX_DIAGNOSTICS)), null, inputs);
      var units = task.parse();
      if (diagnostics.getDiagnostics().stream().anyMatch(error -> error.getKind() == Diagnostic.Kind.ERROR)) {
        System.out.println("syntax");
        return;
      }
      task.analyze();
      var errors = diagnostics.getDiagnostics().stream().filter(error -> error.getKind() == Diagnostic.Kind.ERROR).toList();
      if (errors.size() >= MAX_DIAGNOSTICS || errors.stream().anyMatch(error -> error.getCode().equals("compiler.err.duplicate.class"))) {
        System.out.println("unresolved");
        return;
      }
      int active = Integer.parseInt(args[0]);
      int cursor = Integer.parseInt(args[1]);
      var trees = Trees.instance(task);
      var sources = new ArrayList<Scanner>();
      var errorPositions = new HashMap<URI, List<Long>>();
      for (var error : errors) {
        if (error.getSource() != null)
          errorPositions.computeIfAbsent(error.getSource().toUri(), ignored -> new ArrayList<>()).add(error.getPosition());
      }
      Selection selected = null;
      for (var unit : units) {
        var uri = unit.getSourceFile().toUri();
        var index = project.get(uri);
        if (index == null) continue;
        var scanner = new Scanner(trees, unit, index, annotations, errorPositions.getOrDefault(uri, List.of()));
        sources.add(scanner);
        if (index == active) selected = scanner.selection(cursor);
      }
      if (selected == null) {
        System.out.println("noReference");
        return;
      }
      System.out.println("expression\t" + selected.offset() + "\t" + encode(selected.expression())
          + "\t" + encode(selected.owner()) + "\t" + selected.annotationVerified());
      if (selected.annotationVerified()) {
        for (var source : sources) source.printDeclarations();
      }
    }
  }

  static JavaFileObject source(String name, String text) throws Exception {
    return new SimpleJavaFileObject(new URI("mem", null, "/" + name, null), JavaFileObject.Kind.SOURCE) {
      @Override public CharSequence getCharContent(boolean ignoreEncodingErrors) { return text; }
    };
  }

  record Selection(String owner, String expression, int offset, boolean annotationVerified) {}

  enum Binding { OTHER, UNRESOLVED, CONFIRMED }

  static final class Scanner {
    final Trees trees;
    final CompilationUnitTree unit;
    final int sourceIndex;
    final SourcePositions positions;
    final Map<URI, String> annotations;
    final List<Long> errors;
    final List<TreePath> types;

    Scanner(Trees trees, CompilationUnitTree unit, int sourceIndex, Map<URI, String> annotations, List<Long> errors) {
      this.trees = trees;
      this.unit = unit;
      this.sourceIndex = sourceIndex;
      this.positions = trees.getSourcePositions();
      this.annotations = annotations;
      this.errors = errors;
      this.types = memberTypes(new TreePath(unit), unit.getTypeDecls());
    }

    List<TreePath> memberTypes(TreePath parent, List<? extends Tree> members) {
      var paths = new ArrayList<TreePath>();
      for (var member : members) {
        if (!(member instanceof ClassTree type)) continue;
        var typePath = new TreePath(parent, type);
        paths.add(typePath);
        paths.addAll(memberTypes(typePath, type.getMembers()));
      }
      return paths;
    }

    Selection selection(int cursor) throws Exception {
      String source = unit.getSourceFile().getCharContent(true).toString();
      for (var typePath : types) {
        if (!(trees.getElement(typePath) instanceof TypeElement owner)) continue;
        String qualified = owner.getQualifiedName().toString();
        for (var member : ((ClassTree) typePath.getLeaf()).getMembers()) {
          if (!(member instanceof MethodTree method) || method.getReturnType() == null) continue;
          var modifiers = new TreePath(new TreePath(typePath, method), method.getModifiers());
          for (var annotation : method.getModifiers().getAnnotations()) {
            var literal = valueLiteral(annotation);
            if (literal == null || !(literal.getValue() instanceof String value)) continue;
            long start = positions.getStartPosition(unit, literal);
            long end = positions.getEndPosition(unit, literal);
            if (start < 0 || cursor <= start || cursor >= end - 1 || end > source.length()) continue;
            var binding = annotationMatch(modifiers, annotation, ANNOTATIONS);
            if (binding == Binding.OTHER || (binding == Binding.CONFIRMED && hasError(annotation))) continue;
            int decoded = decodedCursor(source.substring((int) start, (int) end), value, cursor - (int) start);
            if (decoded >= 0) return new Selection(qualified, value, decoded, binding == Binding.CONFIRMED);
          }
        }
      }
      return null;
    }

    void printDeclarations() throws Exception {
      String source = unit.getSourceFile().getCharContent(true).toString();
      for (var typePath : types) {
        if (!(trees.getElement(typePath) instanceof TypeElement owner)) continue;
        String qualified = owner.getQualifiedName().toString();
        boolean publicType = publiclyAccessible(owner);
        for (var member : ((ClassTree) typePath.getLeaf()).getMembers()) {
          if (!(member instanceof MethodTree method) || method.getReturnType() == null) continue;
          var modifiers = new TreePath(new TreePath(typePath, method), method.getModifiers());
          int pointcuts = 0;
          boolean verified = true;
          boolean valid = true;
          for (var annotation : method.getModifiers().getAnnotations()) {
            var binding = annotationMatch(modifiers, annotation, POINTCUT);
            if (binding == Binding.OTHER) continue;
            pointcuts++;
            verified &= binding == Binding.CONFIRMED;
            valid &= !hasError(annotation);
          }
          if (pointcuts == 0) continue;

          if (!(trees.getElement(modifiers.getParentPath()) instanceof ExecutableElement element)) continue;
          boolean accessible = publicType && element.getModifiers().contains(Modifier.PUBLIC);
          boolean eligible = pointcuts == 1 && valid
              && element.getReturnType().getKind() == TypeKind.VOID && element.getParameters().isEmpty();
          String name = method.getName().toString();
          long offset = declarationOffset(source, method.getReturnType(), name);
          System.out.println(sourceIndex + "\t" + offset + "\t" + encode(qualified)
              + "\t" + encode(name) + "\t" + accessible + "\t" + eligible + "\t" + verified);
        }
      }
    }

    long declarationOffset(String source, Tree returnType, String name) {
      long fallback = positions.getStartPosition(unit, returnType);
      long afterReturnType = positions.getEndPosition(unit, returnType);
      if (afterReturnType < 0 || afterReturnType >= source.length()) return fallback;
      int start = JavaFieldPosition.nextToken(source, (int) afterReturnType);
      // Unicode エスケープがコメントや識別子の境界を変える場合は戻り値の型を使う。
      if (start < 0 || !source.startsWith(name, start) ||
          source.substring((int) afterReturnType, start).contains("\\u")) return fallback;
      int end = start + name.length();
      if (end < source.length() &&
          (Character.isJavaIdentifierPart(source.codePointAt(end)) || source.charAt(end) == '\\')) return fallback;
      return start;
    }

    boolean publiclyAccessible(TypeElement type) {
      for (Element element = type; element instanceof TypeElement; element = element.getEnclosingElement()) {
        if (!element.getModifiers().contains(Modifier.PUBLIC)) return false;
      }
      return true;
    }

    Binding annotationMatch(TreePath modifiers, AnnotationTree annotation, Set<String> supportedNames) {
      String spelling = annotation.getAnnotationType().toString();
      String simple = spelling.substring(spelling.lastIndexOf('.') + 1);
      String expected = ASPECTJ_PACKAGE + "." + simple;
      boolean qualified = spelling.equals(expected);
      if (!supportedNames.contains(simple) || (!qualified && !spelling.equals(simple))) return Binding.OTHER;

      var annotationPath = new TreePath(modifiers, annotation);
      var path = new TreePath(annotationPath, annotation.getAnnotationType());
      if (!(trees.getElement(path) instanceof TypeElement type) || type.asType().getKind() == TypeKind.ERROR)
        return Binding.UNRESOLVED;
      var declaration = trees.getPath(type);
      if (declaration == null || !simple.equals(annotations.get(declaration.getCompilationUnit().getSourceFile().toUri())))
        return Binding.OTHER;

      // 依存 JAR の同一パッケージ型が、ワイルドカード import から見える型を隠す場合がある。
      if (!qualified && unit.getImports().stream().noneMatch(entry ->
          !entry.isStatic() && entry.getQualifiedIdentifier().toString().equals(expected))) return Binding.UNRESOLVED;
      return annotationBindingConfirmed(trees, annotationPath, expected, errors)
          ? Binding.CONFIRMED : Binding.UNRESOLVED;
    }

    boolean hasError(AnnotationTree annotation) {
      long start = positions.getStartPosition(unit, annotation);
      long end = positions.getEndPosition(unit, annotation);
      return errors.stream().anyMatch(error -> start <= error && error < end);
    }

    LiteralTree valueLiteral(AnnotationTree annotation) {
      for (var argument : annotation.getArguments()) {
        Tree value = argument;
        if (argument instanceof AssignmentTree assignment) {
          if (!assignment.getVariable().toString().equals("value")) continue;
          value = assignment.getExpression();
        }
        if (value instanceof LiteralTree literal) return literal;
      }
      return null;
    }
  }

  static String encode(String value) { return Base64.getEncoder().encodeToString(value.getBytes(StandardCharsets.UTF_8)); }

  ${annotationBinding}
  ${javaLiteralCursor}
}
${javaFieldPosition}
`;
