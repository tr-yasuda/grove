import { javaValueFlowConstants } from "./javaValueFlowConstants.ts";
import { javaValueFlowGraph } from "./javaValueFlowGraph.ts";

export const javaValueFlowParser = String.raw`

class JavaValueFlowParser {
  private final Trees trees;
  private final CompilationUnitTree unit;
  private final DiagnosticCollector<JavaFileObject> diagnostics;
  private final String source;
  private final int offset;
  private Element methodSymbol;
  private final JavaValueFlowGraph graph = new JavaValueFlowGraph();
  private List<JavaValueFlowGraph.Event> previous = List.of(graph.entry);
  private final Deque<Loop> loops = new ArrayDeque<>();
  private final List<JavaValueFlowGraph.Event> targets = new ArrayList<>();
  private JavaValueFlowGraph.Span selection;

  private record Loop(JavaValueFlowGraph.Event stop, JavaValueFlowGraph.Event resume) {}
  private record Branch(List<JavaValueFlowGraph.Event> exits, List<JavaValueFlowGraph.Event> values) {
    private static final Branch NONE = new Branch(List.of(), List.of());

    Branch joinWith(Branch other) {
      return new Branch(join(exits, other.exits), join(values, other.values));
    }

    Branch include(List<JavaValueFlowGraph.Event> inputs) {
      return exits.isEmpty() ? this : new Branch(exits, join(inputs, values));
    }
  }
  private record Condition(Branch whenTrue, Branch whenFalse) {
    Condition negated() { return new Condition(whenFalse, whenTrue); }
  }

  private JavaValueFlowParser(JavacTask task, CompilationUnitTree unit, DiagnosticCollector<JavaFileObject> diagnostics,
      String source, int offset) {
    this.trees = Trees.instance(task);
    this.unit = unit;
    this.diagnostics = diagnostics;
    this.source = source;
    this.offset = offset;
  }

  static void print(JavacTask task, CompilationUnitTree unit, DiagnosticCollector<JavaFileObject> diagnostics,
      String source, int offset) {
    try {
      new JavaValueFlowParser(task, unit, diagnostics, source, offset).print();
    } catch (JavaValueFlowGraph.Failure failure) {
      System.out.println(failure.getMessage());
    }
  }

  private void print() {
    var method = new TreePathScanner<TreePath, Void>() {
      @Override public TreePath visitMethod(MethodTree tree, Void unused) {
        var position = span(tree);
        if (position == null || !position.contains(offset) || tree.getBody() == null) return null;
        var nested = super.visitMethod(tree, unused);
        return nested != null ? nested : getCurrentPath();
      }
      @Override public TreePath reduce(TreePath match, TreePath previousMatch) {
        return match != null ? match : previousMatch;
      }
    }.scan(unit, null);
    if (method == null) throw new JavaValueFlowGraph.Failure("selection");

    var methodSpan = span(method.getLeaf());
    if (diagnostics.getDiagnostics().stream().anyMatch(d ->
        d.getKind() == Diagnostic.Kind.ERROR && methodSpan.start() <= d.getPosition() && d.getPosition() <= methodSpan.end()))
      throw new JavaValueFlowGraph.Failure("unresolved");

    methodSymbol = trees.getElement(method);
    if (methodSymbol == null) throw new JavaValueFlowGraph.Failure("unresolved");
    var declaration = (MethodTree) method.getLeaf();
    for (var parameter : declaration.getParameters()) {
      var name = declarationName(parameter);
      var local = requireLocal(new TreePath(method, parameter));
      select(name, event("parameter", name, local, List.of()));
    }
    statement(new TreePath(method, declaration.getBody()));
    if (targets.isEmpty()) throw new JavaValueFlowGraph.Failure("selection");
    graph.resolve();
    graph.print(targets, selection);
  }

  private JavaValueFlowGraph.Span span(Tree tree) {
    var positions = trees.getSourcePositions();
    long start = positions.getStartPosition(unit, tree);
    long end = positions.getEndPosition(unit, tree);
    return start < 0 || end <= start || end > source.length()
        ? null : new JavaValueFlowGraph.Span((int) start, (int) end);
  }

  private JavaValueFlowGraph.Span requiredSpan(Tree tree) {
    var span = span(tree);
    if (span == null) throw new JavaValueFlowGraph.Failure("unsupported");
    return span;
  }

  private JavaValueFlowGraph.Span declarationName(VariableTree tree) {
    // Javac's diagnostic caret identifies the declarator name even when the
    // AST ranges of several comma-separated declarations start at one type.
    int index = diagnostics.getDiagnostics().size();
    trees.printMessage(Diagnostic.Kind.NOTE, "", tree, unit);
    long start = diagnostics.getDiagnostics().get(index).getPosition();
    if (start < 0 || start >= source.length()) throw new JavaValueFlowGraph.Failure("unsupported");
    var name = new StringBuilder();
    int offset = (int) start;
    while (offset < source.length()) {
      var first = sourceCharacter(offset);
      var last = first;
      int codePoint = first.letter();
      if (Character.isHighSurrogate(first.letter()) && first.end() < source.length()) {
        var second = sourceCharacter(first.end());
        if (Character.isLowSurrogate(second.letter())) {
          codePoint = Character.toCodePoint(first.letter(), second.letter());
          last = second;
        }
      }
      if (!Character.isJavaIdentifierPart(codePoint)) break;
      if (!Character.isIdentifierIgnorable(codePoint)) name.appendCodePoint(codePoint);
      offset = last.end();
    }
    if (offset == start || !tree.getName().contentEquals(name))
      throw new JavaValueFlowGraph.Failure("unsupported");
    return new JavaValueFlowGraph.Span((int) start, offset);
  }

  private record SourceCharacter(char letter, int end) {}

  private SourceCharacter sourceCharacter(int offset) {
    if (!source.startsWith("\\u", offset)) return new SourceCharacter(source.charAt(offset), offset + 1);
    int digits = offset + 2;
    while (digits < source.length() && source.charAt(digits) == 'u') digits++;
    if (digits + 4 > source.length()) return new SourceCharacter('\\', offset + 1);
    try {
      return new SourceCharacter((char) Integer.parseInt(source.substring(digits, digits + 4), 16), digits + 4);
    } catch (NumberFormatException invalid) {
      return new SourceCharacter('\\', offset + 1);
    }
  }

  private Element local(Element element) {
    if (element == null || element.getEnclosingElement() != methodSymbol) return null;
    return switch (element.getKind()) {
      case LOCAL_VARIABLE, PARAMETER -> element;
      default -> null;
    };
  }

  private Element requireLocal(TreePath path) {
    var local = local(trees.getElement(path));
    if (local == null) throw new JavaValueFlowGraph.Failure("unresolved");
    return local;
  }

  private void select(JavaValueFlowGraph.Span span, JavaValueFlowGraph.Event event) {
    if (!span.contains(offset)) return;
    if (selection == null || span.start() > selection.start()) {
      targets.clear();
      selection = span;
    }
    if (span.equals(selection)) targets.add(event);
  }

  private static <T> List<T> join(List<T> left, List<T> right) {
    var joined = new ArrayList<T>(left);
    for (var value : right) if (!joined.contains(value)) joined.add(value);
    return joined;
  }

  private JavaValueFlowGraph.Event event(String role, JavaValueFlowGraph.Span span, Element local,
      List<JavaValueFlowGraph.Event> inputs) {
    var created = graph.add(new JavaValueFlowGraph.Point(role, span), local, previous, inputs);
    previous = List.of(created);
    return created;
  }

  private JavaValueFlowGraph.Event anchor() {
    return graph.add(null, null, List.of(), List.of());
  }

  private void statement(TreePath path) {
    var tree = path.getLeaf();
    switch (tree.getKind()) {
      case BLOCK -> {
        for (var statement : ((BlockTree) tree).getStatements()) {
          // Attributed constructors can contain an implicit super() with no source.
          if (span(statement) != null) statement(new TreePath(path, statement));
        }
      }
      case VARIABLE -> {
        var variable = (VariableTree) tree;
        var name = declarationName(variable);
        var initializer = variable.getInitializer();
        if (initializer == null) {
          if (name.contains(offset)) throw new JavaValueFlowGraph.Failure("uninitialized");
          return;
        }
        var inputs = expression(new TreePath(path, initializer));
        var evidence = new JavaValueFlowGraph.Span(name.start(), requiredSpan(initializer).end());
        select(name, event("write", evidence, requireLocal(path), inputs));
      }
      case EXPRESSION_STATEMENT -> expression(new TreePath(path, ((ExpressionStatementTree) tree).getExpression()));
      case IF -> {
        var branch = (IfTree) tree;
        var condition = test(new TreePath(path, branch.getCondition()));
        previous = condition.whenTrue().exits();
        statement(new TreePath(path, branch.getThenStatement()));
        var whenTrue = previous;
        previous = condition.whenFalse().exits();
        if (branch.getElseStatement() != null) statement(new TreePath(path, branch.getElseStatement()));
        previous = join(whenTrue, previous);
      }
      case WHILE_LOOP -> {
        var loop = (WhileLoopTree) tree;
        loop(path, loop.getCondition(), loop.getStatement(), List.of(), false);
      }
      case DO_WHILE_LOOP -> {
        var loop = (DoWhileLoopTree) tree;
        loop(path, loop.getCondition(), loop.getStatement(), List.of(), true);
      }
      case FOR_LOOP -> {
        var loop = (ForLoopTree) tree;
        for (var initializer : loop.getInitializer()) statement(new TreePath(path, initializer));
        loop(path, loop.getCondition(), loop.getStatement(), loop.getUpdate(), false);
      }
      case BREAK, CONTINUE -> {
        var label = tree instanceof BreakTree stop ? stop.getLabel() : ((ContinueTree) tree).getLabel();
        if (label != null || loops.isEmpty()) throw new JavaValueFlowGraph.Failure("unsupported");
        var destination = tree instanceof BreakTree ? loops.peek().stop() : loops.peek().resume();
        JavaValueFlowGraph.connect(previous, destination);
        previous = List.of();
      }
      case RETURN -> {
        var value = ((ReturnTree) tree).getExpression();
        if (value != null)
          event("return", requiredSpan(tree), null, expression(new TreePath(path, value)));
        previous = List.of();
      }
      case THROW -> {
        var value = ((ThrowTree) tree).getExpression();
        event("throw", requiredSpan(tree), null, expression(new TreePath(path, value)));
        previous = List.of();
      }
      case EMPTY_STATEMENT -> {}
      default -> throw new JavaValueFlowGraph.Failure("unsupported");
    }
  }

  private void loop(TreePath path, ExpressionTree test, StatementTree body, List<? extends ExpressionStatementTree> updates,
      boolean bodyFirst) {
    var repeat = anchor();
    var exit = anchor();
    var nextIteration = anchor();
    JavaValueFlowGraph.connect(previous, repeat);
    loops.push(new Loop(exit, nextIteration));
    if (bodyFirst) {
      previous = List.of(repeat);
      statement(new TreePath(path, body));
      JavaValueFlowGraph.connect(previous, nextIteration);
      previous = List.of(nextIteration);
      var condition = test(new TreePath(path, test));
      JavaValueFlowGraph.connect(condition.whenTrue().exits(), repeat);
      JavaValueFlowGraph.connect(condition.whenFalse().exits(), exit);
    } else {
      previous = List.of(repeat);
      if (test != null) {
        var condition = test(new TreePath(path, test));
        JavaValueFlowGraph.connect(condition.whenFalse().exits(), exit);
        previous = condition.whenTrue().exits();
      }
      statement(new TreePath(path, body));
      JavaValueFlowGraph.connect(previous, nextIteration);
      previous = List.of(nextIteration);
      for (var update : updates) statement(new TreePath(path, update));
      JavaValueFlowGraph.connect(previous, repeat);
    }
    loops.pop();
    previous = List.of(exit);
  }

  private Condition test(TreePath path) {
    var test = condition(path);
    // A condition can control execution without its value flowing into
    // values assigned by either branch.
    return new Condition(conditionSink(path, test.whenTrue()), conditionSink(path, test.whenFalse()));
  }

  private Branch conditionSink(TreePath path, Branch branch) {
    if (branch.exits().isEmpty()) return branch;
    previous = branch.exits();
    var sink = event("condition", requiredSpan(path.getLeaf()), null, branch.values());
    return new Branch(List.of(sink), branch.values());
  }

  private Condition condition(TreePath path) {
    var tree = path.getLeaf();
    return switch (tree.getKind()) {
      case PARENTHESIZED -> condition(new TreePath(path, ((ParenthesizedTree) tree).getExpression()));
      case TYPE_CAST -> condition(new TreePath(path, ((TypeCastTree) tree).getExpression()));
      case ASSIGNMENT -> {
        var assignment = (AssignmentTree) tree;
        var destination = operand(path, assignment.getVariable());
        var local = local(trees.getElement(destination));
        if (local == null) evaluateAddress(destination);
        var rhs = condition(new TreePath(path, assignment.getExpression()));
        yield new Condition(assignConditionBranch(path, destination, local, rhs.whenTrue()),
            assignConditionBranch(path, destination, local, rhs.whenFalse()));
      }
      case LOGICAL_COMPLEMENT ->
          condition(new TreePath(path, ((UnaryTree) tree).getExpression())).negated();
      case CONDITIONAL_AND, CONDITIONAL_OR -> shortCircuit(path, (BinaryTree) tree);
      case EQUAL_TO, NOT_EQUAL_TO -> equalityCondition(path, (BinaryTree) tree);
      case CONDITIONAL_EXPRESSION -> {
        var ternary = (ConditionalExpressionTree) tree;
        var selector = test(new TreePath(path, ternary.getCondition()));
        previous = selector.whenTrue().exits();
        var whenTrue = condition(new TreePath(path, ternary.getTrueExpression()));
        previous = selector.whenFalse().exits();
        var whenFalse = condition(new TreePath(path, ternary.getFalseExpression()));
        yield new Condition(whenTrue.whenTrue().joinWith(whenFalse.whenTrue()),
            whenTrue.whenFalse().joinWith(whenFalse.whenFalse()));
      }
      default -> ordinaryCondition(path);
    };
  }

  private Condition shortCircuit(TreePath path, BinaryTree binary) {
    var left = condition(new TreePath(path, binary.getLeftOperand()));
    boolean conjunction = binary.getKind() == Tree.Kind.CONDITIONAL_AND;
    var evaluateRight = conjunction ? left.whenTrue() : left.whenFalse();
    previous = evaluateRight.exits();
    var right = condition(new TreePath(path, binary.getRightOperand()));
    var rightTrue = right.whenTrue().include(evaluateRight.values());
    var rightFalse = right.whenFalse().include(evaluateRight.values());
    return conjunction
        ? new Condition(rightTrue, left.whenFalse().joinWith(rightFalse))
        : new Condition(left.whenTrue().joinWith(rightTrue), rightFalse);
  }

  private Condition ordinaryCondition(TreePath path) {
    var values = expression(path);
    var branch = new Branch(previous, values);
    var constant = JavaValueFlowConstants.condition(trees, path);
    return new Condition(Boolean.FALSE.equals(constant) ? Branch.NONE : branch,
        Boolean.TRUE.equals(constant) ? Branch.NONE : branch);
  }

  private Condition equalityCondition(TreePath path, BinaryTree binary) {
    var left = new TreePath(path, binary.getLeftOperand());
    var right = new TreePath(path, binary.getRightOperand());
    var leftConstant = JavaValueFlowConstants.condition(trees, left);
    var rightConstant = JavaValueFlowConstants.condition(trees, right);
    boolean unequal = binary.getKind() == Tree.Kind.NOT_EQUAL_TO;
    if (leftConstant != null) {
      var leftValues = expression(left);
      var rightBranches = condition(right);
      var sameTruth = new Condition(rightBranches.whenTrue().include(leftValues),
          rightBranches.whenFalse().include(leftValues));
      return leftConstant != unequal ? sameTruth : sameTruth.negated();
    }
    if (rightConstant != null) {
      var leftBranches = condition(left);
      var sameTruth = new Condition(evaluateConstantAfter(right, leftBranches.whenTrue()),
          evaluateConstantAfter(right, leftBranches.whenFalse()));
      return rightConstant != unequal ? sameTruth : sameTruth.negated();
    }
    return ordinaryCondition(path);
  }

  private Branch evaluateConstantAfter(TreePath operand, Branch branch) {
    if (branch.exits().isEmpty()) return branch;
    previous = branch.exits();
    var values = expression(operand);
    return new Branch(previous, join(branch.values(), values));
  }

  private Branch assignConditionBranch(TreePath path, TreePath destination, Element local, Branch branch) {
    if (branch.exits().isEmpty()) return branch;
    previous = branch.exits();
    var write = event(local == null ? "store" : "write", requiredSpan(path.getLeaf()), local, branch.values());
    if (local != null) select(requiredSpan(destination.getLeaf()), write);
    return new Branch(List.of(write), local == null ? branch.values() : List.of(write));
  }

  private List<JavaValueFlowGraph.Event> expression(TreePath path) {
    var type = trees.getTypeMirror(path);
    if (type != null && type.getKind() == TypeKind.ERROR) throw new JavaValueFlowGraph.Failure("unresolved");
    var tree = path.getLeaf();
    return switch (tree.getKind()) {
      case IDENTIFIER -> identifier(path);
      case MEMBER_SELECT -> {
        var member = (MemberSelectTree) tree;
        var symbol = trees.getElement(path);
        if (symbol != null && (symbol.getKind().isClass() || symbol.getKind().isInterface()
            || symbol.getKind() == ElementKind.PACKAGE)) yield List.of();
        consume("receiver", new TreePath(path, member.getExpression()));
        yield List.of(event("external", requiredSpan(tree), null, List.of()));
      }
      case PARENTHESIZED -> expression(new TreePath(path, ((ParenthesizedTree) tree).getExpression()));
      case TYPE_CAST -> expression(new TreePath(path, ((TypeCastTree) tree).getExpression()));
      case INT_LITERAL, LONG_LITERAL, FLOAT_LITERAL, DOUBLE_LITERAL, BOOLEAN_LITERAL, CHAR_LITERAL,
          STRING_LITERAL, NULL_LITERAL -> List.of(event("literal", requiredSpan(tree), null, List.of()));
      case UNARY_PLUS, UNARY_MINUS, BITWISE_COMPLEMENT, LOGICAL_COMPLEMENT ->
          expression(new TreePath(path, ((UnaryTree) tree).getExpression()));
      case PREFIX_INCREMENT, PREFIX_DECREMENT, POSTFIX_INCREMENT, POSTFIX_DECREMENT -> update(path);
      case ASSIGNMENT -> {
        var assignment = (AssignmentTree) tree;
        yield assign(path, assignment.getVariable(), assignment.getExpression(), false);
      }
      case MULTIPLY_ASSIGNMENT, DIVIDE_ASSIGNMENT, REMAINDER_ASSIGNMENT, PLUS_ASSIGNMENT, MINUS_ASSIGNMENT,
          LEFT_SHIFT_ASSIGNMENT, RIGHT_SHIFT_ASSIGNMENT, UNSIGNED_RIGHT_SHIFT_ASSIGNMENT,
          AND_ASSIGNMENT, XOR_ASSIGNMENT, OR_ASSIGNMENT -> {
        var assignment = (CompoundAssignmentTree) tree;
        yield assign(path, assignment.getVariable(), assignment.getExpression(), true);
      }
      case MULTIPLY, DIVIDE, REMAINDER, PLUS, MINUS, LEFT_SHIFT, RIGHT_SHIFT, UNSIGNED_RIGHT_SHIFT,
          LESS_THAN, GREATER_THAN, LESS_THAN_EQUAL, GREATER_THAN_EQUAL, EQUAL_TO, NOT_EQUAL_TO,
          AND, XOR, OR -> {
        var binary = (BinaryTree) tree;
        var left = expression(new TreePath(path, binary.getLeftOperand()));
        yield join(left, expression(new TreePath(path, binary.getRightOperand())));
      }
      case CONDITIONAL_AND, CONDITIONAL_OR -> {
        var condition = condition(path);
        var paths = condition.whenTrue().joinWith(condition.whenFalse());
        previous = paths.exits();
        yield paths.values();
      }
      case CONDITIONAL_EXPRESSION -> {
        var ternary = (ConditionalExpressionTree) tree;
        var condition = test(new TreePath(path, ternary.getCondition()));
        previous = condition.whenTrue().exits();
        var whenTrue = expression(new TreePath(path, ternary.getTrueExpression()));
        var afterTrue = previous;
        previous = condition.whenFalse().exits();
        var whenFalse = expression(new TreePath(path, ternary.getFalseExpression()));
        previous = join(afterTrue, previous);
        yield join(whenTrue, whenFalse);
      }
      case INSTANCE_OF -> {
        var check = (InstanceOfTree) tree;
        if (check.getPattern() != null) throw new JavaValueFlowGraph.Failure("unsupported");
        yield expression(new TreePath(path, check.getExpression()));
      }
      case METHOD_INVOCATION -> {
        var invocation = (MethodInvocationTree) tree;
        if (invocation.getMethodSelect() instanceof MemberSelectTree member) {
          var select = new TreePath(path, member);
          consume("receiver", new TreePath(select, member.getExpression()));
        }
        for (var argument : invocation.getArguments()) consume("argument", new TreePath(path, argument));
        yield List.of(event("external", requiredSpan(tree), null, List.of()));
      }
      case NEW_CLASS -> {
        var creation = (NewClassTree) tree;
        if (creation.getClassBody() != null) throw new JavaValueFlowGraph.Failure("unsupported");
        if (creation.getEnclosingExpression() != null)
          consume("receiver", new TreePath(path, creation.getEnclosingExpression()));
        for (var argument : creation.getArguments()) consume("argument", new TreePath(path, argument));
        yield List.of(event("external", requiredSpan(tree), null, List.of()));
      }
      case ARRAY_ACCESS -> {
        evaluateAddress(path);
        yield List.of(event("external", requiredSpan(tree), null, List.of()));
      }
      case NEW_ARRAY -> {
        var creation = (NewArrayTree) tree;
        for (var dimension : creation.getDimensions()) consume("argument", new TreePath(path, dimension));
        if (creation.getInitializers() != null)
          for (var initializer : creation.getInitializers()) consume("store", new TreePath(path, initializer));
        yield List.of(event("external", requiredSpan(tree), null, List.of()));
      }
      default -> throw new JavaValueFlowGraph.Failure("unsupported");
    };
  }

  private List<JavaValueFlowGraph.Event> identifier(TreePath path) {
    var symbol = trees.getElement(path);
    var local = local(symbol);
    if (local != null) return List.of(read(path, local, true));
    if (symbol != null && (symbol.getKind().isClass() || symbol.getKind().isInterface()
        || symbol.getKind() == ElementKind.PACKAGE)) return List.of();
    if (symbol == null) throw new JavaValueFlowGraph.Failure("unresolved");
    return List.of(event("external", requiredSpan(path.getLeaf()), null, List.of()));
  }

  private void consume(String role, TreePath path) {
    var inputs = expression(path);
    if (!inputs.isEmpty()) event(role, requiredSpan(path.getLeaf()), null, inputs);
  }

  private TreePath operand(TreePath path, ExpressionTree tree) {
    var operand = new TreePath(path, tree);
    while (operand.getLeaf() instanceof ParenthesizedTree wrapped)
      operand = new TreePath(operand, wrapped.getExpression());
    return operand;
  }

  private JavaValueFlowGraph.Event read(TreePath path, Element local, boolean selectRead) {
    var span = requiredSpan(path.getLeaf());
    var read = event("read", span, local, List.of());
    if (selectRead) select(span, read);
    return read;
  }

  private void evaluateAddress(TreePath path) {
    var tree = path.getLeaf();
    if (tree instanceof ArrayAccessTree access) {
      consume("receiver", new TreePath(path, access.getExpression()));
      consume("argument", new TreePath(path, access.getIndex()));
    } else if (tree instanceof MemberSelectTree member) {
      consume("receiver", new TreePath(path, member.getExpression()));
    } else if (!(tree instanceof IdentifierTree)) {
      throw new JavaValueFlowGraph.Failure("unsupported");
    }
  }

  private List<JavaValueFlowGraph.Event> assign(TreePath path, ExpressionTree variable, ExpressionTree value, boolean compound) {
    var destination = operand(path, variable);
    var local = local(trees.getElement(destination));
    var inputs = List.<JavaValueFlowGraph.Event>of();
    if (local == null) {
      evaluateAddress(destination);
      if (compound) inputs = List.of(event("external", requiredSpan(destination.getLeaf()), null, List.of()));
    } else if (compound) {
      inputs = List.of(read(destination, local, false));
    }
    inputs = join(inputs, expression(new TreePath(path, value)));
    var write = event(local == null ? "store" : "write", requiredSpan(path.getLeaf()), local, inputs);
    if (local == null) return inputs;
    select(requiredSpan(destination.getLeaf()), write);
    return List.of(write);
  }

  private List<JavaValueFlowGraph.Event> update(TreePath path) {
    var unary = (UnaryTree) path.getLeaf();
    var destination = operand(path, unary.getExpression());
    var local = local(trees.getElement(destination));
    if (local == null) evaluateAddress(destination);
    var old = local != null ? read(destination, local, false)
        : event("external", requiredSpan(destination.getLeaf()), null, List.of());
    var write = event(local == null ? "store" : "write", requiredSpan(unary), local, List.of(old));
    if (local != null) select(requiredSpan(destination.getLeaf()), write);
    return List.of(switch (unary.getKind()) {
      case POSTFIX_INCREMENT, POSTFIX_DECREMENT -> old;
      default -> local == null ? old : write;
    });
  }
}
${javaValueFlowGraph}
${javaValueFlowConstants}
`;
