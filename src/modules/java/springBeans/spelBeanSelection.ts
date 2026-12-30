export const spelBeanSelection = String.raw`
  static final class SpelSelection extends TreePathScanner<Void, Void> {
    final Trees trees;
    final Map<String, URI> spring;
    final String source;
    final int cursor;
    final List<Long> errors;
    boolean unresolved;
    String reference;

    SpelSelection(Trees trees, Map<String, URI> spring, String source, int cursor, List<Long> errors) {
      this.trees = trees;
      this.spring = spring;
      this.source = source;
      this.cursor = cursor;
      this.errors = errors;
    }

    @Override public Void visitAnnotation(AnnotationTree node, Void unused) {
      var unit = getCurrentPath().getCompilationUnit();
      var positions = trees.getSourcePositions();
      if (node.getArguments().size() != 1
          || positions.getStartPosition(unit, node) > cursor
          || positions.getEndPosition(unit, node) <= cursor) return null;
      var annotation = trees.getElement(new TreePath(getCurrentPath(), node.getAnnotationType()));
      if (annotation == null) return null;
      var definition = trees.getPath(annotation);
      if (definition == null) return null;
      var uri = definition.getCompilationUnit().getSourceFile().toUri();
      String expected = spring.get(PRE_AUTHORIZE).equals(uri) ? PRE_AUTHORIZE : POST_AUTHORIZE;
      if (!spring.get(expected).equals(uri)) return null;
      ExpressionTree argument = node.getArguments().get(0);
      if (argument instanceof AssignmentTree assignment) {
        if (!(assignment.getVariable() instanceof IdentifierTree member) || !member.getName().contentEquals("value")) return null;
        argument = assignment.getExpression();
      }
      if (!(argument instanceof LiteralTree literal) || !(literal.getValue() instanceof String expression)) return null;
      int start = (int) positions.getStartPosition(unit, literal);
      int end = (int) positions.getEndPosition(unit, literal);
      if (cursor <= start || cursor >= end - 1) return null;
      int offset = decodedCursor(source.substring(start, end), expression, cursor - start);
      if (offset < 0) return null;
      reference = beanReference(expression, offset);
      if (reference != null && !annotationBindingConfirmed(trees, getCurrentPath(), expected, errors))
        unresolved = true;
      return null;
    }
  }

  static final Set<String> SPEL_WORD_OPERATORS = Set.of("DIV", "EQ", "GE", "GT", "LE", "LT", "MOD", "NE", "NOT");

  static String beanReference(String expression, int cursor) {
    for (int index = 0; index < expression.length();) {
      char token = expression.charAt(index);
      if (quote(token)) {
        index = quotedEnd(expression, index);
        if (index < 0) return null;
      } else if (token != '@') {
        index++;
      } else {
        int prefix = index++;
        while (index < expression.length() && spelWhitespace(expression.charAt(index))) index++;
        if (index == expression.length()) return null;
        int start = index;
        char first = expression.charAt(index);
        String name;
        if (quote(first)) {
          index = quotedEnd(expression, index);
          if (index < 0) return null;
          name = expression.substring(start + 1, index - 1);
        } else if (identifierStart(first)) {
          index++;
          while (index < expression.length() && identifierPart(expression.charAt(index))) index++;
          name = expression.substring(start, index);
          if (SPEL_WORD_OPERATORS.contains(name.toUpperCase(Locale.ROOT))) continue;
        } else {
          continue;
        }
        if ((cursor == prefix || start <= cursor && cursor < index) && !name.isEmpty()) return name;
      }
    }
    return null;
  }

  static boolean spelWhitespace(char token) {
    return token == ' ' || token == '\t' || token == '\r' || token == '\n';
  }

  static boolean quote(char token) {
    return token == '\'' || token == '"';
  }

  static int quotedEnd(String expression, int start) {
    char quote = expression.charAt(start);
    for (int index = start + 1; index < expression.length(); index++) {
      if (expression.charAt(index) != quote) continue;
      if (index + 1 == expression.length() || expression.charAt(index + 1) != quote) return index + 1;
      index++;
    }
    return -1;
  }

  static boolean identifierStart(char character) {
    return Character.isLetter(character) || character == '_' || character == '$';
  }

  static boolean identifierPart(char character) {
    return identifierStart(character) || (character >= '0' && character <= '9');
  }
`;
