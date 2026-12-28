export const beanValidationParser = String.raw`
class BeanValidationParser extends TreeScanner<Void, Set<String>> {
  private static final String CONSTRAINT_PACKAGE = "jakarta.validation.constraints.";
  private static final int MAX_FINDINGS = 100;
  private static final Set<String> COMMON_ARGUMENTS = Set.of("message", "groups", "payload");
  private static final Set<String> CONSTRAINT_NAMES = Set.of("Size", "Digits", "DecimalMin", "DecimalMax", "Pattern", "List");

  private final CompilationUnitTree unit;
  private final SourcePositions positions;
  private final boolean japanese;
  private final Map<String, String> imports = new HashMap<>();
  private final NavigableMap<Long, String> findings = new TreeMap<>();

  BeanValidationParser(CompilationUnitTree unit, SourcePositions positions, Locale locale) {
    this.unit = unit;
    this.positions = positions;
    this.japanese = locale == Locale.JAPANESE;
    for (var imported : unit.getImports()) {
      var qualified = imported.getQualifiedIdentifier().toString();
      var name = qualified.substring(qualified.lastIndexOf('.') + 1);
      if (CONSTRAINT_NAMES.contains(name))
        imports.merge(name, imported.isStatic() ? "" : qualified,
            (first, last) -> first.equals(last) ? first : "");
    }
  }

  void printFindings() {
    var shadowedImports = new HashSet<String>();
    addShadowingTypes(unit.getTypeDecls(), shadowedImports);
    scan(unit.getTypeDecls(), shadowedImports);
    findings.forEach((position, message) -> System.out.println(position + "\t" + message));
  }

  @Override public Void visitClass(ClassTree type, Set<String> shadowedImports) {
    // An unresolved ancestor may introduce member types that hide explicit imports.
    if (type.getExtendsClause() != null || !type.getImplementsClause().isEmpty() ||
        type.getKind() == Tree.Kind.ANNOTATION_TYPE)
      return null;
    var classScope = new HashSet<>(shadowedImports);
    addShadowingTypes(type.getTypeParameters(), classScope);
    addShadowingTypes(type.getMembers(), classScope);
    for (var member : type.getMembers()) {
      if (member instanceof ClassTree || member instanceof MethodTree ||
          (member instanceof VariableTree && type.getKind() != Tree.Kind.INTERFACE))
        scan(member, classScope);
    }
    return null;
  }

  @Override public Void visitMethod(MethodTree method, Set<String> shadowedImports) {
    if (method.getModifiers().getFlags().contains(javax.lang.model.element.Modifier.STATIC)) return null;
    var methodScope = new HashSet<>(shadowedImports);
    addShadowingTypes(method.getTypeParameters(), methodScope);
    scan(method.getModifiers(), methodScope);
    scan(method.getReturnType(), methodScope);
    return scan(method.getParameters(), methodScope);
  }

  private void addShadowingTypes(List<? extends Tree> declarations, Set<String> shadowedImports) {
    for (var declaration : declarations) {
      String name;
      if (declaration instanceof ClassTree type) name = type.getSimpleName().toString();
      else if (declaration instanceof TypeParameterTree parameter) name = parameter.getName().toString();
      else continue;
      if (imports.containsKey(name)) shadowedImports.add(name);
    }
  }

  @Override public Void visitVariable(VariableTree variable, Set<String> shadowedImports) {
    if (variable.getModifiers().getFlags().contains(javax.lang.model.element.Modifier.STATIC)) return null;
    scan(variable.getModifiers(), shadowedImports);
    return scan(variable.getType(), shadowedImports);
  }

  @Override public Void visitAnnotation(AnnotationTree annotation, Set<String> shadowedImports) {
    long position = positions.getStartPosition(unit, annotation);
    if (position < 0 || findings.containsKey(position) ||
        (findings.size() == MAX_FINDINGS && position > findings.lastKey())) return null;
    var name = constraintName(annotation, shadowedImports);
    if (name.endsWith(".List")) {
      inspectRepeatedConstraints(annotation, name.substring(0, name.length() - ".List".length()), shadowedImports);
      return null;
    }
    var problem = switch (name) {
      case "Size" -> sizeProblem(readArguments(annotation, Set.of("min", "max")));
      case "Digits" -> digitsProblem(readArguments(annotation, Set.of("integer", "fraction")));
      case "DecimalMin", "DecimalMax" -> decimalProblem(readArguments(annotation, Set.of("value", "inclusive")).get("value"));
      case "Pattern" -> patternProblem(readArguments(annotation, Set.of("regexp", "flags")));
      default -> null;
    };
    if (problem != null) {
      findings.put(position, "@" + name + (japanese ? " の " : " ") + problem);
      if (findings.size() > MAX_FINDINGS) findings.pollLastEntry();
    }
    return null;
  }

  private String constraintName(AnnotationTree annotation, Set<String> shadowedImports) {
    var written = annotation.getAnnotationType();
    if (written instanceof IdentifierTree identifier)
      return importedConstraintName(identifier, shadowedImports);
    if (written instanceof MemberSelectTree member && member.getIdentifier().contentEquals("List") &&
        member.getExpression() instanceof IdentifierTree identifier) {
      var enclosing = importedConstraintName(identifier, shadowedImports);
      if (!enclosing.isEmpty()) return enclosing + ".List";
    }
    return "";
  }

  private String importedConstraintName(IdentifierTree identifier, Set<String> shadowedImports) {
    var simple = identifier.getName().toString();
    if (shadowedImports.contains(simple)) return "";
    var qualified = imports.getOrDefault(simple, "");
    return qualified.startsWith(CONSTRAINT_PACKAGE) ? qualified.substring(CONSTRAINT_PACKAGE.length()) : "";
  }

  private void inspectRepeatedConstraints(AnnotationTree wrapper, String constraint, Set<String> shadowedImports) {
    var arguments = readArguments(wrapper, Set.of("value"));
    if (arguments.size() != 1) return;
    var value = arguments.get("value");
    if (value instanceof NewArrayTree array && array.getInitializers() != null) {
      for (var item : array.getInitializers()) inspectRepeatedConstraint(item, constraint, shadowedImports);
    } else {
      inspectRepeatedConstraint(value, constraint, shadowedImports);
    }
  }

  private void inspectRepeatedConstraint(ExpressionTree item, String constraint, Set<String> shadowedImports) {
    if (item instanceof AnnotationTree annotation && constraintName(annotation, shadowedImports).equals(constraint))
      visitAnnotation(annotation, shadowedImports);
  }

  private Map<String, ExpressionTree> readArguments(AnnotationTree annotation, Set<String> checkedArguments) {
    var expressions = new HashMap<String, ExpressionTree>();
    for (var argument : annotation.getArguments()) {
      String name;
      ExpressionTree expression;
      if (argument instanceof AssignmentTree assignment && assignment.getVariable() instanceof IdentifierTree member) {
        name = member.getName().toString();
        expression = assignment.getExpression();
      } else {
        if (annotation.getArguments().size() != 1) return Map.of();
        name = "value";
        expression = argument;
      }
      if (!(checkedArguments.contains(name) || COMMON_ARGUMENTS.contains(name)) ||
          expressions.putIfAbsent(name, expression) != null) return Map.of();
    }
    return expressions;
  }

  private String sizeProblem(Map<String, ExpressionTree> arguments) {
    var min = integerLiteral(arguments.get("min"));
    var max = integerLiteral(arguments.get("max"));
    if (min != null && min < 0) return negative("min");
    if (max != null && max < 0) return negative("max");
    if (min != null && max != null && min > max)
      return japanese ? "min は max 以下にしてください。" : "min must be less than or equal to max.";
    return null;
  }

  private String digitsProblem(Map<String, ExpressionTree> arguments) {
    var integer = integerLiteral(arguments.get("integer"));
    var fraction = integerLiteral(arguments.get("fraction"));
    if (integer != null && integer < 0) return negative("integer");
    if (fraction != null && fraction < 0) return negative("fraction");
    return null;
  }

  private String negative(String argument) {
    return argument + (japanese ? " に負の値は指定できません。" : " must not be negative.");
  }

  private String decimalProblem(ExpressionTree expression) {
    if (!(literalValue(expression) instanceof String value)) return null;
    try {
      new java.math.BigDecimal(value);
      return null;
    } catch (NumberFormatException invalid) {
      return japanese ? "value に有効な 10 進数文字列を指定してください。" : "value must be a valid decimal string.";
    }
  }

  private String patternProblem(Map<String, ExpressionTree> arguments) {
    // COMMENTS can make a regexp valid that would fail to compile with the default flags.
    if (arguments.containsKey("flags") ||
        !(literalValue(arguments.get("regexp")) instanceof String value)) return null;
    try {
      java.util.regex.Pattern.compile(value);
      return null;
    } catch (java.util.regex.PatternSyntaxException invalid) {
      return japanese ? "regexp に有効な Java 正規表現を指定してください。" : "regexp must be a valid Java regular expression.";
    }
  }

  private static Object literalValue(ExpressionTree expression) {
    return withoutParentheses(expression) instanceof LiteralTree literal ? literal.getValue() : null;
  }

  private static Integer integerLiteral(ExpressionTree expression) {
    expression = withoutParentheses(expression);
    if (expression instanceof LiteralTree literal && literal.getValue() instanceof Integer value)
      return value;
    if (expression instanceof UnaryTree unary &&
        (unary.getKind() == Tree.Kind.UNARY_PLUS || unary.getKind() == Tree.Kind.UNARY_MINUS)) {
      var value = integerLiteral(unary.getExpression());
      if (value != null) return unary.getKind() == Tree.Kind.UNARY_MINUS ? -value : value;
    }
    return null;
  }

  private static ExpressionTree withoutParentheses(ExpressionTree expression) {
    while (expression instanceof ParenthesizedTree parentheses) expression = parentheses.getExpression();
    return expression;
  }
}
`;
