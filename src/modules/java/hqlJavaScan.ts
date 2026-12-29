export const hqlJavaScan = String.raw`
class HqlJavaScan {
  static final String HIBERNATE = "org.hibernate.annotations.";
  static final String JPA = JpaSourceScan.JPA;
  static final String UNRESOLVED_ENTITY_NAME = "unresolvedEntityName";
  enum AnnotationMatch { EXACT, POSSIBLE, NONE }

  static final Map<String, String> API = Map.ofEntries(
      Map.entry(JPA + "NamedQuery", "@Target(ElementType.TYPE) @Repeatable(NamedQueries.class)" +
          " public @interface NamedQuery { String name(); String query(); QueryHint[] hints() default {};" +
          " LockModeType lockMode() default LockModeType.NONE; Class<?> resultClass() default void.class; }"),
      Map.entry(JPA + "NamedQueries", "@Target(ElementType.TYPE) public @interface NamedQueries { NamedQuery[] value(); }"),
      Map.entry(JPA + "QueryHint", "@Target({}) public @interface QueryHint { String name(); String value(); }"),
      Map.entry(JPA + "LockModeType", "public enum LockModeType { READ, WRITE, OPTIMISTIC, OPTIMISTIC_FORCE_INCREMENT," +
          " PESSIMISTIC_READ, PESSIMISTIC_WRITE, PESSIMISTIC_FORCE_INCREMENT, NONE }"),
      Map.entry(JPA + "CacheRetrieveMode", "public enum CacheRetrieveMode { USE, BYPASS }"),
      Map.entry(JPA + "CacheStoreMode", "public enum CacheStoreMode { USE, BYPASS, REFRESH }"),
      Map.entry(HIBERNATE + "FlushModeType", "public enum FlushModeType { ALWAYS, AUTO, COMMIT, MANUAL, PERSISTENCE_CONTEXT }"),
      Map.entry(HIBERNATE + "CacheModeType", "public enum CacheModeType { GET, IGNORE, NORMAL, PUT, REFRESH }"),
      Map.entry(HIBERNATE + "NamedQuery", "@Target({ElementType.TYPE, ElementType.PACKAGE}) @Repeatable(NamedQueries.class)" +
          " public @interface NamedQuery { String name(); String query(); boolean cacheable() default false;" +
          " String cacheRegion() default \"\"; String comment() default \"\"; int fetchSize() default -1;" +
          " boolean readOnly() default false; int timeout() default -1; FlushModeType flushMode() default FlushModeType.PERSISTENCE_CONTEXT;" +
          " CacheModeType cacheMode() default CacheModeType.NORMAL;" +
          " jakarta.persistence.CacheStoreMode cacheStoreMode() default jakarta.persistence.CacheStoreMode.USE;" +
          " jakarta.persistence.CacheRetrieveMode cacheRetrieveMode() default jakarta.persistence.CacheRetrieveMode.USE; }"),
      Map.entry(HIBERNATE + "NamedQueries", "@Target({ElementType.TYPE, ElementType.PACKAGE})" +
          " public @interface NamedQueries { NamedQuery[] value(); }")
  );

  static void print(Iterable<? extends CompilationUnitTree> units, int active, JpaSourceScan.Scanner support) {
    var queries = new ArrayList<String>();
    var models = new ArrayList<String>();
    var scanner = new TreePathScanner<Void, Void>() {
      @Override public Void visitClass(ClassTree tree, Void unused) {
        var path = getCurrentPath();
        if (!(support.trees.getElement(path) instanceof TypeElement type)) return null;
        var unit = path.getCompilationUnit();
        int index = support.indices.get(unit.getSourceFile().toUri());
        if (index == active) {
          for (var annotation : tree.getModifiers().getAnnotations()) {
            if (support.invalid(unit, annotation) ||
                (annotationMatch(annotation, unit, HIBERNATE + "NamedQuery", support) != AnnotationMatch.EXACT &&
                 annotationMatch(annotation, unit, JPA + "NamedQuery", support) != AnnotationMatch.EXACT)) continue;
            var name = literal(annotation, "name");
            var query = literal(annotation, "query");
            long line = support.line(unit, annotation);
            if (line > 0 && name != null && !name.isEmpty() && query != null)
              queries.add("query\t" + line + "\t" + JpaSourceScan.encoded(name) + "\t" + JpaSourceScan.encoded(query));
          }
        }
        addEntityLinks(models, type, tree, path, index, support);
        for (var member : tree.getMembers()) if (member instanceof ClassTree) scan(member, unused);
        return null;
      }
    };
    for (var unit : units) {
      if (support.indices.containsKey(unit.getSourceFile().toUri())) scanner.scan(unit, null);
    }
    if (queries.size() > JpaSourceScan.MAX_MATCHES) {
      System.out.println("hqlTooMany");
      return;
    }
    if (models.contains(UNRESOLVED_ENTITY_NAME)) {
      System.out.println("hqlUnknownEntityName");
      return;
    }
    System.out.println("hql");
    queries.forEach(System.out::println);
    models.forEach(System.out::println);
  }

  static void addEntityLinks(List<String> models, TypeElement type, ClassTree tree, TreePath path,
      int index, JpaSourceScan.Scanner support) {
    var unit = path.getCompilationUnit();
    var entity = support.annotation(type, JPA + "Entity");
    if (type.getKind() != ElementKind.CLASS || entity == null ||
        !(support.trees.getTree(type, entity) instanceof AnnotationTree annotation)) return;
    var match = annotationMatch(annotation, unit, JPA + "Entity", support);
    if (match == AnnotationMatch.NONE) return;
    var name = support.value(entity);
    if (support.invalid(unit, annotation) || (name != null && !(name instanceof String))) {
      models.add(UNRESOLVED_ENTITY_NAME);
      return;
    }
    var declared = name instanceof String text && !text.isEmpty() ? text : type.getSimpleName().toString();
    var encodedEntity = JpaSourceScan.encoded(declared);
    var line = typeLine(tree, unit, support.projectSources.get(index), support);
    if (match == AnnotationMatch.POSSIBLE || line < 1) {
      models.add("possibleEntity\t" + encodedEntity);
      return;
    }
    models.add("entity\t" + index + "\t" + line + "\t" + encodedEntity);
    for (var field : support.findPersistentFields(type, Comparator.naturalOrder()).entrySet()) {
      models.add("attribute\t" + index + "\t" + field.getValue().line() + "\t" +
          encodedEntity + "\t" + JpaSourceScan.encoded(field.getKey()));
    }
    addPropertyLinks(models, encodedEntity, index, type, path, support);
  }

  static void addPropertyLinks(List<String> models, String encodedEntity, int index, TypeElement type,
      TreePath path, JpaSourceScan.Scanner support) {
    if (!support.canInspectDirectAttributes(type, path)) return;
    var unit = path.getCompilationUnit();

    var access = support.annotation(type, JPA + "Access");
    if (access != null && (!(support.value(access) instanceof VariableElement mode) ||
        !mode.getSimpleName().contentEquals("PROPERTY"))) return;
    var getters = new ArrayList<ExecutableElement>();
    var setters = new HashMap<String, List<ExecutableElement>>();
    boolean hasPropertyMapping = false;
    for (var member : type.getEnclosedElements()) {
      if (support.annotation(member, JPA + "Access") != null) return;
      if (member instanceof VariableElement field && support.persistentField(field) && support.hasJpaMapping(field)) return;
      if (!(member instanceof ExecutableElement method) || method.getKind() != ElementKind.METHOD ||
          method.getModifiers().contains(Modifier.STATIC) ||
          Collections.disjoint(method.getModifiers(), Set.of(Modifier.PUBLIC, Modifier.PROTECTED))) continue;
      if (!resolvedAccessorSignature(method, unit, support)) continue;
      var name = method.getSimpleName().toString();
      if (name.startsWith("set") && name.length() > 3 && method.getParameters().size() == 1 &&
          method.getReturnType().getKind() == TypeKind.VOID) {
        setters.computeIfAbsent(name, unused -> new ArrayList<>()).add(method);
        continue;
      }
      if (getterSuffix(method) == null || support.annotation(method, JPA + "Transient") != null) continue;
      getters.add(method);
      hasPropertyMapping |= support.hasJpaMapping(method);
    }
    if (access == null && !hasPropertyMapping) return;
    for (var getter : getters) {
      var suffix = getterSuffix(getter);
      if (setters.getOrDefault("set" + suffix, List.of()).stream().noneMatch(setter ->
          support.types.isSameType(setter.getParameters().get(0).asType(), getter.getReturnType()))) continue;
      var method = support.trees.getTree(getter);
      long line = support.line(unit, method.getReturnType());
      if (line > 0) models.add("attribute\t" + index + "\t" + line + "\t" + encodedEntity + "\t" +
          JpaSourceScan.encoded(propertyName(suffix)));
    }
  }

  static boolean resolvedAccessorSignature(ExecutableElement method, CompilationUnitTree unit,
      JpaSourceScan.Scanner support) {
    var declaration = support.trees.getTree(method);
    if (declaration == null || support.usesUnresolvedImport(unit, declaration)) return false;
    var positions = support.trees.getSourcePositions();
    long start = positions.getStartPosition(unit, declaration);
    long end = declaration.getBody() == null ? positions.getEndPosition(unit, declaration) :
        positions.getStartPosition(unit, declaration.getBody());
    return start >= 0 && end > start && !support.invalidRange(unit, start, end);
  }

  static String getterSuffix(ExecutableElement method) {
    if (!method.getParameters().isEmpty() || !method.getTypeParameters().isEmpty() ||
        method.getReturnType().getKind() == TypeKind.VOID) return null;
    var name = method.getSimpleName().toString();
    if (name.startsWith("get") && name.length() > 3) return name.substring(3);
    if (name.startsWith("is") && name.length() > 2 && method.getReturnType().getKind() == TypeKind.BOOLEAN)
      return name.substring(2);
    return null;
  }

  static String propertyName(String suffix) {
    if (suffix.length() > 1 && Character.isUpperCase(suffix.charAt(0)) && Character.isUpperCase(suffix.charAt(1)))
      return suffix;
    return Character.toLowerCase(suffix.charAt(0)) + suffix.substring(1);
  }

  static AnnotationMatch annotationMatch(AnnotationTree declaration, CompilationUnitTree unit,
      String qualified, JpaSourceScan.Scanner support) {
    var name = declaration.getAnnotationType();
    var annotationType = support.trees.getElement(TreePath.getPath(unit, name));
    if (!support.isApiAnnotation(annotationType, qualified) ||
        support.usesUnresolvedImport(unit, name)) return AnnotationMatch.NONE;
    if (name instanceof IdentifierTree && support.importErrors(unit).wildcard() &&
        unit.getImports().stream().noneMatch(declared -> !declared.isStatic() &&
            declared.getQualifiedIdentifier().toString().equals(qualified))) {
      // The unresolved wildcard could supply the same simple name as the built-in package.
      return AnnotationMatch.POSSIBLE;
    }
    return AnnotationMatch.EXACT;
  }

  static String literal(AnnotationTree annotation, String key) {
    String value = null;
    for (var argument : annotation.getArguments()) {
      if (!(argument instanceof AssignmentTree assignment) || !assignment.getVariable().toString().equals(key)) continue;
      if (value != null || !(assignment.getExpression() instanceof LiteralTree literal) ||
          !(literal.getValue() instanceof String text)) return null;
      value = text;
    }
    return value;
  }

  static long typeLine(ClassTree type, CompilationUnitTree unit, String source, JpaSourceScan.Scanner support) {
    var positions = support.trees.getSourcePositions();
    long start = Math.max(positions.getStartPosition(unit, type), positions.getEndPosition(unit, type.getModifiers()));
    if (start < 0 || start >= source.length()) return 0;
    int offset = JavaFieldPosition.nextToken(source, (int) start);
    // Unicode escapes can change comment boundaries before Javac finds the class.
    if (offset < 0 || offset >= source.length() || source.startsWith("\\u", offset) ||
        source.substring((int) start, offset).contains("\\u")) return 0;
    return unit.getLineMap().getLineNumber(offset);
  }
}
`;
