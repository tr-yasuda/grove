import { z } from "zod";
const modulithAnnotation = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("applicationModule"),
    id: z.string().nullable(),
    type: z.enum(["OPEN", "CLOSED"]),
    allowedDependencies: z.array(z.string()).nullable(),
  }),
  z.strictObject({
    kind: z.literal("namedInterface"),
    names: z.array(z.string()),
  }),
]);

export type ModulithAnnotation = z.infer<typeof modulithAnnotation>;

const position = z.string().regex(/^\d+$/).transform(Number);
const encoded = z
  .string()
  .regex(/^:(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/);
const decode = (field: string) =>
  Buffer.from(encoded.parse(field).slice(1), "base64").toString("utf8");

export function readSpringModulithUnit(output: string, sourceLength: number) {
  const [status, ...rows] = output.trimEnd().split(/\r?\n/);
  if ((status === "syntax" || status === "unresolved") && rows.length === 0)
    return { kind: status } as const;
  if (status !== "declarations")
    throw Error("Spring Modulith の解析結果を読み込めません。");
  const declarations = rows.map((row) => {
    const [startField, endField, packageField, kind, ...values] =
      row.split("\t");
    const start = position.parse(startField);
    const end = position.parse(endField);
    if (
      end <= start ||
      end > sourceLength ||
      !packageField ||
      values.length === 0
    )
      throw Error("Spring Modulith の宣言位置を照合できません。");
    const [encoding, type, ...dependencies] = values;
    const annotation = modulithAnnotation.parse(
      kind === "applicationModule"
        ? {
            kind,
            id: decode(encoding) || null,
            type,
            allowedDependencies:
              dependencies.length === 1 && dependencies[0] === "-"
                ? null
                : dependencies.map(decode),
          }
        : {
            kind,
            names: values.map(decode),
          },
    );
    return { annotation, packageName: decode(packageField), start, end };
  });
  return { kind: "declarations" as const, declarations };
}

export const springModulithParser = String.raw`
class SpringModulithParser {
  private static final String MODULE = "org.springframework.modulith.ApplicationModule";
  private static final String NAMED_INTERFACE = "org.springframework.modulith.NamedInterface";
  private static final String TYPE = MODULE + ".Type";
  private static final String OPEN_TOKEN = "\u00af\\_(\u30c4)_/\u00af";

  private record Imports(Map<String, Set<String>> names, Map<String, Set<String>> statics) {
    static Imports of(CompilationUnitTree unit) {
      var imports = new Imports(new HashMap<>(), new HashMap<>());
      for (var imported : unit.getImports()) {
        String name = imported.getQualifiedIdentifier().toString();
        var lookup = imported.isStatic() ? imports.statics() : imports.names();
        lookup.computeIfAbsent(localName(name), key -> new HashSet<>()).add(name);
      }
      return imports;
    }

    boolean resolves(String spelling, String qualifiedName) {
      if (spelling.equals(qualifiedName)) return true;
      int dot = spelling.indexOf('.');
      String first = dot < 0 ? spelling : spelling.substring(0, dot);
      String suffix = dot < 0 ? "" : spelling.substring(dot);
      var candidates = new HashSet<>(names.getOrDefault(first, Set.of()));
      candidates.addAll(statics.getOrDefault(first, Set.of()));
      return candidates.size() == 1 && (candidates.iterator().next() + suffix).equals(qualifiedName);
    }

    boolean ambiguousAnnotation(String spelling, String qualifiedName) {
      return spelling.equals(localName(qualifiedName)) &&
          (!names.containsKey(spelling) || names.get(spelling).size() != 1 ||
           statics.containsKey(spelling));
    }
  }

  static void print(CompilationUnitTree unit, SourcePositions positions) {
    var imports = Imports.of(unit);
    String packageName = unit.getPackageName() == null ? "" : unit.getPackageName().toString();
    var declarations = new HashMap<String, String>();
    for (var annotation : unit.getPackageAnnotations()) {
      String spelling = annotation.getAnnotationType().toString();
      String kind;
      List<String> fields;
      if (imports.resolves(spelling, MODULE)) {
        kind = "applicationModule";
        fields = moduleFields(annotation, imports);
      } else if (imports.resolves(spelling, NAMED_INTERFACE)) {
        kind = "namedInterface";
        fields = interfaceFields(annotation, packageName);
      } else {
        if (imports.ambiguousAnnotation(spelling, MODULE) || imports.ambiguousAnnotation(spelling, NAMED_INTERFACE)) {
          System.out.println("unresolved");
          return;
        }
        continue;
      }
      long start = positions.getStartPosition(unit, annotation);
      long end = positions.getEndPosition(unit, annotation);
      if (fields == null || packageName.isEmpty() || start < 0 || end <= start ||
          declarations.putIfAbsent(kind, start + "\t" + end + "\t" + encode(packageName)
              + "\t" + kind + "\t" + String.join("\t", fields)) != null) {
        System.out.println("unresolved");
        return;
      }
    }
    System.out.println("declarations");
    declarations.values().forEach(System.out::println);
  }

  private static List<String> moduleFields(AnnotationTree annotation, Imports imports) {
    var values = arguments(annotation, Set.of("id", "type", "allowedDependencies", "displayName"));
    if (values == null) return null;
    String id = values.containsKey("id") ? stringValue(values.get("id")) : "";
    String type = values.containsKey("type") ? moduleType(values.get("type"), imports) : "CLOSED";
    var dependencies = values.containsKey("allowedDependencies")
        ? stringArray(values.get("allowedDependencies")) : null;
    if (id == null || id.contains("::") || type == null ||
        (values.containsKey("allowedDependencies") && dependencies == null)) return null;

    var fields = new ArrayList<>(List.of(encode(id.isBlank() ? "" : id), type));
    // Spring Modulith treats only the singleton default marker as unrestricted.
    if (dependencies == null || dependencies.equals(List.of(OPEN_TOKEN))) fields.add("-");
    else fields.addAll(encodedSet(dependencies));
    return fields;
  }

  private static String moduleType(ExpressionTree expression, Imports imports) {
    String spelling = expression.toString();
    String value = localName(spelling);
    if (!value.equals("OPEN") && !value.equals("CLOSED")) return null;
    if (spelling.equals(value)) {
      return imports.statics().getOrDefault(value, Set.of()).equals(Set.of(TYPE + "." + value)) ? value : null;
    }
    String qualifier = spelling.substring(0, spelling.lastIndexOf('.'));
    return imports.resolves(qualifier, TYPE) ? value : null;
  }

  private static List<String> interfaceFields(AnnotationTree annotation, String packageName) {
    var values = arguments(annotation, Set.of("name", "value", "propagate"));
    if (values == null) return null;
    var names = values.containsKey("name") ? stringArray(values.get("name")) : List.<String>of();
    var aliases = values.containsKey("value") ? stringArray(values.get("value")) : List.<String>of();
    if (names == null || aliases == null ||
        (!names.isEmpty() && !aliases.isEmpty() && !names.equals(aliases))) return null;
    if (names.isEmpty()) names = aliases;
    if (names.isEmpty()) names = List.of(localName(packageName));
    return encodedSet(names);
  }

  private static Map<String, ExpressionTree> arguments(AnnotationTree annotation, Set<String> supported) {
    var values = new HashMap<String, ExpressionTree>();
    for (var argument : annotation.getArguments()) {
      String name = "value";
      ExpressionTree value = argument;
      if (argument instanceof AssignmentTree assignment) {
        name = assignment.getVariable().toString();
        value = assignment.getExpression();
      }
      if (!supported.contains(name) || values.putIfAbsent(name, value) != null) return null;
    }
    return values;
  }

  private static String stringValue(ExpressionTree expression) {
    return expression instanceof LiteralTree literal && literal.getValue() instanceof String value &&
        StandardCharsets.UTF_8.newEncoder().canEncode(value) ? value : null;
  }

  private static List<String> stringArray(ExpressionTree expression) {
    if (!(expression instanceof NewArrayTree array)) {
      String value = stringValue(expression);
      return value == null ? null : List.of(value);
    }
    if (array.getType() != null || array.getInitializers() == null) return null;
    var result = new ArrayList<String>();
    for (var element : array.getInitializers()) {
      String value = stringValue(element);
      if (value == null) return null;
      result.add(value);
    }
    return List.copyOf(result);
  }

  private static List<String> encodedSet(List<String> values) {
    return values.stream().distinct().sorted().map(SpringModulithParser::encode).toList();
  }

  private static String localName(String name) {
    return name.substring(name.lastIndexOf('.') + 1);
  }

  private static String encode(String value) {
    // A field always contains at least one character, including an empty literal.
    return ":" + Base64.getEncoder().encodeToString(value.getBytes(StandardCharsets.UTF_8));
  }
}
`;
