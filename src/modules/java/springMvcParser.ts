import { z } from "zod";

import { MAX_JAVA_HTTP_ENDPOINTS, javaHttpMethod } from "./javaHttpSyntax.ts";

export type SpringMvcEndpoint = {
  method: z.infer<typeof javaHttpMethod>;
  path: string;
  line: number;
};

export type SpringMvcResult =
  | { kind: "endpoints"; endpoints: SpringMvcEndpoint[] }
  | { kind: "syntax" | "tooLarge" | "tooMany" };

export function readSpringMvcResult(output: string): SpringMvcResult {
  const [status, ...rows] = output.replace(/\r?\n$/, "").split(/\r?\n/);
  if (status === "syntax" || status === "tooMany") return { kind: status };
  if (status !== "endpoints" || rows.length > MAX_JAVA_HTTP_ENDPOINTS)
    throw Error("Spring MVC の解析結果を読み取れませんでした。");
  const endpoints = rows.map((row) => {
    const [sourceLine, verb, path, extra] = row.split("\t");
    const line = Number(sourceLine);
    const method = javaHttpMethod.safeParse(verb);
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
  private static final Set<String> NON_MAPPING = Set.of(
      "java.lang.Deprecated", "java.lang.Override", "java.lang.SuppressWarnings",
      SpringHttpSyntax.SPRING + "ResponseBody", SpringHttpSyntax.SPRING + "ResponseStatus", SpringHttpSyntax.SPRING + "CrossOrigin");

  private record Mapping(List<String> paths, Set<String> methods) {}
  private record Endpoint(long line, String method, String path) {}

  private final CompilationUnitTree unit;
  private final SourcePositions positions;
  private final JavaHttpSyntax syntax;

  SpringMvcParser(CompilationUnitTree unit, SourcePositions positions) {
    this.unit = unit;
    this.positions = positions;
    this.syntax = new JavaHttpSyntax(unit);
  }

  void printEndpoints() {
    var endpoints = new LinkedHashSet<Endpoint>();
    long remainingCandidates = ${MAX_JAVA_HTTP_ENDPOINTS};
    for (var declaration : unit.getTypeDecls()) {
      if (!(declaration instanceof ClassTree controller) ||
          controller.getKind() != Tree.Kind.CLASS || controller.getExtendsClause() != null ||
          !controller.getImplementsClause().isEmpty() ||
          controller.getModifiers().getFlags().contains(javax.lang.model.element.Modifier.ABSTRACT))
        continue;
      var base = controllerMapping(controller.getModifiers());
      if (base == null) continue;
      var bodySyntax = syntax.inClassBody(controller);
      for (var member : controller.getMembers()) {
        if (!(member instanceof MethodTree method) || method.getBody() == null ||
            method.getReturnType() == null)
          continue;
        var mapping = methodMapping(method.getModifiers(), bodySyntax);
        if (mapping == null) continue;
        var requiredVariables = requiredPathVariables(method, bodySyntax.inMethodSignature(method));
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

  private Mapping controllerMapping(ModifiersTree modifiers) {
    boolean restController = false;
    Mapping mapping = null;
    for (var annotation : modifiers.getAnnotations()) {
      var type = syntax.typeName(annotation.getAnnotationType().toString());
      if (type.equals(SpringHttpSyntax.SPRING + "RestController") && !restController) {
        restController = true;
      } else if (type.equals(SpringHttpSyntax.SPRING + "RequestMapping") && mapping == null) {
        mapping = mappingArguments(annotation, "", true, syntax);
        if (mapping == null) return null;
      } else if (!NON_MAPPING.contains(type)) {
        return null;
      }
    }
    if (!restController) return null;
    return mapping == null ? new Mapping(List.of(""), Set.of()) : mapping;
  }

  private static Mapping methodMapping(ModifiersTree modifiers, JavaHttpSyntax syntax) {
    Mapping mapping = null;
    for (var annotation : modifiers.getAnnotations()) {
      var type = syntax.typeName(annotation.getAnnotationType().toString());
      if (NON_MAPPING.contains(type)) continue;
      if (mapping != null || !type.startsWith(SpringHttpSyntax.SPRING)) return null;
      var simpleName = type.substring(SpringHttpSyntax.SPRING.length());
      if (simpleName.equals("RequestMapping"))
        mapping = mappingArguments(annotation, "", false, syntax);
      else if (SpringHttpSyntax.SHORTCUTS.containsKey(simpleName))
        mapping = mappingArguments(annotation, SpringHttpSyntax.SHORTCUTS.get(simpleName), false, syntax);
      if (mapping == null) return null;
    }
    return mapping;
  }

  private static Set<String> requiredPathVariables(MethodTree method, JavaHttpSyntax syntax) {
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
      if (!syntax.typeName(annotation.getAnnotationType().toString()).equals(SpringHttpSyntax.SPRING + "PathVariable"))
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
      var qualifiedType = syntax.typeName(rawType.toString());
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

  private static Mapping mappingArguments(AnnotationTree annotation, String verb, boolean controller,
                                          JavaHttpSyntax syntax) {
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
        for (var expression : SpringHttpSyntax.expressions(value)) {
          var path = SpringHttpSyntax.literalPath(expression);
          if (path == null) return null;
          paths.add(path);
        }
      } else if (name.equals("method") && !controller && verb.isEmpty() && methods.isEmpty()) {
        for (var expression : SpringHttpSyntax.expressions(value)) {
          if (!(expression instanceof MemberSelectTree method) ||
              !syntax.typeName(method.getExpression().toString()).equals(SpringHttpSyntax.SPRING + "RequestMethod") ||
              !JavaHttpSyntax.METHODS.contains(method.getIdentifier().toString()))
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
