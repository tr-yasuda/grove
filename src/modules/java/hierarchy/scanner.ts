import { javaMethodHierarchyScanner } from "./methodScanner.ts";

export const javaHierarchyScanner = String.raw`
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

class JavaHierarchyScan {
  static final int MAX_ERRORS = 2048;
  record Declaration(int source, TreePath path, TypeElement type, long start, long end) {
    CompilationUnitTree unit() { return path.getCompilationUnit(); }
    ClassTree tree() { return (ClassTree) path.getLeaf(); }
  }

  record Relation(int child, String keyword, String spelling, TypeElement target) {}

  public static void main(String[] args) throws Exception {
    var names = Files.readAllLines(Path.of("Sources.txt"));
    var inputs = new ArrayList<JavaFileObject>();
    var sources = new HashMap<URI, Integer>();
    for (int index = 0; index < names.size(); index++) {
      String name = new String(Base64.getDecoder().decode(names.get(index)), StandardCharsets.UTF_8);
      var uri = new URI("memory", null, "/" + index + "/" + name, null);
      String content = Files.readString(Path.of(index + ".txt"));
      var input = new SimpleJavaFileObject(uri, JavaFileObject.Kind.SOURCE) {
        @Override public CharSequence getCharContent(boolean ignoreEncodingErrors) { return content; }
      };
      inputs.add(input);
      sources.put(uri, index);
    }

    var compiler = ToolProvider.getSystemJavaCompiler();
    var diagnostics = new DiagnosticCollector<JavaFileObject>();
    try (var files = compiler.getStandardFileManager(diagnostics, Locale.ROOT, StandardCharsets.UTF_8)) {
      files.setLocationFromPaths(StandardLocation.CLASS_PATH, List.of());
      files.setLocationFromPaths(StandardLocation.SOURCE_PATH, List.of());
      var task = (JavacTask) compiler.getTask(null, files, diagnostics, List.of("-proc:none", "-Xmaxerrs", Integer.toString(MAX_ERRORS)), null, inputs);
      var units = task.parse();
      if (hasErrors(diagnostics)) {
        System.out.println("syntax");
        return;
      }
      if (!uniqueTypeNames(units)) {
        System.out.println("unverified");
        return;
      }
      task.analyze();
      var errors = diagnostics.getDiagnostics().stream()
          .filter(d -> d.getKind() == Diagnostic.Kind.ERROR)
          .toList();
      if (errors.size() >= MAX_ERRORS || errors.stream().anyMatch(d ->
          d.getSource() == null || d.getPosition() < 0 || d.getCode().equals("compiler.err.duplicate.class"))) {
        System.out.println("unverified");
        return;
      }
      boolean methodHierarchy = args[2].equals("method");
      var errorOffsets = new HashMap<URI, List<Long>>();
      var missingImplementations = new HashMap<URI, List<Long>>();
      for (var error : errors) {
        // javac reports a missing override at the class header even when its parent types resolved.
        var offsets = methodHierarchy && error.getCode().equals("compiler.err.does.not.override.abstract")
            ? missingImplementations : errorOffsets;
        offsets.computeIfAbsent(error.getSource().toUri(), ignored -> new ArrayList<>()).add(error.getPosition());
      }

      var trees = Trees.instance(task);
      var positions = trees.getSourcePositions();
      var declarations = new ArrayList<Declaration>();
      for (var unit : units) {
        int source = sources.get(unit.getSourceFile().toUri());
        for (var tree : unit.getTypeDecls()) {
          if (tree instanceof ClassTree type)
            collect(trees, positions, source, new TreePath(new TreePath(unit), type), declarations);
        }
      }

      int active = Integer.parseInt(args[0]);
      int cursor = Integer.parseInt(args[1]);
      if (methodHierarchy) {
        var relations = collectRelations(declarations, trees, units, errorOffsets, !errors.isEmpty());
        JavaMethodHierarchy.print(task.getElements(), task.getTypes(), trees, declarations, relations,
            errorOffsets, missingImplementations, active, cursor);
        return;
      }
      var identities = new IdentityHashMap<Element, Integer>();
      int center = -1;
      for (int index = 0; index < declarations.size(); index++) {
        var declaration = declarations.get(index);
        identities.put(declaration.type(), index);
        if (declaration.source() == active && declaration.start() <= cursor && cursor < declaration.end())
          center = index;
      }
      if (center < 0) {
        System.out.println("no-type");
        return;
      }

      boolean partial = !errors.isEmpty();
      var relations = collectRelations(declarations, trees, units, errorOffsets, partial);
      var uncertain = uncertainScopes(declarations, relations, Set.of());
      System.out.println("hierarchy\t" + center + "\t" + (partial || !uncertain.isEmpty()));
      for (var declaration : declarations) {
        System.out.println("type\t" + declaration.source() + "\t" + coordinates(declaration.unit(), declaration.start())
            + "\t" + declaration.type().getKind() + "\t" + encoded(declaration.type().getQualifiedName().toString()));
      }
      for (var edge : relations) {
        var enclosing = declarations.get(edge.child()).type().getEnclosingElement();
        if (edge.target() == null || uncertain.contains(enclosing)) {
          printRelation("unresolved", edge, encoded(edge.spelling()));
        } else {
          var target = identities.get(edge.target());
          if (target != null) printRelation("link", edge, target.toString());
          else printRelation("external", edge, encoded(edge.target().getQualifiedName().toString()));
        }
      }
    }
  }

  static List<Relation> collectRelations(List<Declaration> declarations, Trees trees,
      Iterable<? extends CompilationUnitTree> units,
      Map<URI, List<Long>> errorOffsets, boolean partial) {
    var positions = trees.getSourcePositions();
    var relations = new ArrayList<Relation>();
    var invalidImportUnits = new HashSet<URI>();
    for (var unit : units) {
      var uri = unit.getSourceFile().toUri();
      var offsets = errorOffsets.getOrDefault(uri, List.of());
      if (invalidImports(positions, unit, offsets)) invalidImportUnits.add(uri);
    }
    for (int index = 0; index < declarations.size(); index++) {
      var declaration = declarations.get(index);
      var tree = declaration.tree();
      var unit = declaration.unit();
      var uri = unit.getSourceFile().toUri();
      var offsets = errorOffsets.getOrDefault(uri, List.of());
      var superclass = tree.getExtendsClause();
      var interfaces = tree.getImplementsClause();
      var firstParent = superclass != null ? superclass : interfaces.isEmpty() ? null : interfaces.get(0);
      if (firstParent == null) continue;
      long headerEnd = positions.getStartPosition(unit, firstParent);
      // On an invalid import javac can return a same-package type as a recovery symbol.
      boolean invalidHeader = invalidImportUnits.contains(uri)
          || offsets.stream().anyMatch(offset -> declaration.start() <= offset && offset < headerEnd);
      if (superclass != null)
        relations.add(parentRelation(trees, index, declaration.path(), superclass, "extends",
            !invalidHeader && !errorIn(unit, positions, superclass, offsets), partial));
      String relation = declaration.type().getKind().isInterface() ? "extends" : "implements";
      for (var parent : interfaces)
        relations.add(parentRelation(trees, index, declaration.path(), parent, relation,
            !invalidHeader && !errorIn(unit, positions, parent, offsets), partial));
    }
    return relations;
  }

  static Set<Element> uncertainScopes(List<Declaration> declarations, List<Relation> relations,
      Collection<? extends Element> invalid) {
    var dependents = new IdentityHashMap<Element, List<Element>>();
    for (var declaration : declarations) {
      if (declaration.type().getEnclosingElement() instanceof TypeElement enclosing)
        dependents.computeIfAbsent(enclosing, ignored -> new ArrayList<>()).add(declaration.type());
    }
    var pending = new ArrayDeque<Element>(invalid);
    for (var edge : relations) {
      var child = declarations.get(edge.child()).type();
      if (edge.target() == null) pending.add(child);
      else dependents.computeIfAbsent(edge.target(), ignored -> new ArrayList<>()).add(child);
    }
    // A missing ancestor can introduce a member that shadows a name used inside an enclosing type.
    Set<Element> uncertain = Collections.newSetFromMap(new IdentityHashMap<>());
    while (!pending.isEmpty()) {
      var type = pending.remove();
      if (uncertain.add(type)) pending.addAll(dependents.getOrDefault(type, List.of()));
    }
    return uncertain;
  }

  static boolean uniqueTypeNames(Iterable<? extends CompilationUnitTree> units) {
    var names = new HashSet<String>();
    for (var unit : units) {
      String prefix = unit.getPackageName() == null ? "" : unit.getPackageName() + ".";
      if (!addTypeNames(unit.getTypeDecls(), prefix, names)) return false;
    }
    return true;
  }

  static boolean addTypeNames(List<? extends Tree> trees, String prefix, Set<String> names) {
    for (var tree : trees) {
      if (tree instanceof ClassTree type) {
        String name = prefix + type.getSimpleName();
        if (!names.add(name) || !addTypeNames(type.getMembers(), name + ".", names)) return false;
      }
    }
    return true;
  }

  static boolean hasErrors(DiagnosticCollector<JavaFileObject> diagnostics) {
    return diagnostics.getDiagnostics().stream().anyMatch(d -> d.getKind() == Diagnostic.Kind.ERROR);
  }

  static void collect(Trees trees, SourcePositions positions, int source, TreePath path, List<Declaration> declarations) {
    var tree = (ClassTree) path.getLeaf();
    var unit = path.getCompilationUnit();
    long start = positions.getStartPosition(unit, tree);
    long end = positions.getEndPosition(unit, tree);
    if (!(trees.getElement(path) instanceof TypeElement type) || start < 0 || end <= start) return;
    declarations.add(new Declaration(source, path, type, start, end));
    for (var member : tree.getMembers()) {
      if (member instanceof ClassTree nested)
        collect(trees, positions, source, new TreePath(path, nested), declarations);
    }
  }

  static boolean errorIn(CompilationUnitTree unit, SourcePositions positions, Tree tree, List<Long> errors) {
    long start = positions.getStartPosition(unit, tree);
    long end = positions.getEndPosition(unit, tree);
    return errors.stream().anyMatch(offset -> start <= offset && offset < end);
  }

  static Relation parentRelation(Trees trees, int child, TreePath path, Tree parent,
      String keyword, boolean reliable, boolean partial) {
    var reference = new TreePath(path, parent);
    var mirror = reliable ? trees.getTypeMirror(reference) : null;
    TypeElement target = null;
    if (mirror instanceof DeclaredType declared && mirror.getKind() == TypeKind.DECLARED) {
      var element = (TypeElement) declared.asElement();
      if (!partial || directTypeReference(trees, reference, element)) target = element;
    }
    return new Relation(child, keyword, parent.toString(), target);
  }

  static void printRelation(String kind, Relation relation, String target) {
    System.out.println(kind + "\t" + relation.child() + "\t" + relation.keyword() + "\t" + target);
  }

  static boolean explicitlyImports(CompilationUnitTree unit, TypeElement type) {
    return unit.getImports().stream()
        .anyMatch(tree -> type.getQualifiedName().contentEquals(tree.getQualifiedIdentifier().toString()));
  }

  // An inherited member can come from a recovered superclass of a different compilation unit.
  static boolean directTypeReference(Trees trees, TreePath reference, TypeElement type) {
    if (type.getNestingKind() != NestingKind.MEMBER) return true;
    var name = reference.getLeaf();
    if (name instanceof ParameterizedTypeTree generic)
      return directTypeReference(trees, new TreePath(reference, generic.getType()), type);
    if (name instanceof AnnotatedTypeTree annotated)
      return directTypeReference(trees, new TreePath(reference, annotated.getUnderlyingType()), type);
    var owner = (TypeElement) type.getEnclosingElement();
    if (name instanceof MemberSelectTree member) {
      var qualifier = new TreePath(reference, member.getExpression());
      return trees.getElement(qualifier) == owner && directTypeReference(trees, qualifier, owner);
    }
    for (var enclosing = reference.getParentPath(); enclosing != null; enclosing = enclosing.getParentPath()) {
      if (enclosing.getLeaf() instanceof ClassTree && trees.getElement(enclosing) == owner) return true;
    }
    return explicitlyImports(reference.getCompilationUnit(), type);
  }

  static boolean invalidImports(SourcePositions positions, CompilationUnitTree unit, List<Long> offsets) {
    return unit.getImports().stream().anyMatch(tree -> errorIn(unit, positions, tree, offsets));
  }

  static String coordinates(CompilationUnitTree unit, long start) {
    var lines = unit.getLineMap();
    long line = lines.getLineNumber(start);
    // getColumnNumber expands tab characters, while the editor counts UTF-16 code units.
    long column = start - lines.getStartPosition(line) + 1;
    return line + "\t" + column;
  }

  static String encoded(String value) {
    return Base64.getEncoder().encodeToString(value.getBytes(StandardCharsets.UTF_8));
  }
}
${javaMethodHierarchyScanner}
`;
