import { z } from "zod";
import { javaHttpMethod, MAX_JAVA_HTTP_ENDPOINTS } from "./javaHttpSyntax.ts";

// The JVM response repeats the controller's prefix for each matching method.
const MAX_PATH_LITERAL_CODE_UNITS = 2048;
const pathLiteral = z
  .base64()
  .transform((text) => Buffer.from(text, "base64").toString("utf8"))
  .pipe(z.string().max(MAX_PATH_LITERAL_CODE_UNITS));
const routeFlag = z
  .enum(["true", "false"])
  .transform((value) => value === "true");
const endpointRow = z.tuple([
  z.coerce.number().int().positive(),
  javaHttpMethod,
  pathLiteral,
  z
    .string()
    .transform((text) => text.split(","))
    .pipe(z.array(pathLiteral).min(1).max(MAX_JAVA_HTTP_ENDPOINTS)),
  routeFlag,
  routeFlag,
]);

type MicronautHttpEndpoint = {
  line: number;
  method: z.infer<typeof javaHttpMethod>;
  path: string;
  overlappingPathIndexes?: number[];
};

type ParsedRoute = Omit<MicronautHttpEndpoint, "overlappingPathIndexes"> & {
  shape: string;
  pathIndex: number;
  segments: string[];
  dynamic: boolean;
  draftable: boolean;
};

export type MicronautHttpResult =
  | {
      kind: "endpoints";
      endpoints: MicronautHttpEndpoint[];
      overlapPathTable?: string[];
    }
  | { kind: "syntax" | "tooLarge" | "tooMany" };

const SIMPLE_PATH_VARIABLE = /^\{[A-Za-z_][A-Za-z0-9_]*\}$/;
// Micronaut matches fixed segments against the raw request path.
const URI_PATH_SEGMENT = /^(?:[A-Za-z0-9._~!$&'()*+,;=:@-]|%[\da-fA-F]{2})+$/;
const DOT_SEGMENT = /^(?:\.|%2e){1,2}$/i;

function combinePaths(base: string, suffix: string) {
  if (base.includes("//") || suffix.includes("//")) return undefined;
  const segments = [base, suffix].flatMap((part) =>
    part.split("/").filter(Boolean),
  );
  const variables = new Set<string>();
  for (const segment of segments) {
    if (SIMPLE_PATH_VARIABLE.test(segment)) {
      if (variables.has(segment)) return undefined;
      variables.add(segment);
    } else if (!URI_PATH_SEGMENT.test(segment) || DOT_SEGMENT.test(segment)) {
      return undefined;
    }
  }
  return {
    segments,
    path: "/" + segments.join("/"),
    shape: segments
      .map((segment) => (segment.startsWith("{") ? "{}" : segment))
      .join("/"),
    dynamic: variables.size > 0,
  };
}

function pathsOverlap(first: string[], second: string[]) {
  return (
    first.length === second.length &&
    first.every(
      (segment, index) =>
        segment === second[index] ||
        segment.startsWith("{") ||
        second[index].startsWith("{"),
    )
  );
}

export function readMicronautHttpResult(output: string): MicronautHttpResult {
  const [status, ...rows] = output.replace(/\r?\n$/, "").split(/\r?\n/);
  if (status === "syntax" || status === "tooMany") return { kind: status };
  if (status !== "endpoints" || rows.length > MAX_JAVA_HTTP_ENDPOINTS)
    throw Error("Micronaut の解析結果を読み取れませんでした。");
  const routes: ParsedRoute[] = [];
  // Each route can overlap all other routes. Share URI strings across candidates in the IPC reply.
  const overlapPathTable: string[] = [];
  const pathIndexes = new Map<string, number>();
  let declaredUriCount = 0;
  for (const row of rows) {
    const [line, method, base, suffixes, draftable, alsoRegistersHead] =
      endpointRow.parse(row.split("\t"));
    declaredUriCount += suffixes.length;
    if (declaredUriCount > MAX_JAVA_HTTP_ENDPOINTS)
      throw Error("Micronaut の解析結果を読み取れませんでした。");
    for (const suffix of suffixes) {
      const route = combinePaths(base, suffix);
      if (route === undefined) continue;
      let pathIndex = pathIndexes.get(route.path);
      if (pathIndex === undefined) {
        pathIndex = overlapPathTable.length;
        overlapPathTable.push(route.path);
        pathIndexes.set(route.path, pathIndex);
      }
      routes.push({ ...route, pathIndex, line, method, draftable });
      if (alsoRegistersHead)
        routes.push({
          ...route,
          pathIndex,
          line,
          method: "HEAD",
          draftable: false,
        });
    }
  }
  const endpoints: MicronautHttpEndpoint[] = [];
  for (const route of routes) {
    if (!route.draftable) continue;
    const sameMethod = routes.filter(
      (other) => other !== route && other.method === route.method,
    );
    if (sameMethod.some((other) => other.shape === route.shape)) continue;
    const { line, method, path } = route;
    const endpoint: MicronautHttpEndpoint = { line, method, path };
    if (route.dynamic) {
      const overlappingPathIndexes = new Set(
        sameMethod
          .filter((other) => pathsOverlap(route.segments, other.segments))
          .map((other) => other.pathIndex),
      );
      if (overlappingPathIndexes.size > 0)
        endpoint.overlappingPathIndexes = [...overlappingPathIndexes];
    }
    endpoints.push(endpoint);
  }
  return endpoints.some(
    (endpoint) => endpoint.overlappingPathIndexes !== undefined,
  )
    ? { kind: "endpoints", endpoints, overlapPathTable }
    : { kind: "endpoints", endpoints };
}

export const micronautHttpParser = String.raw`
class MicronautHttpParser {
  private static final String ANNOTATIONS = "io.micronaut.http.annotation.";
  private static final Map<String, String> CONTROLLER = Map.of(ANNOTATIONS + "Controller", "Controller");
  private static final Map<String, String> VERBS = Map.of(
      ANNOTATIONS + "Get", "GET", ANNOTATIONS + "Post", "POST", ANNOTATIONS + "Put", "PUT",
      ANNOTATIONS + "Patch", "PATCH", ANNOTATIONS + "Delete", "DELETE",
      ANNOTATIONS + "Head", "HEAD", ANNOTATIONS + "Options", "OPTIONS");
  private static final Set<String> NON_ROUTING_ANNOTATIONS = Set.of(
      ANNOTATIONS + "Produces", ANNOTATIONS + "Consumes",
      "java.lang.Deprecated", "java.lang.Override", "java.lang.SuppressWarnings", "java.lang.SafeVarargs");
  private static final Set<String> METHOD_PATH_MEMBERS = Set.of("value", "uri", "uris");
  private static final Set<String> BODY_MAPPING_OPTIONS = Set.of("produces", "consumes", "processes", "single");
  private static final Map<String, Set<String>> MAPPING_OPTIONS = Map.of(
      "Controller", Set.of("produces", "consumes"),
      "GET", Set.of("produces", "consumes", "processes", "single", "headRoute"),
      "HEAD", Set.of(),
      "OPTIONS", Set.of("consumes"));
  private final CompilationUnitTree unit;
  private final SourcePositions positions;
  private final JavaHttpSyntax syntax;

  MicronautHttpParser(CompilationUnitTree unit, SourcePositions positions) {
    this.unit = unit;
    this.positions = positions;
    this.syntax = new JavaHttpSyntax(unit);
  }

  void printEndpoints() {
    var rows = new ArrayList<String>();
    int routeCount = 0;
    for (var declaration : unit.getTypeDecls()) {
      // Inherited member types can shadow the imports used by method annotations.
      if (!(declaration instanceof ClassTree controller) || controller.getKind() != Tree.Kind.CLASS ||
          controller.getExtendsClause() != null || !controller.getImplementsClause().isEmpty() ||
          controller.getModifiers().getFlags().contains(javax.lang.model.element.Modifier.ABSTRACT))
        continue;
      var controllerMapping = findMapping(controller.getModifiers(), syntax, CONTROLLER);
      if (controllerMapping == null) continue;
      var basePaths = literalPaths(controllerMapping, Set.of("value"));
      if (basePaths == null || !basePaths.draftable()) continue;
      var base = basePaths.encoded().get(0);
      var bodySyntax = syntax.inClassBody(controller);
      for (var member : controller.getMembers()) {
        if (!(member instanceof MethodTree method) || method.getReturnType() == null || method.getBody() == null)
          continue;
        var modifiers = method.getModifiers();
        if (modifiers.getFlags().contains(javax.lang.model.element.Modifier.PRIVATE) ||
            modifiers.getFlags().contains(javax.lang.model.element.Modifier.STATIC))
          continue;
        var mapping = findMapping(modifiers, bodySyntax, VERBS);
        if (mapping == null) continue;
        var suffixes = literalPaths(mapping, METHOD_PATH_MEMBERS);
        if (suffixes == null || suffixes.encoded().isEmpty()) continue;
        var offset = positions.getStartPosition(unit, method.getReturnType());
        if (offset < 0) continue;
        routeCount += suffixes.encoded().size();
        if (routeCount > ${MAX_JAVA_HTTP_ENDPOINTS}) {
          System.out.println("tooMany");
          return;
        }
        rows.add(unit.getLineMap().getLineNumber(offset) + "\t" + mapping.kind() + "\t" + base + "\t" +
            String.join(",", suffixes.encoded()) + "\t" + suffixes.draftable() + "\t" + alsoRegistersHead(mapping));
      }
    }
    System.out.println("endpoints");
    rows.forEach(System.out::println);
  }

  private record Mapping(AnnotationTree annotation, String kind) {}

  private static Mapping findMapping(ModifiersTree modifiers, JavaHttpSyntax scope, Map<String, String> allowed) {
    Mapping mapping = null;
    for (var annotation : modifiers.getAnnotations()) {
      var name = scope.annotationName(annotation.getAnnotationType().toString());
      if (NON_ROUTING_ANNOTATIONS.contains(name)) continue;
      var kind = allowed.get(name);
      if (kind == null || mapping != null) return null;
      mapping = new Mapping(annotation, kind);
    }
    return mapping;
  }

  private record LiteralPaths(List<String> encoded, boolean draftable) {}

  private static LiteralPaths literalPaths(Mapping mapping, Set<String> pathMembers) {
    var options = MAPPING_OPTIONS.getOrDefault(mapping.kind(), BODY_MAPPING_OPTIONS);
    var pathExpressions = new ArrayList<ExpressionTree>();
    int pathMembersSeen = 0;
    for (var argument : mapping.annotation().getArguments()) {
      String name = "value";
      if (argument instanceof AssignmentTree assignment) {
        name = assignment.getVariable().toString();
        argument = assignment.getExpression();
      }
      if (options.contains(name)) continue;
      if (!pathMembers.contains(name)) return null;
      pathMembersSeen++;
      if (name.equals("uris") && argument instanceof NewArrayTree array) {
        if (array.getType() != null || array.getInitializers() == null) return null;
        pathExpressions.addAll(array.getInitializers());
      } else {
        pathExpressions.add(argument);
      }
    }
    if (pathExpressions.isEmpty()) {
      var root = Base64.getEncoder().encodeToString("/".getBytes(StandardCharsets.UTF_8));
      return new LiteralPaths(List.of(root), pathMembersSeen == 0);
    }
    var paths = new ArrayList<String>();
    for (var expression : pathExpressions) {
      if (!(expression instanceof LiteralTree literal) ||
          !(literal.getValue() instanceof String text)) continue;
      // An explicit empty member can derive a URI from the method name.
      if (text.isEmpty() || text.length() > ${MAX_PATH_LITERAL_CODE_UNITS}) continue;
      paths.add(Base64.getEncoder().encodeToString(text.getBytes(StandardCharsets.UTF_8)));
    }
    return new LiteralPaths(paths, pathMembersSeen == 1 && pathExpressions.size() == 1 && paths.size() == 1);
  }

  private static boolean alsoRegistersHead(Mapping mapping) {
    if (!mapping.kind().equals("GET")) return false;
    return mapping.annotation().getArguments().stream().noneMatch(argument ->
        argument instanceof AssignmentTree assignment &&
        assignment.getVariable().toString().equals("headRoute") &&
        assignment.getExpression() instanceof LiteralTree literal &&
        Boolean.FALSE.equals(literal.getValue()));
  }
}
`;
