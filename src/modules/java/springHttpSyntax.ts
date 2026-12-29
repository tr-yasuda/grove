const MAX_MAPPING_PATH_LENGTH = 2048;

export const springHttpSyntax = String.raw`
class SpringHttpSyntax {
  static final String SPRING = "org.springframework.web.bind.annotation.";
  static final Map<String, String> SHORTCUTS = Map.of(
      "GetMapping", "GET", "PostMapping", "POST", "PutMapping", "PUT",
      "DeleteMapping", "DELETE", "PatchMapping", "PATCH");

  static List<? extends ExpressionTree> expressions(ExpressionTree expression) {
    if (expression instanceof NewArrayTree array && array.getType() == null &&
        array.getInitializers() != null) return array.getInitializers();
    return List.of(expression);
  }

  static String literalPath(ExpressionTree expression) {
    if (!(expression instanceof LiteralTree literal) || !(literal.getValue() instanceof String path) ||
        path.length() > ${MAX_MAPPING_PATH_LENGTH})
      return null;
    if (path.isEmpty()) return "";
    var normalized = path.startsWith("/") ? path : "/" + path;
    if (normalized.contains("//")) return null;
    for (var segment : normalized.substring(1).split("/", -1)) {
      if (segment.matches("\\{[A-Za-z_][A-Za-z0-9_]*\\}")) continue;
      if (segment.equals(".") || segment.equals("..") ||
          segment.codePoints().anyMatch(character ->
              Character.isISOControl(character) || Character.isWhitespace(character) ||
              Character.isSpaceChar(character) || character == 0xFEFF ||
              Character.getType(character) == Character.SURROGATE ||
              "{}?*#%\\;<>".indexOf(character) >= 0))
        return null;
    }
    return normalized;
  }
}
`;
