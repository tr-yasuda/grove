import { z } from "zod";
import { MAX_JAVA_HTTP_ENDPOINTS, javaHttpMethod } from "./javaHttpSyntax.ts";

const parameterName = /^[A-Za-z_][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)*$/;

const parameterField = z
  .string()
  .transform((field) => field.split(":"))
  .pipe(
    z.tuple([
      z.enum(["path", "query"]),
      z.string().regex(parameterName),
      z.enum(["string", "boolean", "integer"]),
    ]),
  )
  .transform(([location, name, type]) => ({ location, name, type }));

const endpointRow = z.tuple(
  [
    z.coerce.number().int().positive(),
    javaHttpMethod,
    z.union([z.literal(""), z.string().startsWith("/")]),
  ],
  parameterField,
);

type OpenFeignEndpoint = {
  line: number;
  method: z.infer<typeof javaHttpMethod>;
  path: string;
  parameters: z.output<typeof parameterField>[];
};

export type OpenFeignResult =
  | { kind: "endpoints"; endpoints: OpenFeignEndpoint[] }
  | { kind: "syntax" | "tooLarge" | "tooMany" };

export function readOpenFeignResult(output: string): OpenFeignResult {
  const [status, ...rows] = output.replace(/\r?\n$/, "").split(/\r?\n/);
  if (status === "syntax" || status === "tooMany") return { kind: status };
  if (status !== "endpoints" || rows.length > MAX_JAVA_HTTP_ENDPOINTS)
    throw Error("OpenFeign の解析結果を読み取れませんでした。");
  return {
    kind: "endpoints",
    endpoints: rows.map((row) => {
      const [line, method, path, ...parameters] = endpointRow.parse(
        row.split("\t"),
      );
      return { line, method, path, parameters };
    }),
  };
}

export const openFeignParser = String.raw`
class OpenFeignParser {
  private static final String FEIGN_CLIENT = "org.springframework.cloud.openfeign.FeignClient";
  private static final java.util.regex.Pattern PATH_CHARACTERS_TO_ENCODE =
      java.util.regex.Pattern.compile("[^A-Za-z0-9._~:/@!$&'()*+,;=\\[\\]{}-]+");
  private static final HexFormat PERCENT_ENCODED_UTF8 = HexFormat.of().withUpperCase().withPrefix("%");

  private record Mapping(String verb, String path) {}
  private record Parameter(String location, String name, String type) {}

  private final CompilationUnitTree unit;
  private final SourcePositions positions;
  private final JavaHttpSyntax syntax;

  OpenFeignParser(CompilationUnitTree unit, SourcePositions positions) {
    this.unit = unit;
    this.positions = positions;
    this.syntax = new JavaHttpSyntax(unit);
  }

  void printEndpoints() {
    var rows = new ArrayList<String>();
    for (var declaration : unit.getTypeDecls()) {
      if (!(declaration instanceof ClassTree client) ||
          client.getKind() != Tree.Kind.INTERFACE || !client.getImplementsClause().isEmpty() ||
          !client.getTypeParameters().isEmpty())
        continue;
      var prefix = clientPrefix(client);
      if (prefix == null) continue;
      var bodySyntax = syntax.inClassBody(client);
      for (var member : client.getMembers()) {
        if (!(member instanceof MethodTree method) || method.getBody() != null ||
            method.getReturnType() == null) continue;
        var flags = method.getModifiers().getFlags();
        if (flags.contains(javax.lang.model.element.Modifier.STATIC) ||
            flags.contains(javax.lang.model.element.Modifier.PRIVATE) ||
            flags.contains(javax.lang.model.element.Modifier.DEFAULT)) continue;
        var mapping = methodMapping(method, bodySyntax);
        if (mapping == null) continue;
        var parameters = parameters(method, mapping.path(), bodySyntax.inMethodSignature(method));
        if (parameters == null) continue;
        var position = positions.getStartPosition(unit, method.getReturnType());
        if (position < 0) continue;
        var line = unit.getLineMap().getLineNumber(position);
        var path = prefix + mapping.path();
        var row = new StringJoiner("\t");
        row.add(Long.toString(line)).add(mapping.verb()).add(path);
        for (var parameter : parameters)
          row.add(parameter.location() + ":" + parameter.name() + ":" + parameter.type());
        rows.add(row.toString());
        if (rows.size() > ${MAX_JAVA_HTTP_ENDPOINTS}) {
          System.out.println("tooMany");
          return;
        }
      }
    }
    System.out.println("endpoints");
    rows.forEach(System.out::println);
  }

  private String clientPrefix(ClassTree client) {
    var annotations = annotationsExceptDeprecated(client.getModifiers(), syntax);
    if (annotations.size() != 1 ||
        !syntax.typeName(annotations.get(0).getAnnotationType().toString()).equals(FEIGN_CLIENT))
      return null;
    var attributes = attributes(annotations.get(0));
    if (attributes == null) return null;
    var expression = attributes.get("path");
    if (expression == null) return "";
    var path = SpringHttpSyntax.literalPath(expression);
    if (path == null || path.contains("{")) return null;
    // Feign parses the client prefix as part of the target URI, before expanding the method template.
    try {
      java.net.URI.create(path);
    } catch (IllegalArgumentException invalidPath) {
      return null;
    }
    // FeignClientsRegistrar removes one trailing slash from the client prefix.
    return path.endsWith("/") ? path.substring(0, path.length() - 1) : path;
  }

  private static Mapping methodMapping(MethodTree method, JavaHttpSyntax syntax) {
    var annotations = annotationsExceptDeprecated(method.getModifiers(), syntax);
    if (annotations.size() != 1) return null;
    var mapping = annotations.get(0);
    var type = syntax.typeName(mapping.getAnnotationType().toString());
    var attributes = attributes(mapping);
    if (attributes == null) return null;

    String verb;
    if (type.equals(SpringHttpSyntax.SPRING + "RequestMapping")) {
      verb = requestMappingVerb(attributes.remove("method"), syntax);
    } else {
      if (!type.startsWith(SpringHttpSyntax.SPRING)) return null;
      verb = SpringHttpSyntax.SHORTCUTS.get(type.substring(SpringHttpSyntax.SPRING.length()));
    }
    if (verb == null) return null;

    if (attributes.isEmpty()) return new Mapping(verb, "");
    if (attributes.size() != 1) return null;
    var expression = attributes.getOrDefault("value", attributes.get("path"));
    if (expression == null) return null;
    var paths = SpringHttpSyntax.expressions(expression);
    if (paths.isEmpty()) return new Mapping(verb, "");
    if (paths.size() != 1) return null;
    var path = SpringHttpSyntax.literalPath(paths.get(0));
    if (path == null) return null;
    var encodedPath = PATH_CHARACTERS_TO_ENCODE.matcher(path).replaceAll(
        match -> PERCENT_ENCODED_UTF8.formatHex(match.group().getBytes(StandardCharsets.UTF_8)));
    return new Mapping(verb, encodedPath);
  }

  private static String requestMappingVerb(ExpressionTree expression, JavaHttpSyntax syntax) {
    if (expression == null) return "GET";
    var methods = SpringHttpSyntax.expressions(expression);
    if (methods.isEmpty()) return "GET";
    if (methods.size() != 1 ||
        !(methods.get(0) instanceof MemberSelectTree method) ||
        !syntax.typeName(method.getExpression().toString())
               .equals(SpringHttpSyntax.SPRING + "RequestMethod"))
      return null;
    var verb = method.getIdentifier().toString();
    return JavaHttpSyntax.METHODS.contains(verb) ? verb : null;
  }

  private static List<Parameter> parameters(MethodTree method, String path, JavaHttpSyntax syntax) {
    var unboundVariables = new HashSet<String>();
    for (var segment : path.split("/"))
      if (segment.startsWith("{")) unboundVariables.add(segment.substring(1, segment.length() - 1));
    var declaredNames = new HashSet<String>();
    var result = new ArrayList<Parameter>();
    for (var declaration : method.getParameters()) {
      var annotations = declaration.getModifiers().getAnnotations();
      if (annotations.size() != 1) return null;
      var annotation = annotations.get(0);
      var annotationType = syntax.typeName(annotation.getAnnotationType().toString());
      var location = switch (annotationType) {
        case SpringHttpSyntax.SPRING + "PathVariable" -> "path";
        case SpringHttpSyntax.SPRING + "RequestParam" -> "query";
        default -> null;
      };
      if (location == null) return null;
      var attributes = attributes(annotation);
      if (attributes == null || attributes.size() != 1) return null;
      var expression = attributes.getOrDefault("value", attributes.get("name"));
      if (!(expression instanceof LiteralTree literal) || !(literal.getValue() instanceof String name) ||
          !name.matches(${JSON.stringify(parameterName.source)}) || !declaredNames.add(name))
        return null;
      var type = scalarType(declaration.getType(), syntax);
      if (type == null || (location.equals("path") && !unboundVariables.remove(name))) return null;
      result.add(new Parameter(location, name, type));
    }
    return unboundVariables.isEmpty() ? result : null;
  }

  private static String scalarType(Tree type, JavaHttpSyntax syntax) {
    if (type instanceof PrimitiveTypeTree primitive) {
      return switch (primitive.getPrimitiveTypeKind()) {
        case BOOLEAN -> "boolean";
        case BYTE, SHORT, INT, LONG -> "integer";
        default -> null;
      };
    }
    return switch (syntax.typeName(type.toString(), "java.lang.")) {
      case "java.lang.String" -> "string";
      case "java.lang.Boolean" -> "boolean";
      case "java.lang.Byte", "java.lang.Short", "java.lang.Integer", "java.lang.Long" -> "integer";
      default -> null;
    };
  }

  private static List<? extends AnnotationTree> annotationsExceptDeprecated(ModifiersTree declaration,
                                                                         JavaHttpSyntax syntax) {
    return declaration.getAnnotations().stream()
        .filter(annotation -> !syntax.typeName(annotation.getAnnotationType().toString(), "java.lang.")
                                     .equals("java.lang.Deprecated"))
        .toList();
  }

  private static Map<String, ExpressionTree> attributes(AnnotationTree annotation) {
    var attributes = new HashMap<String, ExpressionTree>();
    for (var argument : annotation.getArguments()) {
      String name = "value";
      ExpressionTree value = argument;
      if (argument instanceof AssignmentTree assignment) {
        name = assignment.getVariable().toString();
        value = assignment.getExpression();
      }
      if (attributes.putIfAbsent(name, value) != null) return null;
    }
    return attributes;
  }
}
`;
