import { z } from "zod";
import { jakartaRestPath } from "./jakartaRestPath.ts";
import { MAX_JAVA_HTTP_ENDPOINTS, javaHttpMethod } from "./javaHttpSyntax.ts";

// A class path can be repeated on up to 256 rows of the JVM response.
const MAX_PATH_LITERAL_CODE_UNITS = 2048;
const literal = z
  .base64()
  .transform((text) => Buffer.from(text, "base64").toString("utf8"));

const mediaAnnotation = z
  .enum(["true", "false"])
  .transform((value) => value === "true");

const endpointRow = z.tuple([
  z.coerce.number().int().positive(),
  javaHttpMethod,
  literal,
  literal,
  z.string().min(3),
  mediaAnnotation,
  mediaAnnotation,
]);

type JakartaRestEndpoint = {
  line: number;
  method: z.infer<typeof javaHttpMethod>;
  path: string;
  declaration: string;
  produces: boolean;
  consumes: boolean;
  sharedRoute: boolean;
};

export type JakartaRestResult =
  | { kind: "endpoints"; endpoints: JakartaRestEndpoint[] }
  | { kind: "syntax" | "tooLarge" | "tooMany" };

export function readJakartaRestResult(output: string): JakartaRestResult {
  const [status, ...rows] = output.replace(/\r?\n$/, "").split(/\r?\n/);
  if (status === "syntax" || status === "tooMany") return { kind: status };
  if (status !== "endpoints" || rows.length > MAX_JAVA_HTTP_ENDPOINTS)
    throw Error("Jakarta REST の解析結果を読み取れませんでした。");
  const routeCounts = new Map<string, number>();
  const candidates = rows.flatMap((row) => {
    const [line, method, base, suffix, declaration, produces, consumes] =
      endpointRow.parse(row.split("\t"));
    const path = jakartaRestPath(base, suffix);
    if (path === undefined) return [];
    // Jakarta REST matches the path shape independently of variable names and
    // the final slash in a declared template.
    const route = `${method} ${path.replace(/\{[^}]+\}/g, "{}").replace(/\/$/, "")}`;
    routeCounts.set(route, (routeCounts.get(route) ?? 0) + 1);
    return [{ route, line, method, path, declaration, produces, consumes }];
  });
  return {
    kind: "endpoints",
    endpoints: candidates.map(({ route, ...candidate }) => ({
      ...candidate,
      sharedRoute: (routeCounts.get(route) ?? 0) > 1,
    })),
  };
}

export const jakartaRestParser = String.raw`
class JakartaRestParser {
  private static final String REST = "jakarta.ws.rs.";
  private static final String PRODUCES = REST + "Produces";
  private static final String CONSUMES = REST + "Consumes";
  private static final Set<String> NON_DESIGNATORS = Set.of(
      REST + "Path", PRODUCES, CONSUMES, REST + "Encoded",
      "java.lang.Deprecated", "java.lang.Override", "java.lang.SuppressWarnings", "java.lang.SafeVarargs",
      "jakarta.annotation.security.RolesAllowed", "jakarta.annotation.security.PermitAll",
      "jakarta.annotation.security.DenyAll", "jakarta.transaction.Transactional");

  private final CompilationUnitTree unit;
  private final SourcePositions positions;
  private final JavaHttpSyntax syntax;
  private final Set<String> sourceNameBindings;

  JakartaRestParser(CompilationUnitTree unit, SourcePositions positions) {
    this.unit = unit;
    this.positions = positions;
    this.syntax = new JavaHttpSyntax(unit);
    this.sourceNameBindings = readNameBindings();
  }

  void printEndpoints() {
    var rows = new ArrayList<String>();
    for (var declaration : unit.getTypeDecls()) {
      // A superclass or interface can shadow an imported annotation with a member type.
      if (!(declaration instanceof ClassTree resource) || resource.getKind() != Tree.Kind.CLASS ||
          resource.getExtendsClause() != null || !resource.getImplementsClause().isEmpty() ||
          resource.getModifiers().getFlags().contains(javax.lang.model.element.Modifier.ABSTRACT))
        continue;
      var base = declaredPath(resource.getModifiers(), null, syntax);
      if (base == null) continue;
      var bodySyntax = syntax.inClassBody(resource);
      var classProduces = hasAnnotation(resource.getModifiers(), PRODUCES, syntax);
      var classConsumes = hasAnnotation(resource.getModifiers(), CONSUMES, syntax);

      for (var member : resource.getMembers()) {
        if (!(member instanceof MethodTree method) ||
            method.getReturnType() == null || method.getBody() == null ||
            !method.getModifiers().getFlags().contains(javax.lang.model.element.Modifier.PUBLIC))
          continue;
        var modifiers = method.getModifiers();
        var verb = requestMethod(modifiers, bodySyntax);
        if (verb == null) continue;
        var suffix = declaredPath(modifiers, "", bodySyntax);
        if (suffix == null) continue;
        var offset = positions.getStartPosition(unit, method.getReturnType());
        if (offset < 0) continue;
        var name = resource.getSimpleName() + "." + method.getName();
        var produces = classProduces || hasAnnotation(modifiers, PRODUCES, bodySyntax);
        var consumes = classConsumes || hasAnnotation(modifiers, CONSUMES, bodySyntax);
        rows.add(unit.getLineMap().getLineNumber(offset) + "\t" + verb + "\t" +
            base + "\t" + suffix + "\t" + name + "\t" + produces + "\t" + consumes);
        if (rows.size() > ${MAX_JAVA_HTTP_ENDPOINTS}) {
          System.out.println("tooMany");
          return;
        }
      }
    }
    System.out.println("endpoints");
    rows.forEach(System.out::println);
  }

  private static String declaredPath(ModifiersTree modifiers, String fallback, JavaHttpSyntax syntax) {
    String path = null;
    for (var annotation : modifiers.getAnnotations()) {
      if (!syntax.typeName(annotation.getAnnotationType().toString()).equals(REST + "Path"))
        continue;
      if (path != null || annotation.getArguments().size() != 1) return null;
      var value = annotation.getArguments().get(0);
      if (value instanceof AssignmentTree assignment) {
        if (!assignment.getVariable().toString().equals("value")) return null;
        value = assignment.getExpression();
      }
      if (!(value instanceof LiteralTree literal) || !(literal.getValue() instanceof String text) ||
          text.length() > ${MAX_PATH_LITERAL_CODE_UNITS} ||
          text.codePoints().anyMatch(cp -> Character.getType(cp) == Character.SURROGATE))
        return null;
      path = Base64.getEncoder().encodeToString(text.getBytes(StandardCharsets.UTF_8));
    }
    return path == null ? fallback : path;
  }

  private static boolean hasAnnotation(ModifiersTree modifiers, String name, JavaHttpSyntax syntax) {
    return modifiers.getAnnotations().stream()
        .anyMatch(annotation -> syntax.typeName(annotation.getAnnotationType().toString()).equals(name));
  }

  private Set<String> readNameBindings() {
    var seenNames = new HashSet<String>();
    var bindings = new HashSet<String>();
    for (var declaration : unit.getTypeDecls()) {
      if (!(declaration instanceof ClassTree type)) continue;
      var name = type.getSimpleName().toString();
      if (!seenNames.add(name)) {
        bindings.remove(name);
        continue;
      }
      var modifiers = type.getModifiers();
      if (type.getKind() == Tree.Kind.ANNOTATION_TYPE &&
          hasAnnotation(modifiers, REST + "NameBinding", syntax) &&
          modifiers.getAnnotations().stream().noneMatch(annotation -> {
            var written = annotation.getAnnotationType().toString();
            return written.equals("HttpMethod") || written.equals(REST + "HttpMethod");
          }))
        bindings.add(name);
    }
    return bindings;
  }

  private String requestMethod(ModifiersTree modifiers, JavaHttpSyntax syntax) {
    String verb = null;
    for (var annotation : modifiers.getAnnotations()) {
      var written = annotation.getAnnotationType().toString();
      var type = syntax.annotationName(written);
      if (NON_DESIGNATORS.contains(type) ||
          (sourceNameBindings.contains(written) && !syntax.shadowsTopLevelType(written)))
        continue;
      // A custom annotation can itself designate an HTTP method.
      if (!type.startsWith(REST) || verb != null || !annotation.getArguments().isEmpty())
        return null;
      var name = type.substring(REST.length());
      if (!JavaHttpSyntax.METHODS.contains(name)) return null;
      verb = name;
    }
    return verb;
  }
}
`;
