import { z } from "zod";

export const MAX_SPRING_HTTP_SOURCE_BYTES = 512 * 1024;
export const MAX_SPRING_HTTP_ENDPOINTS = 256;
const MAX_MAPPING_PATH_LENGTH = 2048;

export const springHttpMethod = z.enum([
  "GET",
  "POST",
  "PUT",
  "DELETE",
  "PATCH",
  "HEAD",
  "OPTIONS",
]);

export const springHttpSyntax = String.raw`
class SpringHttpSyntax {
  static final String SPRING = "org.springframework.web.bind.annotation.";
  static final Map<String, String> SHORTCUTS = Map.of(
      "GetMapping", "GET", "PostMapping", "POST", "PutMapping", "PUT",
      "DeleteMapping", "DELETE", "PatchMapping", "PATCH");
  static final Set<String> METHODS = Set.of(
      "GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS");

  private final Map<String, String> imports = new HashMap<>();
  private final Set<String> declaredTypes = new HashSet<>();

  SpringHttpSyntax(CompilationUnitTree unit) {
    for (var imported : unit.getImports()) {
      var type = imported.getQualifiedIdentifier().toString();
      var name = type.substring(type.lastIndexOf('.') + 1);
      if (!imported.isStatic() && !name.equals("*"))
        imports.merge(name, type, (first, last) -> first.equals(last) ? first : "");
    }
    new TreeScanner<Void, Void>() {
      @Override public Void visitClass(ClassTree type, Void unused) {
        declaredTypes.add(type.getSimpleName().toString());
        return super.visitClass(type, unused);
      }
      @Override public Void visitTypeParameter(TypeParameterTree type, Void unused) {
        declaredTypes.add(type.getName().toString());
        return super.visitTypeParameter(type, unused);
      }
    }.scan(unit.getTypeDecls(), null);
  }

  String typeName(String written) {
    return typeName(written, null);
  }

  String typeName(String written, String implicitPackage) {
    var dot = written.indexOf('.');
    if (dot >= 0) {
      var qualifier = written.substring(0, dot);
      return declaredTypes.contains(qualifier) || imports.containsKey(qualifier) ? "" : written;
    }
    if (declaredTypes.contains(written)) return "";
    return imports.getOrDefault(written, implicitPackage == null ? "" : implicitPackage + written);
  }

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
