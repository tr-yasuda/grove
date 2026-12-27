import { z } from "zod";

export const MAX_SPRING_MVC_SOURCE_BYTES = 512 * 1024;
const MAX_SPRING_MVC_ENDPOINTS = 256;
const MAX_MAPPING_PATH_LENGTH = 2048;

const endpointMethod = z.enum([
  "GET",
  "POST",
  "PUT",
  "DELETE",
  "PATCH",
  "HEAD",
  "OPTIONS",
]);
export type SpringMvcEndpoint = {
  method: z.infer<typeof endpointMethod>;
  path: string;
  line: number;
};

export type SpringMvcResult =
  | { kind: "endpoints"; endpoints: SpringMvcEndpoint[] }
  | { kind: "syntax" | "tooLarge" | "tooMany" };

export function readSpringMvcResult(output: string): SpringMvcResult {
  const [status, ...rows] = output.replace(/\r?\n$/, "").split(/\r?\n/);
  if (status === "syntax" || status === "tooMany") return { kind: status };
  if (status !== "endpoints" || rows.length > MAX_SPRING_MVC_ENDPOINTS)
    throw Error("Spring MVC の解析結果を読み取れませんでした。");
  const endpoints = rows.map((row) => {
    const [sourceLine, verb, path, extra] = row.split("\t");
    const line = Number(sourceLine);
    const method = endpointMethod.safeParse(verb);
    if (
      !Number.isSafeInteger(line) ||
      line < 1 ||
      !method.success ||
      !path?.startsWith("/") ||
      extra !== undefined
    )
      throw Error("Spring MVC の解析結果を読み取れませんでした。");
    return { line, method: method.data, path };
  });
  return { kind: "endpoints", endpoints };
}

export const springMvcParser = String.raw`
class SpringMvcParser {
  private static final String SPRING = "org.springframework.web.bind.annotation.";
  private static final Map<String, String> SHORTCUTS = Map.of(
      "GetMapping", "GET", "PostMapping", "POST", "PutMapping", "PUT",
      "DeleteMapping", "DELETE", "PatchMapping", "PATCH");
  private static final Set<String> METHODS = Set.of(
      "GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS");
  private static final Set<String> NON_MAPPING = Set.of(
      "java.lang.Deprecated", "java.lang.Override", "java.lang.SuppressWarnings",
      SPRING + "ResponseBody", SPRING + "ResponseStatus", SPRING + "CrossOrigin");

  private record Mapping(List<String> paths, Set<String> methods) {}
  private record Endpoint(long line, String method, String path) {}

  private final CompilationUnitTree unit;
  private final SourcePositions positions;
  private final Map<String, String> imports = new HashMap<>();
  private final Set<String> declaredTypes = new HashSet<>();

  SpringMvcParser(CompilationUnitTree unit, SourcePositions positions) {
    this.unit = unit;
    this.positions = positions;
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

  void printEndpoints() {
    var endpoints = new LinkedHashSet<Endpoint>();
    long remainingCandidates = ${MAX_SPRING_MVC_ENDPOINTS};
    for (var declaration : unit.getTypeDecls()) {
      if (!(declaration instanceof ClassTree controller) ||
          controller.getKind() != Tree.Kind.CLASS || controller.getExtendsClause() != null ||
          !controller.getImplementsClause().isEmpty() ||
          controller.getModifiers().getFlags().contains(javax.lang.model.element.Modifier.ABSTRACT))
        continue;
      var base = controllerMapping(controller.getModifiers());
      if (base == null) continue;
      for (var member : controller.getMembers()) {
        if (!(member instanceof MethodTree method) || method.getBody() == null ||
            method.getReturnType() == null)
          continue;
        var mapping = methodMapping(method.getModifiers());
        if (mapping == null) continue;
        var requiredVariables = requiredPathVariables(method);
        if (requiredVariables == null) continue;
        var offset = positions.getStartPosition(unit, method.getReturnType());
        if (offset < 0) continue;
        var line = unit.getLineMap().getLineNumber(offset);
        remainingCandidates -= (long) base.paths().size() * mapping.paths().size() * mapping.methods().size();
        if (remainingCandidates < 0) {
          System.out.println("tooMany");
          return;
        }
        for (var prefix : base.paths()) {
          for (var suffix : mapping.paths()) {
            // Spring versions differ on matching a type prefix against the method path
            // before concatenation when only the trailing separator differs.
            if (!prefix.isEmpty() && !suffix.isEmpty() && !prefix.contains("{") &&
                (suffix.equals(prefix + "/") || prefix.equals(suffix + "/")))
              continue;
            var path = combine(prefix, suffix);
            if (!supportsBindings(path, requiredVariables)) continue;
            for (var verb : mapping.methods()) endpoints.add(new Endpoint(line, verb, path));
          }
        }
      }
    }
    System.out.println("endpoints");
    for (var endpoint : endpoints)
      System.out.println(endpoint.line() + "\t" + endpoint.method() + "\t" + endpoint.path());
  }

  private String typeName(String written) {
    var dot = written.indexOf('.');
    if (dot >= 0) {
      var qualifier = written.substring(0, dot);
      return declaredTypes.contains(qualifier) || imports.containsKey(qualifier) ? "" : written;
    }
    if (declaredTypes.contains(written)) return "";
    return imports.getOrDefault(written, "");
  }

  private Mapping controllerMapping(ModifiersTree modifiers) {
    boolean restController = false;
    Mapping mapping = null;
    for (var annotation : modifiers.getAnnotations()) {
      var type = typeName(annotation.getAnnotationType().toString());
      if (type.equals(SPRING + "RestController") && !restController) {
        restController = true;
      } else if (type.equals(SPRING + "RequestMapping") && mapping == null) {
        mapping = mappingArguments(annotation, "", true);
        if (mapping == null) return null;
      } else if (!NON_MAPPING.contains(type)) {
        return null;
      }
    }
    if (!restController) return null;
    return mapping == null ? new Mapping(List.of(""), Set.of()) : mapping;
  }

  private Mapping methodMapping(ModifiersTree modifiers) {
    Mapping mapping = null;
    for (var annotation : modifiers.getAnnotations()) {
      var type = typeName(annotation.getAnnotationType().toString());
      if (NON_MAPPING.contains(type)) continue;
      if (mapping != null || !type.startsWith(SPRING)) return null;
      var simpleName = type.substring(SPRING.length());
      if (simpleName.equals("RequestMapping"))
        mapping = mappingArguments(annotation, "", false);
      else if (SHORTCUTS.containsKey(simpleName))
        mapping = mappingArguments(annotation, SHORTCUTS.get(simpleName), false);
      if (mapping == null) return null;
    }
    return mapping;
  }

  private Set<String> requiredPathVariables(MethodTree method) {
    var requiredNames = new HashSet<String>();
    for (var parameter : method.getParameters()) {
      var type = parameter.getType();
      boolean requiresPrimitiveValue = type instanceof PrimitiveTypeTree primitive &&
          primitive.getPrimitiveTypeKind() != javax.lang.model.type.TypeKind.BOOLEAN;
      var annotations = parameter.getModifiers().getAnnotations();
      if (annotations.isEmpty()) {
        if (requiresPrimitiveValue) return null;
        continue;
      }
      if (annotations.size() != 1) return null;
      var annotation = annotations.get(0);
      if (!typeName(annotation.getAnnotationType().toString()).equals(SPRING + "PathVariable"))
        return null;

      String name = null;
      Boolean required = null;
      for (var argument : annotation.getArguments()) {
        String attributeName = "value";
        ExpressionTree value = argument;
        if (argument instanceof AssignmentTree attribute) {
          attributeName = attribute.getVariable().toString();
          value = attribute.getExpression();
        }
        if (!(value instanceof LiteralTree literal)) return null;
        if ((attributeName.equals("value") || attributeName.equals("name")) &&
            name == null && literal.getValue() instanceof String text) {
          name = text;
        } else if (attributeName.equals("required") && required == null &&
                   literal.getValue() instanceof Boolean flag) {
          required = flag;
        } else {
          return null;
        }
      }
      var rawType = type instanceof ParameterizedTypeTree generic ? generic.getType() : type;
      var qualifiedType = typeName(rawType.toString());
      if (qualifiedType.equals("java.util.Map")) {
        if (name != null && !name.isEmpty()) return null;
        continue;
      }
      if (name == null || name.isEmpty()) name = parameter.getName().toString();
      if (!name.matches("[A-Za-z_][A-Za-z0-9_]*")) return null;
      if (requiresPrimitiveValue ||
          (!qualifiedType.equals("java.util.Optional") && !Boolean.FALSE.equals(required)))
        requiredNames.add(name);
    }
    return requiredNames;
  }

  private Mapping mappingArguments(AnnotationTree annotation, String verb, boolean controller) {
    Set<String> paths = null;
    Set<String> methods = new LinkedHashSet<>();
    if (!verb.isEmpty()) methods.add(verb);
    for (var argument : annotation.getArguments()) {
      String name = "value";
      ExpressionTree value = argument;
      if (argument instanceof AssignmentTree attribute) {
        name = attribute.getVariable().toString();
        value = attribute.getExpression();
      }
      if ((name.equals("value") || name.equals("path")) && paths == null) {
        paths = new LinkedHashSet<>();
        for (var expression : expressions(value)) {
          var path = literalPath(expression);
          if (path == null) return null;
          paths.add(path);
        }
      } else if (name.equals("method") && !controller && verb.isEmpty() && methods.isEmpty()) {
        for (var expression : expressions(value)) {
          if (!(expression instanceof MemberSelectTree method) ||
              !typeName(method.getExpression().toString()).equals(SPRING + "RequestMethod") ||
              !METHODS.contains(method.getIdentifier().toString()))
            return null;
          methods.add(method.getIdentifier().toString());
        }
        if (methods.isEmpty()) return null;
      } else {
        return null;
      }
    }
    if (!controller && methods.isEmpty()) return null;
    return new Mapping(paths == null || paths.isEmpty() ? List.of("") : List.copyOf(paths), methods);
  }

  private static List<? extends ExpressionTree> expressions(ExpressionTree expression) {
    if (expression instanceof NewArrayTree array && array.getType() == null &&
        array.getInitializers() != null) return array.getInitializers();
    return List.of(expression);
  }

  private String literalPath(ExpressionTree expression) {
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

  private static String combine(String prefix, String suffix) {
    if (prefix.isEmpty()) return suffix.isEmpty() ? "/" : suffix;
    if (suffix.isEmpty()) return prefix;
    return (prefix.endsWith("/") ? prefix.substring(0, prefix.length() - 1) : prefix) + suffix;
  }

  private static boolean supportsBindings(String path, Set<String> requiredVariables) {
    var variables = new HashSet<String>();
    for (var segment : path.split("/"))
      if (segment.startsWith("{") && !variables.add(segment.substring(1, segment.length() - 1)))
        return false;
    return variables.containsAll(requiredVariables);
  }
}
`;
