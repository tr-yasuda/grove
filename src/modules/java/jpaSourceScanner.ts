import { hqlJavaScan } from "./hqlJavaScan.ts";
import { javaFieldPosition } from "./javaFieldPosition.ts";

export const jpaSourceScanner = String.raw`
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

class JpaSourceScan {
  static final String DATA = "jakarta.data.repository.";
  static final String JPA = "jakarta.persistence.";
  static final int MAX_ERRORS = 2048;
  static final int MAX_MATCHES = 512;
  static final Map<String, String> API = Map.ofEntries(
      Map.entry(DATA + "By", "@Target(ElementType.PARAMETER) public @interface By { String ID = \"id(this)\"; String value(); }"),
      Map.entry(DATA + "Find", "@Target(ElementType.METHOD) public @interface Find {}"),
      Map.entry(DATA + "Query", "@Target(ElementType.METHOD) public @interface Query { String value(); }"),
      Map.entry(DATA + "Param", "@Target(ElementType.PARAMETER) public @interface Param { String value(); }"),
      Map.entry(DATA + "Repository", "@Target(ElementType.TYPE) public @interface Repository {" +
          " String DEFAULT_DATA_STORE = \"\"; String ANY_PROVIDER = \"\";" +
          " String dataStore() default DEFAULT_DATA_STORE; String provider() default ANY_PROVIDER; }"),
      Map.entry(DATA + "DataRepository", "public interface DataRepository<T, K> {}"),
      Map.entry(DATA + "BasicRepository", "public interface BasicRepository<T, K> extends DataRepository<T, K> {}"),
      Map.entry(DATA + "CrudRepository", "public interface CrudRepository<T, K> extends BasicRepository<T, K> {}"),
      Map.entry(JPA + "Entity", "@Target(ElementType.TYPE) public @interface Entity { String name() default \"\"; }"),
      Map.entry(JPA + "Id", "@Target({ElementType.METHOD, ElementType.FIELD}) public @interface Id {}"),
      Map.entry(JPA + "EmbeddedId", "@Target({ElementType.METHOD, ElementType.FIELD}) public @interface EmbeddedId {}"),
      Map.entry(JPA + "Access", "@Target({ElementType.TYPE, ElementType.METHOD, ElementType.FIELD}) public @interface Access { AccessType value(); }"),
      Map.entry(JPA + "AccessType", "public enum AccessType { FIELD, PROPERTY }"),
      Map.entry(JPA + "Transient", "@Target({ElementType.METHOD, ElementType.FIELD}) public @interface Transient {}"),
      Map.entry(JPA + "GeneratedValue", "@Target({ElementType.METHOD, ElementType.FIELD}) public @interface GeneratedValue {" +
          " GenerationType strategy() default GenerationType.AUTO; String generator() default \"\"; }"),
      Map.entry(JPA + "GenerationType", "public enum GenerationType { TABLE, SEQUENCE, IDENTITY, UUID, AUTO }"),
      Map.entry(JPA + "Column", "@Target({ElementType.METHOD, ElementType.FIELD}) public @interface Column {" +
          " String name() default \"\"; boolean unique() default false; boolean nullable() default true;" +
          " boolean insertable() default true; boolean updatable() default true; String columnDefinition() default \"\";" +
          " String options() default \"\"; String table() default \"\"; int length() default 255; int precision() default 0;" +
          " int scale() default 0; int secondPrecision() default -1; CheckConstraint[] check() default {}; String comment() default \"\"; }"),
      Map.entry(JPA + "ManyToOne", "@Target({ElementType.METHOD, ElementType.FIELD}) public @interface ManyToOne {" +
          " Class<?> targetEntity() default void.class; CascadeType[] cascade() default {};" +
          " FetchType fetch() default FetchType.EAGER; boolean optional() default true; }"),
      Map.entry(JPA + "CascadeType", "public enum CascadeType { ALL, PERSIST, MERGE, REMOVE, REFRESH, DETACH }"),
      Map.entry(JPA + "FetchType", "public enum FetchType { LAZY, EAGER }"),
      Map.entry(JPA + "JoinColumn", "@Target({ElementType.METHOD, ElementType.FIELD}) @Repeatable(JoinColumns.class) public @interface JoinColumn {" +
          " String name() default \"\"; String referencedColumnName() default \"\"; boolean unique() default false;" +
          " boolean nullable() default true; boolean insertable() default true; boolean updatable() default true;" +
          " String columnDefinition() default \"\"; String options() default \"\"; String table() default \"\";" +
          " ForeignKey foreignKey() default @ForeignKey(ConstraintMode.PROVIDER_DEFAULT);" +
          " CheckConstraint[] check() default {}; String comment() default \"\"; }"),
      Map.entry(JPA + "JoinColumns", "@Target({ElementType.METHOD, ElementType.FIELD}) public @interface JoinColumns {" +
          " JoinColumn[] value(); ForeignKey foreignKey() default @ForeignKey(ConstraintMode.PROVIDER_DEFAULT); }"),
      Map.entry(JPA + "ForeignKey", "@Target({}) public @interface ForeignKey {" +
          " String name() default \"\"; ConstraintMode value() default ConstraintMode.CONSTRAINT;" +
          " String foreignKeyDefinition() default \"\"; String options() default \"\"; }"),
      Map.entry(JPA + "ConstraintMode", "public enum ConstraintMode { CONSTRAINT, NO_CONSTRAINT, PROVIDER_DEFAULT }"),
      Map.entry(JPA + "Table", "@Target(ElementType.TYPE) public @interface Table {" +
          " String name() default \"\"; String catalog() default \"\"; String schema() default \"\";" +
          " Index[] indexes() default {}; UniqueConstraint[] uniqueConstraints() default {};" +
          " CheckConstraint[] check() default {}; String options() default \"\"; String comment() default \"\"; }"),
      Map.entry(JPA + "Index", "@Target({}) public @interface Index {" +
          " String name() default \"\"; String columnList(); boolean unique() default false; String options() default \"\"; }"),
      Map.entry(JPA + "UniqueConstraint", "@Target({}) public @interface UniqueConstraint {" +
          " String name() default \"\"; String[] columnNames(); String options() default \"\"; }"),
      Map.entry(JPA + "CheckConstraint", "@Target({}) public @interface CheckConstraint {" +
          " String name() default \"\"; String constraint(); String options() default \"\"; }")
  );

  public static void main(String[] args) throws Exception {
    int active = Integer.parseInt(args[0]);
    boolean hql = args[1].equals("hql");
    var names = Files.readAllLines(Path.of("Sources.txt"));
    var inputs = new ArrayList<JavaFileObject>();
    var indices = new HashMap<URI, Integer>();
    var projectSources = new ArrayList<String>();
    for (int index = 0; index < names.size(); index++) {
      var name = new String(Base64.getDecoder().decode(names.get(index)), StandardCharsets.UTF_8);
      String content = Files.readString(Path.of(index + ".txt"));
      var source = source("/project/" + index + "/" + name, content);
      projectSources.add(content);
      inputs.add(source);
      indices.put(source.toUri(), index);
    }
    var definitions = new HashMap<>(API);
    if (hql) definitions.putAll(HqlJavaScan.API);
    for (var definition : definitions.entrySet()) {
      String qualified = definition.getKey();
      inputs.add(source(apiPath(qualified), "package " + qualified.substring(0, qualified.lastIndexOf('.')) +
          "; import java.lang.annotation.*; " + definition.getValue()));
    }
    var compiler = ToolProvider.getSystemJavaCompiler();
    var diagnostics = new DiagnosticCollector<JavaFileObject>();
    try (var files = compiler.getStandardFileManager(diagnostics, Locale.ROOT, StandardCharsets.UTF_8)) {
      files.setLocationFromPaths(StandardLocation.CLASS_PATH, List.of());
      files.setLocationFromPaths(StandardLocation.SOURCE_PATH, List.of());
      var options = new ArrayList<>(List.of("-proc:none", "-Xmaxerrs", Integer.toString(MAX_ERRORS)));
      if (hql) options.add("-XDallowStringFolding=false");
      var task = (JavacTask) compiler.getTask(null, files, diagnostics, options, null, inputs);
      var units = task.parse();
      var syntaxErrors = errors(diagnostics);
      if (!syntaxErrors.isEmpty()) {
        System.out.println(syntaxErrors.stream().anyMatch(error -> error.getSource() != null &&
            Objects.equals(indices.get(error.getSource().toUri()), active)) ? "syntax" : hql ? "hqlIncomplete" : "jakartaFindIncomplete");
        return;
      }
      var trees = Trees.instance(task);
      task.analyze();
      var errors = errors(diagnostics);
      if (errors.size() >= MAX_ERRORS || errors.stream().anyMatch(error -> error.getSource() == null ||
          error.getCode().equals("compiler.err.duplicate.class"))) {
        System.out.println(hql ? "hqlIncomplete" : "unresolved");
        return;
      }
      var errorPositions = new HashMap<URI, List<Long>>();
      for (var error : errors)
        errorPositions.computeIfAbsent(error.getSource().toUri(), unused -> new ArrayList<>()).add(error.getPosition());
      var scanner = new Scanner(trees, task.getElements(), task.getTypes(), indices, projectSources, errorPositions);
      if (hql) {
        HqlJavaScan.print(units, active, scanner);
        return;
      }
      for (var unit : units) {
        if (Objects.equals(indices.get(unit.getSourceFile().toUri()), active)) {
          scanner.scan(unit, null);
          break;
        }
      }
      if (scanner.matches.size() > MAX_MATCHES) {
        System.out.println("jakartaFindTooMany");
        return;
      }
      System.out.println("jakartaFind");
      scanner.matches.forEach(System.out::println);
    }
  }

  static String apiPath(String qualified) { return "/api/" + qualified.replace('.', '/') + ".java"; }

  static JavaFileObject source(String name, String content) throws Exception {
    return new SimpleJavaFileObject(new URI("memory", null, name, null), JavaFileObject.Kind.SOURCE) {
      @Override public CharSequence getCharContent(boolean ignoreEncodingErrors) { return content; }
    };
  }

  static List<Diagnostic<? extends JavaFileObject>> errors(DiagnosticCollector<JavaFileObject> diagnostics) {
    return diagnostics.getDiagnostics().stream().filter(diagnostic -> diagnostic.getKind() == Diagnostic.Kind.ERROR).toList();
  }

  static String encoded(CharSequence value) {
    return Base64.getEncoder().encodeToString(value.toString().getBytes(StandardCharsets.UTF_8));
  }

  record Field(VariableElement element, int sourceIndex, long line) {}
  record ImportErrors(Set<String> names, boolean wildcard) {}

  static final TreeScanner<Void, Set<String>> SIGNATURE_NAMES = new TreeScanner<>() {
    @Override public Void visitClass(ClassTree tree, Set<String> names) {
      scan(tree.getModifiers(), names);
      scan(tree.getTypeParameters(), names);
      scan(tree.getExtendsClause(), names);
      scan(tree.getImplementsClause(), names);
      scan(tree.getPermitsClause(), names);
      return null;
    }

    @Override public Void visitMethod(MethodTree tree, Set<String> names) {
      scan(tree.getModifiers(), names);
      scan(tree.getTypeParameters(), names);
      scan(tree.getReturnType(), names);
      scan(tree.getReceiverParameter(), names);
      scan(tree.getParameters(), names);
      scan(tree.getThrows(), names);
      return null;
    }

    @Override public Void visitVariable(VariableTree tree, Set<String> names) {
      scan(tree.getModifiers(), names);
      scan(tree.getType(), names);
      return null;
    }

    @Override public Void visitIdentifier(IdentifierTree tree, Set<String> names) {
      names.add(tree.getName().toString());
      return null;
    }
  };

  static final class Scanner extends TreePathScanner<Void, Void> {
    final Trees trees;
    final Elements elements;
    final Types types;
    final Map<URI, Integer> indices;
    final List<String> projectSources;
    final Map<URI, List<Long>> errors;
    final Map<TypeElement, Map<String, Field>> entityFields = new HashMap<>();
    final Map<CompilationUnitTree, ImportErrors> imports = new HashMap<>();
    final List<String> matches = new ArrayList<>();

    Scanner(Trees trees, Elements elements, Types types, Map<URI, Integer> indices,
        List<String> projectSources, Map<URI, List<Long>> errors) {
      this.trees = trees;
      this.elements = elements;
      this.types = types;
      this.indices = indices;
      this.projectSources = projectSources;
      this.errors = errors;
    }

    @Override public Void visitCompilationUnit(CompilationUnitTree unit, Void unused) {
      if (importErrors(unit).wildcard()) return null;
      return super.visitCompilationUnit(unit, unused);
    }

    @Override public Void visitClass(ClassTree type, Void unused) {
      if (invalidClassHeader(getCurrentPath().getCompilationUnit(), type)) return null;
      return super.visitClass(type, unused);
    }

    @Override public Void visitMethod(MethodTree node, Void unused) {
      if (matches.size() > MAX_MATCHES ||
          !(trees.getElement(getCurrentPath()) instanceof ExecutableElement method) ||
          !(method.getEnclosingElement() instanceof TypeElement repository) ||
          repository.getKind() != ElementKind.INTERFACE || annotation(repository, DATA + "Repository") == null ||
          !method.getModifiers().contains(Modifier.ABSTRACT) || annotation(method, DATA + "Find") == null ||
          annotation(method, DATA + "Query") != null) return null;

      var methodUnit = getCurrentPath().getCompilationUnit();
      if (invalid(methodUnit, node) || usesUnresolvedImport(methodUnit, node)) return null;
      var entity = returnedEntity(method.getReturnType());
      if (entity == null) return null;
      var fields = entityFields.computeIfAbsent(entity, type -> findPersistentFields(type, String.CASE_INSENSITIVE_ORDER));
      if (fields.isEmpty()) return null;
      long methodLine = line(methodUnit, node.getReturnType());
      if (methodLine < 1) return null;

      for (var parameter : method.getParameters()) {
        var by = annotation(parameter, DATA + "By");
        String mappedBy = by == null ? "parameterName" : "by";
        Object attribute = by == null ? parameter.getSimpleName().toString() : literalByValue(parameter, by);
        if (!(attribute instanceof String name) || name.contains("_")) continue;
        var field = fields.get(name);
        if (field == null || !types.isSameType(parameter.asType(), field.element().asType())) continue;
        matches.add(encoded(method.getSimpleName()) + "\t" + methodLine + "\t" + encoded(parameter.getSimpleName()) +
            "\t" + mappedBy + "\t" + encoded(name) + "\t" + field.sourceIndex() + "\t" + field.line());
        if (matches.size() > MAX_MATCHES) break;
      }
      return null;
    }

    Map<String, Field> findPersistentFields(TypeElement entity, Comparator<String> nameOrder) {
      var entityPath = trees.getPath(entity);
      if (entityPath == null || !(entityPath.getLeaf() instanceof ClassTree entityTree)) return Map.of();
      var unit = entityPath.getCompilationUnit();
      var index = indices.get(unit.getSourceFile().toUri());
      if (index == null || !canInspectDirectAttributes(entity, entityPath) || !fieldAccess(entity, unit)) return Map.of();

      var fields = new HashMap<String, Field>();
      var seenNames = new TreeSet<String>(nameOrder);
      var ambiguousNames = new TreeSet<String>(nameOrder);
      var positions = trees.getSourcePositions();
      VariableTree previous = null;
      for (var member : entityTree.getMembers()) {
        if (!(member instanceof VariableTree declaration)) continue;
        long offset = JavaFieldPosition.start(unit, positions, projectSources.get(index), declaration, previous);
        previous = declaration;
        if (!(trees.getElement(new TreePath(entityPath, declaration)) instanceof VariableElement field) ||
            !persistentField(field)) continue;
        String name = field.getSimpleName().toString();
        if (!seenNames.add(name)) ambiguousNames.add(name);
        if (offset < 0 || invalid(unit, declaration) || usesUnresolvedImport(unit, declaration)) continue;
        long line = unit.getLineMap().getLineNumber(Math.max(offset, positions.getStartPosition(unit, declaration.getType())));
        fields.put(name, new Field(field, index, line));
      }
      fields.keySet().removeIf(ambiguousNames::contains);
      return fields;
    }

    @Override public Void visitBlock(BlockTree node, Void unused) { return null; }

    TypeElement returnedEntity(TypeMirror returnType) {
      if (!(returnType instanceof DeclaredType outer) || returnType.getKind() == TypeKind.ERROR) return null;
      var type = (TypeElement) outer.asElement();
      if (type.getQualifiedName().contentEquals("java.util.Optional") &&
          elements.getModuleOf(type).getQualifiedName().contentEquals("java.base")) {
        if (outer.getTypeArguments().size() != 1 ||
            outer.getTypeArguments().get(0).getKind() != TypeKind.DECLARED) return null;
        type = (TypeElement) types.asElement(outer.getTypeArguments().get(0));
      }
      return annotation(type, JPA + "Entity") == null ? null : type;
    }

    boolean canInspectDirectAttributes(TypeElement entity, TreePath entityPath) {
      var unit = entityPath.getCompilationUnit();
      if (importErrors(unit).wildcard() || entity.getKind() != ElementKind.CLASS ||
          !entity.getTypeParameters().isEmpty() ||
          !types.isSameType(entity.getSuperclass(), elements.getTypeElement("java.lang.Object").asType())) return false;
      for (var path = entityPath; path != null && path.getLeaf() instanceof ClassTree enclosing; path = path.getParentPath())
        if (invalidClassHeader(unit, enclosing)) return false;
      return true;
    }

    boolean fieldAccess(TypeElement entity, CompilationUnitTree unit) {
      var access = annotation(entity, JPA + "Access");
      if (access != null && (!(value(access) instanceof VariableElement mode) ||
          !mode.getSimpleName().contentEquals("FIELD"))) return false;
      boolean fieldMapping = false;
      for (var member : entity.getEnclosedElements()) {
        if (annotation(member, JPA + "Access") != null) return false;
        if (trees.getTree(member) instanceof MethodTree method && member.getKind() == ElementKind.METHOD) {
          if (hasJpaMapping(member)) return false;
          String name = method.getName().toString();
          if (method.getParameters().isEmpty() && (name.startsWith("get") || name.startsWith("is")) &&
              method.getModifiers().getAnnotations().stream().anyMatch(annotation ->
                  invalid(unit, annotation) || usesUnresolvedImport(unit, annotation))) return false;
        }
        if (member instanceof VariableElement field && persistentField(field) && hasJpaMapping(field) &&
            trees.getTree(field) instanceof VariableTree declaration && !usesUnresolvedImport(unit, declaration.getModifiers()))
          fieldMapping = true;
      }
      return access != null || fieldMapping;
    }

    boolean persistentField(VariableElement field) {
      var modifiers = field.getModifiers();
      return field.getKind() == ElementKind.FIELD && !modifiers.contains(Modifier.STATIC) &&
          !modifiers.contains(Modifier.TRANSIENT) && !modifiers.contains(Modifier.FINAL) &&
          annotation(field, JPA + "Transient") == null;
    }

    boolean hasJpaMapping(Element member) {
      return member.getAnnotationMirrors().stream().anyMatch(annotation -> {
        var type = (TypeElement) annotation.getAnnotationType().asElement();
        String name = type.getQualifiedName().toString();
        return name.startsWith(JPA) && !name.equals(JPA + "Transient") && annotation(member, name) != null;
      });
    }

    AnnotationMirror annotation(Element element, String qualified) {
      for (var annotation : element.getAnnotationMirrors()) {
        if (isApiAnnotation(annotation.getAnnotationType().asElement(), qualified)) return annotation;
      }
      return null;
    }

    boolean isApiAnnotation(Element element, String qualified) {
      if (!(element instanceof TypeElement type) || !type.getQualifiedName().contentEquals(qualified)) return false;
      var path = trees.getPath(type);
      return path != null && path.getCompilationUnit().getSourceFile().toUri().getPath().equals(apiPath(qualified));
    }

    Object value(AnnotationMirror annotation) {
      return annotation.getElementValues().values().stream().findFirst().map(AnnotationValue::getValue).orElse(null);
    }

    Object literalByValue(VariableElement parameter, AnnotationMirror annotation) {
      if (!(trees.getTree(parameter, annotation) instanceof AnnotationTree source) ||
          source.getArguments().size() != 1) return null;
      var argument = source.getArguments().get(0);
      var expression = argument instanceof AssignmentTree assignment ? assignment.getExpression() : argument;
      return expression instanceof LiteralTree literal ? literal.getValue() : null;
    }

    ImportErrors importErrors(CompilationUnitTree unit) {
      return imports.computeIfAbsent(unit, compilationUnit -> {
        var names = new HashSet<String>();
        boolean wildcard = false;
        for (var declaration : compilationUnit.getImports()) {
          if (!invalid(compilationUnit, declaration)) continue;
          if (!(declaration.getQualifiedIdentifier() instanceof MemberSelectTree reference) ||
              reference.getIdentifier().contentEquals("*")) wildcard = true;
          else names.add(reference.getIdentifier().toString());
        }
        return new ImportErrors(names, wildcard);
      });
    }

    boolean usesUnresolvedImport(CompilationUnitTree unit, Tree signature) {
      var unresolved = importErrors(unit).names();
      if (unresolved.isEmpty()) return false;
      var referenced = new HashSet<String>();
      SIGNATURE_NAMES.scan(signature, referenced);
      return !Collections.disjoint(unresolved, referenced);
    }

    boolean invalidClassHeader(CompilationUnitTree unit, ClassTree tree) {
      var positions = trees.getSourcePositions();
      long start = positions.getStartPosition(unit, tree);
      long end = positions.getEndPosition(unit, tree);
      for (var member : tree.getMembers()) {
        long memberStart = positions.getStartPosition(unit, member);
        if (memberStart > start && memberStart < end) end = memberStart;
      }
      return invalidRange(unit, start, end) || usesUnresolvedImport(unit, tree);
    }

    boolean invalid(CompilationUnitTree unit, Tree tree) {
      var positions = trees.getSourcePositions();
      return invalidRange(unit, positions.getStartPosition(unit, tree), positions.getEndPosition(unit, tree));
    }

    boolean invalidRange(CompilationUnitTree unit, long start, long end) {
      return errors.getOrDefault(unit.getSourceFile().toUri(), List.of()).stream()
          .anyMatch(position -> position < 0 || (start <= position && position < end));
    }

    long line(CompilationUnitTree unit, Tree tree) {
      long offset = trees.getSourcePositions().getStartPosition(unit, tree);
      return offset < 0 ? 0 : unit.getLineMap().getLineNumber(offset);
    }
  }
}
${javaFieldPosition}
${hqlJavaScan}
`;
