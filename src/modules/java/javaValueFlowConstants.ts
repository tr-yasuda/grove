export const javaValueFlowConstants = String.raw`
class JavaValueFlowConstants {
  static Boolean condition(Trees trees, TreePath path) {
    if (value(trees, path) instanceof Boolean bool) return bool;
    if (!(path.getLeaf() instanceof BinaryTree binary)) return null;
    var left = value(trees, new TreePath(path, binary.getLeftOperand()));
    var right = value(trees, new TreePath(path, binary.getRightOperand()));
    if (left instanceof Boolean a && right instanceof Boolean b) {
      return switch (binary.getKind()) {
        case EQUAL_TO -> a.equals(b);
        case NOT_EQUAL_TO -> !a.equals(b);
        case AND -> a & b;
        case OR -> a | b;
        case XOR -> a ^ b;
        default -> null;
      };
    }
    var a = numeric(left);
    var b = numeric(right);
    if (a == null || b == null) return null;
    if (a instanceof Double || b instanceof Double)
      return compareFloating(binary.getKind(), a.doubleValue(), b.doubleValue());
    if (a instanceof Float || b instanceof Float)
      return compareFloating(binary.getKind(), a.floatValue(), b.floatValue());
    return compareIntegral(binary.getKind(), Long.compare(a.longValue(), b.longValue()));
  }

  private static Object value(Trees trees, TreePath path) {
    var tree = path.getLeaf();
    if (tree instanceof ParenthesizedTree wrapped)
      return value(trees, new TreePath(path, wrapped.getExpression()));
    if (tree instanceof LiteralTree literal) return literal.getValue();
    if (tree instanceof IdentifierTree || tree instanceof MemberSelectTree) return constant(trees, path);
    return null;
  }

  private static Object constant(Trees trees, TreePath path) {
    return trees.getElement(path) instanceof VariableElement variable ? variable.getConstantValue() : null;
  }

  private static Number numeric(Object value) {
    if (value instanceof Character letter) return (int) letter.charValue();
    return value instanceof Number number ? number : null;
  }

  private static Boolean compareIntegral(Tree.Kind operator, int order) {
    return switch (operator) {
      case LESS_THAN -> order < 0;
      case LESS_THAN_EQUAL -> order <= 0;
      case GREATER_THAN -> order > 0;
      case GREATER_THAN_EQUAL -> order >= 0;
      case EQUAL_TO -> order == 0;
      case NOT_EQUAL_TO -> order != 0;
      default -> null;
    };
  }

  private static Boolean compareFloating(Tree.Kind operator, double left, double right) {
    return switch (operator) {
      case LESS_THAN -> left < right;
      case LESS_THAN_EQUAL -> left <= right;
      case GREATER_THAN -> left > right;
      case GREATER_THAN_EQUAL -> left >= right;
      case EQUAL_TO -> left == right;
      case NOT_EQUAL_TO -> left != right;
      default -> null;
    };
  }
}
`;
