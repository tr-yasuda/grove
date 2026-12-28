import {
  JAVA_CODE_PATTERN_MAX_MATCHES,
  JAVA_CODE_PATTERN_MAX_SOURCE_BYTES,
} from "./javaCodePatternContract.ts";

export const javaCodePatternParser = String.raw`
class JavaCodePatternParser {
  private static final int MAX_MATCHES = ${JAVA_CODE_PATTERN_MAX_MATCHES};
  private static final int MAX_SOURCE_BYTES = ${JAVA_CODE_PATTERN_MAX_SOURCE_BYTES};
  private static final String PREFIX = "class GroveFragment { Object value() { return ";
  private static final java.util.regex.Pattern HOLE = java.util.regex.Pattern.compile(
      "\\$[_\\p{javaUnicodeIdentifierStart}][_\\p{javaUnicodeIdentifierPart}]*\\$");

  private record Span(int start, int end) {}
  private record Source(String text, CompilationUnitTree unit, SourcePositions positions) {
    Span span(Tree tree) {
      long start = positions.getStartPosition(unit, tree);
      long end = positions.getEndPosition(unit, tree);
      return start < 0 || end <= start || end > text.length() ? null : new Span((int) start, (int) end);
    }
    String slice(Span span) { return text.substring(span.start(), span.end()); }
  }
  private record Child(Tree tree, boolean value, boolean qualifier) {
    Child(Tree tree, boolean value) { this(tree, value, false); }
  }
  private record Shape(String attribute, List<Child> children) {}
  private record Node(Tree.Kind kind, String attribute, List<Node> children, String hole, Span span) {}
  private record Fragment(Source source, Node node, List<Node> holes) {}
  private record Binding(Tree tree, Span span) {}
  private record Match(Span span, Map<String, Binding> bindings) {}
  private record Inserted(Span span, Tree.Kind kind) {}
  private record Edit(Span before, Span after, String text, Map<Span, Inserted> inserted) {}

  static void print(CompilationUnitTree unit, SourcePositions positions, String text, Path dir) throws Exception {
    var source = new Source(text, unit, positions);
    var pattern = fragment(Files.readString(dir.resolve("Pattern.txt")));
    if (pattern == null) {
      System.out.println("pattern-syntax");
      return;
    }
    var selection = dir.resolve("Selection.txt");
    if (Files.exists(selection)) {
      preview(source, pattern, Files.readString(dir.resolve("Replacement.txt")), Files.readAllLines(selection));
    } else {
      var matches = matches(source, pattern, Set.of());
      boolean limited = matches.size() > MAX_MATCHES;
      System.out.println(limited ? "limited" : "matches");
      matches.stream().limit(MAX_MATCHES).forEach(match -> printSpan(match.span()));
    }
  }

  private static void printSpan(Span span) {
    System.out.println(span.start() + "\t" + span.end());
  }

  private static Source parse(String text) throws Exception {
    var compiler = ToolProvider.getSystemJavaCompiler();
    var diagnostics = new DiagnosticCollector<JavaFileObject>();
    try (var files = compiler.getStandardFileManager(diagnostics, Locale.ENGLISH, StandardCharsets.UTF_8)) {
      var task = GroveParser.task(compiler, files, diagnostics, "Input.java", text);
      var unit = task.parse().iterator().next();
      if (diagnostics.getDiagnostics().stream().anyMatch(d -> d.getKind() == Diagnostic.Kind.ERROR)) return null;
      return new Source(text, unit, Trees.instance(task).getSourcePositions());
    }
  }

  private static Fragment fragment(String expression) throws Exception {
    var source = parse(PREFIX + expression + "\n; } }");
    if (source == null || source.unit().getTypeDecls().size() != 1 ||
        !(source.unit().getTypeDecls().get(0) instanceof ClassTree type) || type.getMembers().size() != 1 ||
        !(type.getMembers().get(0) instanceof MethodTree method) || method.getBody().getStatements().size() != 1 ||
        !(method.getBody().getStatements().get(0) instanceof ReturnTree statement)) return null;
    var tree = statement.getExpression();
    if (tree == null || !new Span(PREFIX.length(), PREFIX.length() + expression.length()).equals(source.span(tree))) return null;
    var holes = new ArrayList<Node>();
    var node = patternNode(source, tree, true, holes);
    return node == null ? null : new Fragment(source, node, holes);
  }

  private static Node patternNode(Source source, Tree tree, boolean value, List<Node> holes) {
    var span = source.span(tree);
    if (span == null) return null;
    if (value && tree instanceof IdentifierTree identifier) {
      String name = identifier.getName().toString();
      if (HOLE.matcher(name).matches() && source.slice(span).equals(name)) {
        var hole = new Node(tree.getKind(), "", List.of(), name, span);
        holes.add(hole);
        return hole;
      }
    }
    var shape = shape(source, tree, value);
    if (shape == null) return null;
    var children = new ArrayList<Node>();
    for (var child : shape.children()) {
      var node = patternNode(source, child.tree(), child.value(), holes);
      if (node == null) return null;
      children.add(node);
    }
    return new Node(tree.getKind(), shape.attribute(), children, null, span);
  }

  private static Shape shape(Source source, Tree tree, boolean value) {
    if (tree instanceof IdentifierTree identifier) return new Shape(identifier.getName().toString(), List.of());
    if (tree instanceof LiteralTree) {
      var span = source.span(tree);
      return span == null ? null : new Shape(source.slice(span), List.of());
    }
    if (tree instanceof PrimitiveTypeTree primitive) return new Shape(primitive.getPrimitiveTypeKind().name(), List.of());
    if (tree instanceof MemberSelectTree select) {
      String name = select.getIdentifier().toString();
      boolean qualifier = value && !name.equals("class") && !name.equals("this") && !name.equals("super");
      return new Shape(name, List.of(new Child(select.getExpression(), qualifier, qualifier)));
    }
    if (tree instanceof MethodInvocationTree call) {
      Tree select = call.getMethodSelect();
      var children = new ArrayList<Child>();
      if (select instanceof MemberSelectTree member) children.add(new Child(member.getExpression(), value, value));
      for (var type : call.getTypeArguments()) children.add(new Child(type, false));
      for (var argument : call.getArguments()) children.add(new Child(argument, value));
      String name = select instanceof MemberSelectTree member
          ? "." + member.getIdentifier() : select.toString();
      return new Shape(name + " " + call.getTypeArguments().size(), children);
    }
    if (tree instanceof NewClassTree creation && creation.getClassBody() == null) {
      var children = new ArrayList<Child>();
      var qualifier = creation.getEnclosingExpression();
      if (qualifier != null) children.add(new Child(qualifier, value));
      for (var type : creation.getTypeArguments()) children.add(new Child(type, false));
      children.add(new Child(creation.getIdentifier(), false));
      for (var argument : creation.getArguments()) children.add(new Child(argument, value));
      return new Shape((qualifier != null) + " " + creation.getTypeArguments().size(), children);
    }
    if (tree instanceof InstanceOfTree test && test.getPattern() == null) {
      return new Shape("", List.of(new Child(test.getExpression(), value), new Child(test.getType(), false)));
    }
    if (tree instanceof ParenthesizedTree parens) return values(value, parens.getExpression());
    if (tree instanceof BinaryTree binary) return values(value, binary.getLeftOperand(), binary.getRightOperand());
    if (tree instanceof UnaryTree unary) {
      var operand = unary.getExpression();
      return writesOperand(unary) && !variableExpression(operand) ? null : values(value, operand);
    }
    if (tree instanceof ConditionalExpressionTree conditional) {
      return values(value, conditional.getCondition(), conditional.getTrueExpression(), conditional.getFalseExpression());
    }
    if (tree instanceof AssignmentTree assignment) {
      var variable = assignment.getVariable();
      return variableExpression(variable) ? values(value, variable, assignment.getExpression()) : null;
    }
    if (tree instanceof CompoundAssignmentTree assignment) {
      var variable = assignment.getVariable();
      return variableExpression(variable) ? values(value, variable, assignment.getExpression()) : null;
    }
    if (tree instanceof ArrayAccessTree access) return values(value, access.getExpression(), access.getIndex());
    if (tree instanceof TypeCastTree cast) {
      return new Shape("", List.of(new Child(cast.getType(), false), new Child(cast.getExpression(), value)));
    }
    if (tree instanceof ArrayTypeTree array) return new Shape("", List.of(new Child(array.getType(), false)));
    if (tree instanceof ParameterizedTypeTree type) {
      var children = new ArrayList<Child>();
      children.add(new Child(type.getType(), false));
      for (var argument : type.getTypeArguments()) children.add(new Child(argument, false));
      return new Shape("", children);
    }
    if (tree instanceof IntersectionTypeTree intersection) {
      return new Shape("", intersection.getBounds().stream().map(bound -> new Child(bound, false)).toList());
    }
    if (tree instanceof WildcardTree wildcard) {
      var bound = wildcard.getBound();
      return new Shape("", bound == null ? List.of() : List.of(new Child(bound, false)));
    }
    if (tree instanceof AnnotatedTypeTree annotated) {
      var children = new ArrayList<Child>();
      for (var annotation : annotated.getAnnotations()) children.add(new Child(annotation, false));
      children.add(new Child(annotated.getUnderlyingType(), false));
      return new Shape("", children);
    }
    if (tree instanceof AnnotationTree annotation) {
      var children = new ArrayList<Child>();
      children.add(new Child(annotation.getAnnotationType(), false));
      for (var argument : annotation.getArguments()) children.add(new Child(argument, false));
      return new Shape("", children);
    }
    return null;
  }

  private static Shape values(boolean value, ExpressionTree... trees) {
    return new Shape("", Arrays.stream(trees).map(tree -> new Child(tree, value)).toList());
  }

  private static boolean sameCapturedExpression(Source source, Binding before, Binding after) {
    if (before.tree().getKind() != after.tree().getKind()) return false;
    var beforeShape = shape(source, before.tree(), true);
    var afterShape = shape(source, after.tree(), true);
    if (beforeShape == null || afterShape == null) return source.slice(before.span()).equals(source.slice(after.span()));
    if (!beforeShape.attribute().equals(afterShape.attribute()) ||
        beforeShape.children().size() != afterShape.children().size()) return false;
    for (int index = 0; index < beforeShape.children().size(); index++) {
      var left = beforeShape.children().get(index).tree();
      var right = afterShape.children().get(index).tree();
      if (!sameCapturedExpression(source, new Binding(left, source.span(left)), new Binding(right, source.span(right)))) return false;
    }
    return true;
  }

  @FunctionalInterface
  private interface Capture {
    boolean accepts(Node placeholder, Tree tree, Span span, boolean qualifier);
  }

  private static boolean bind(Source source, Map<String, Binding> bindings, Node placeholder, Tree tree, Span span) {
    if (placeholder.hole().equals("$_$")) return true;
    var binding = new Binding(tree, span);
    var previous = bindings.putIfAbsent(placeholder.hole(), binding);
    return previous == null || sameCapturedExpression(source, previous, binding);
  }

  private static boolean match(Source source, Node example, Tree candidate, boolean qualifier, Capture capture) {
    if (example.hole() != null) {
      var span = source.span(candidate);
      return span != null && capture.accepts(example, candidate, span, qualifier);
    }
    if (example.kind() != candidate.getKind()) return false;
    var actual = shape(source, candidate, true);
    if (actual == null || !example.attribute().equals(actual.attribute()) ||
        example.children().size() != actual.children().size()) return false;
    for (int index = 0; index < actual.children().size(); index++) {
      var child = actual.children().get(index);
      if (!match(source, example.children().get(index), child.tree(), child.qualifier(), capture)) return false;
    }
    return true;
  }

  private static final Comparator<Span> SOURCE_ORDER =
      Comparator.comparingInt(Span::start).thenComparingInt(span -> -span.end());

  private static List<Match> matches(Source source, Fragment fragment, Set<Span> selection) {
    var found = new PriorityQueue<Match>(Comparator.comparing(Match::span, SOURCE_ORDER.reversed()));
    var seen = new HashSet<Span>();
    visitExpressions(source, (tree, span) -> {
      if (seen.contains(span) || (!selection.isEmpty() && !selection.contains(span))) return true;
      // TreeScanner can visit type arguments before a method receiver, even
      // when the receiver appears earlier in the file.
      if (found.size() > MAX_MATCHES && SOURCE_ORDER.compare(span, found.element().span()) >= 0) return true;
      var bindings = new HashMap<String, Binding>();
      if (match(source, fragment.node(), tree, false,
          (hole, candidate, captured, qualifier) ->
              (!qualifier || expressionQualifier(candidate)) && bind(source, bindings, hole, candidate, captured))) {
        seen.add(span);
        found.add(new Match(span, bindings));
        if (found.size() > MAX_MATCHES + 1) seen.remove(found.remove().span());
      }
      return selection.isEmpty() || found.size() < selection.size();
    });
    return found.stream().sorted(Comparator.comparing(Match::span, SOURCE_ORDER)).toList();
  }

  private static boolean expressionQualifier(Tree tree) {
    if (tree instanceof IdentifierTree identifier) return identifier.getName().contentEquals("this");
    if (tree instanceof MemberSelectTree member) {
      return member.getIdentifier().contentEquals("class") || member.getIdentifier().contentEquals("this") ||
          (!member.getIdentifier().contentEquals("super") && expressionQualifier(member.getExpression()));
    }
    return tree instanceof ParenthesizedTree || tree instanceof MethodInvocationTree ||
        tree instanceof NewClassTree || tree instanceof NewArrayTree || tree instanceof ArrayAccessTree ||
        tree instanceof LiteralTree || tree instanceof SwitchExpressionTree;
  }

  private static boolean writesOperand(UnaryTree unary) {
    return switch (unary.getKind()) {
      case PREFIX_INCREMENT, PREFIX_DECREMENT, POSTFIX_INCREMENT, POSTFIX_DECREMENT -> true;
      default -> false;
    };
  }

  private static boolean assignmentTarget(Tree parent, Tree tree) {
    if (parent instanceof AssignmentTree assignment) return assignment.getVariable() == tree;
    if (parent instanceof CompoundAssignmentTree assignment) return assignment.getVariable() == tree;
    return parent instanceof UnaryTree unary && writesOperand(unary) && unary.getExpression() == tree;
  }

  // parse() accepts some non-variables in assignment and update positions.
  private static boolean variableExpression(Tree tree) {
    while (tree instanceof ParenthesizedTree parens) tree = parens.getExpression();
    if (tree instanceof ArrayAccessTree) return true;
    CharSequence name;
    if (tree instanceof IdentifierTree identifier) name = identifier.getName();
    else if (tree instanceof MemberSelectTree member) name = member.getIdentifier();
    else return false;
    String identifier = name.toString();
    return !identifier.equals("class") && !identifier.equals("this") && !identifier.equals("super");
  }

  private static boolean valueChild(Tree tree, Tree parent, Tree ancestor) {
    if (parent == null) return false;
    if (parent instanceof VariableTree variable) return variable.getInitializer() == tree;
    if (parent instanceof ExpressionStatementTree || parent instanceof ReturnTree || parent instanceof ThrowTree ||
        parent instanceof YieldTree || parent instanceof AssertTree || parent instanceof ParenthesizedTree ||
        parent instanceof BinaryTree || parent instanceof UnaryTree || parent instanceof ConditionalExpressionTree ||
        parent instanceof CompoundAssignmentTree || parent instanceof ArrayAccessTree) return true;
    if (parent instanceof AssignmentTree assignment) {
      return !(ancestor instanceof AnnotationTree) || tree == assignment.getExpression();
    }
    // A bare name qualifying a member can be a type or package without attribution.
    if (parent instanceof MemberSelectTree || parent instanceof MemberReferenceTree) return expressionQualifier(tree);
    if (parent instanceof MethodInvocationTree call) return tree != call.getMethodSelect() && !call.getTypeArguments().contains(tree);
    if (parent instanceof NewClassTree creation) return tree != creation.getIdentifier() &&
        tree != creation.getClassBody() && !creation.getTypeArguments().contains(tree);
    if (parent instanceof NewArrayTree array) return array.getDimensions().contains(tree) ||
        (array.getInitializers() != null && array.getInitializers().contains(tree));
    if (parent instanceof TypeCastTree cast) return cast.getExpression() == tree;
    if (parent instanceof InstanceOfTree instance) return instance.getExpression() == tree;
    // javac represents the required delimiters around these constructs with
    // ParenthesizedTree. Only an additional pair belongs to the value expression.
    if (parent instanceof IfTree || parent instanceof WhileLoopTree || parent instanceof DoWhileLoopTree ||
        parent instanceof SwitchTree || parent instanceof SwitchExpressionTree || parent instanceof SynchronizedTree) {
      return !(tree instanceof ParenthesizedTree);
    }
    if (parent instanceof ForLoopTree loop) return loop.getCondition() == tree;
    if (parent instanceof EnhancedForLoopTree loop) return loop.getExpression() == tree;
    if (parent instanceof CaseTree || parent.getKind().name().equals("CONSTANT_CASE_LABEL")) return true;
    if (parent instanceof LambdaExpressionTree lambda) return lambda.getBody() == tree;
    if (parent instanceof AnnotationTree annotation) return !(tree instanceof AssignmentTree) && annotation.getArguments().contains(tree);
    return parent instanceof MethodTree method && method.getDefaultValue() == tree;
  }

  @FunctionalInterface
  private interface ExpressionVisit { boolean visit(ExpressionTree tree, Span span); }

  private static boolean isWrittenExpression(Source source, ExpressionTree expression, Span span) {
    // Enum constants have a synthetic NewClassTree whose span can cover only
    // the supplied arguments. An explicit constructor call includes its type.
    if (!(expression instanceof NewClassTree creation)) return true;
    var type = source.span(creation.getIdentifier());
    return type != null && type.start() >= span.start() && type.end() <= span.end();
  }

  private static void visitExpressions(Source source, ExpressionVisit visitor) {
    new TreeScanner<Void, Void>() {
      private boolean keepGoing = true;
      private Tree parent;
      private Tree ancestor;
      private boolean parentRequiresVariable;
      @Override public Void scan(Tree tree, Void unused) {
        if (tree == null || !keepGoing) return null;
        var previousParent = parent;
        var previousAncestor = ancestor;
        boolean previousRequirement = parentRequiresVariable;
        boolean requiresVariable = assignmentTarget(parent, tree) || (parent instanceof ParenthesizedTree && parentRequiresVariable);
        if (tree instanceof ExpressionTree expression && valueChild(tree, parent, ancestor) &&
            (!requiresVariable || variableExpression(tree))) {
          var span = source.span(tree);
          if (span != null && isWrittenExpression(source, expression, span)) keepGoing = visitor.visit(expression, span);
        }
        if (!keepGoing) return null;
        ancestor = parent;
        parent = tree;
        parentRequiresVariable = requiresVariable;
        super.scan(tree, unused);
        parent = previousParent;
        ancestor = previousAncestor;
        parentRequiresVariable = previousRequirement;
        return null;
      }
    }.scan(source.unit(), null);
  }

  private static void preview(Source source, Fragment pattern, String replacement, List<String> rows) throws Exception {
    var template = fragment(replacement);
    if (template == null) {
      System.out.println("replacement-syntax");
      return;
    }
    var names = new HashSet<String>();
    for (var hole : pattern.holes()) if (!hole.hole().equals("$_$")) names.add(hole.hole());
    if (template.holes().stream().anyMatch(hole -> !names.contains(hole.hole()))) {
      System.out.println("unbound-placeholder");
      return;
    }
    var selected = new HashSet<Span>();
    for (var row : rows) {
      var values = row.split("\t");
      selected.add(new Span(Integer.parseInt(values[0]), Integer.parseInt(values[1])));
    }
    var matches = matches(source, pattern, selected);
    if (matches.size() != rows.size()) {
      System.out.println("selection");
      return;
    }
    var updated = new StringBuilder();
    var edits = new ArrayList<Edit>();
    int previous = 0;
    for (var match : matches) {
      var span = match.span();
      if (span.start() < previous) {
        System.out.println("selection");
        return;
      }
      updated.append(source.text(), previous, span.start());
      var edit = expand(source, template, match, updated.length());
      if (edit == null || edit.after().end() > MAX_SOURCE_BYTES) {
        System.out.println("replacement-limit");
        return;
      }
      updated.append(edit.text());
      edits.add(edit);
      previous = span.end();
    }
    updated.append(source.text(), previous, source.text().length());
    var candidate = updated.toString();
    if (candidate.getBytes(StandardCharsets.UTF_8).length > MAX_SOURCE_BYTES) {
      System.out.println("replacement-limit");
      return;
    }
    var parsed = parse(candidate);
    if (parsed == null || !validEdits(parsed, template, edits)) {
      System.out.println("unsafe-replacement");
      return;
    }
    System.out.println("preview");
    for (var edit : edits) {
      var encoded = Base64.getEncoder().encodeToString(edit.text().getBytes(StandardCharsets.UTF_8));
      System.out.println(edit.before().start() + "\t" + edit.before().end() + "\t" + encoded);
    }
  }

  private static Edit expand(Source source, Fragment template, Match match, int start) {
    var inserted = new HashMap<Span, Inserted>();
    var text = new StringBuilder();
    int previous = template.node().span().start();
    for (var hole : template.holes()) {
      var span = hole.span();
      var binding = match.bindings().get(hole.hole());
      var bound = binding.span();
      text.append(template.source().text(), previous, span.start());
      int from = start + text.length();
      if (from + bound.end() - bound.start() > MAX_SOURCE_BYTES) return null;
      text.append(source.text(), bound.start(), bound.end());
      inserted.put(span, new Inserted(new Span(from, start + text.length()), binding.tree().getKind()));
      previous = span.end();
    }
    text.append(template.source().text(), previous, template.node().span().end());
    return new Edit(match.span(), new Span(start, start + text.length()), text.toString(), inserted);
  }

  private static boolean validEdits(Source source, Fragment template, List<Edit> edits) {
    var expected = new HashMap<Span, Edit>();
    for (var edit : edits) expected.put(edit.after(), edit);
    visitExpressions(source, (tree, span) -> {
      var edit = expected.get(span);
      if (edit != null && match(source, template.node(), tree, false, (hole, candidate, captured, qualifier) -> {
        var slot = edit.inserted().get(hole.span());
        return captured.equals(slot.span()) && candidate.getKind() == slot.kind();
      })) expected.remove(span);
      return !expected.isEmpty();
    });
    return expected.isEmpty();
  }
}
`;
