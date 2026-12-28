import { z } from "zod";

const position = z.int().positive();
const field = z.tuple([z.string(), z.string(), position, z.boolean()]);
const method = z.tuple([z.string(), position]);
const javaType = z.strictObject({
  name: z.string(),
  opaque: z.boolean(),
  fields: z.array(field),
  accessors: z.array(z.string()),
  bases: z.array(z.string()),
  methods: z.array(method),
});
const unit = z.strictObject({
  packageName: z.string(),
  imports: z.array(z.string()),
  types: z.array(javaType),
});

export type SpringRepositoryUnit = z.infer<typeof unit>;
export type SpringRepositoryType = z.infer<typeof javaType>;

export function readSpringRepositoryUnit(output: string) {
  if (output.trim() === "syntax") return undefined;
  return unit.parse(JSON.parse(output));
}

export const springRepositoryParser = String.raw`
class SpringRepositoryParser {
  private final CompilationUnitTree unit;
  private final SourcePositions positions;
  private final String source;

  SpringRepositoryParser(CompilationUnitTree unit, SourcePositions positions, String source) {
    this.unit = unit;
    this.positions = positions;
    this.source = source;
  }

  void printUnit() {
    var imports = new StringJoiner(",", "[", "]");
    for (var declaration : unit.getImports()) {
      var name = declaration.getQualifiedIdentifier().toString();
      imports.add(quoted(declaration.isStatic() ? "static " + name : name));
    }
    var types = new StringJoiner(",", "[", "]");
    for (var declaration : unit.getTypeDecls()) {
      if (declaration instanceof ClassTree type) types.add(describe(type));
    }
    var packageName = unit.getPackageName();
    System.out.println("{\"packageName\":" + quoted(packageName == null ? "" : packageName.toString())
        + ",\"imports\":" + imports + ",\"types\":" + types + "}");
  }

  private String describe(ClassTree type) {
    var bases = new StringJoiner(",", "[", "]");
    if (type.getKind() == Tree.Kind.INTERFACE && type.getTypeParameters().isEmpty()
        && type.getMembers().stream().noneMatch(member -> member instanceof ClassTree)
        && type.getImplementsClause().size() == 1
        && type.getImplementsClause().get(0) instanceof ParameterizedTypeTree base
        && base.getTypeArguments().size() == 2) {
      bases.add(quoted(typeName(base.getType())));
      bases.add(quoted(typeName(base.getTypeArguments().get(0))));
    }

    var fields = new StringJoiner(",", "[", "]");
    var accessors = new StringJoiner(",", "[", "]");
    var methods = new StringJoiner(",", "[", "]");
    boolean opaque = (type.getKind() != Tree.Kind.CLASS && type.getKind() != Tree.Kind.RECORD)
        || type.getExtendsClause() != null || !type.getImplementsClause().isEmpty()
        || !type.getTypeParameters().isEmpty();
    VariableTree previousField = null;
    for (var member : type.getMembers()) {
      if (member instanceof ClassTree) opaque = true;
      if (member instanceof VariableTree variable) {
        var flags = variable.getModifiers().getFlags();
        var annotations = variable.getModifiers().getAnnotations();
        long fieldOffset = fieldOffset(variable, previousField);
        previousField = variable;
        boolean navigable = fieldOffset >= 0
            && !flags.contains(javax.lang.model.element.Modifier.STATIC)
            && !flags.contains(javax.lang.model.element.Modifier.TRANSIENT)
            && annotations.stream().noneMatch(annotation -> {
              var name = annotation.getAnnotationType().toString();
              return name.equals("Transient") || name.endsWith(".Transient");
            });
        long fieldLine = fieldOffset >= 0 ? unit.getLineMap().getLineNumber(fieldOffset) : line(variable);
        fields.add("[" + quoted(variable.getName().toString()) + ","
            + quoted(typeName(variable.getType())) + "," + fieldLine + "," + navigable + "]");
      }
      if (member instanceof MethodTree method) {
        var name = method.getName().toString();
        if (name.startsWith("get") || name.startsWith("is") || name.startsWith("set"))
          accessors.add(quoted(name));
        if (name.startsWith("findBy") && method.getBody() == null
            && method.getTypeParameters().isEmpty()
            && method.getParameters().size() == 1
            && method.getModifiers().getAnnotations().isEmpty()) {
          methods.add("[" + quoted(name) + "," + line(method) + "]");
        }
      }
    }
    return "{\"name\":" + quoted(type.getSimpleName().toString())
        + ",\"opaque\":" + opaque + ",\"fields\":" + fields
        + ",\"accessors\":" + accessors + ",\"bases\":" + bases + ",\"methods\":" + methods + "}";
  }

  private long fieldOffset(VariableTree field, VariableTree previous) {
    long start = positions.getStartPosition(unit, field);
    if (previous == null || positions.getStartPosition(unit, previous) != start) return start;

    // Javac uses the same start offset for comma-separated declarators.
    long previousEnd = positions.getEndPosition(unit, previous);
    if (previousEnd <= start || previousEnd >= source.length()) return Diagnostic.NOPOS;
    int offset = (int) previousEnd;
    if (source.charAt(offset) == ',') offset++;
    while (offset < source.length()) {
      if (Character.isWhitespace(source.charAt(offset))) {
        offset++;
      } else if (source.startsWith("/*", offset)) {
        int end = source.indexOf("*/", offset + 2);
        if (end < 0) return Diagnostic.NOPOS;
        offset = end + 2;
      } else if (source.startsWith("//", offset)) {
        while (offset < source.length()
            && source.charAt(offset) != '\r' && source.charAt(offset) != '\n') offset++;
      } else {
        break;
      }
    }
    // Unicode escapes can change comment and identifier boundaries before tokenization.
    String name = field.getName().toString();
    if (source.substring((int) previousEnd, offset).contains("\\u") || !source.startsWith(name, offset))
      return Diagnostic.NOPOS;
    int nameEnd = offset + name.length();
    if (nameEnd < source.length()
        && (Character.isJavaIdentifierPart(source.codePointAt(nameEnd)) || source.charAt(nameEnd) == '\\'))
      return Diagnostic.NOPOS;
    return offset;
  }

  private long line(Tree tree) {
    return unit.getLineMap().getLineNumber(positions.getStartPosition(unit, tree));
  }

  private static String typeName(Tree tree) {
    return tree instanceof IdentifierTree || tree instanceof MemberSelectTree ? tree.toString() : "";
  }

  private static String quoted(String value) {
    var output = new StringBuilder("\"");
    for (var index = 0; index < value.length(); index++) {
      char ch = value.charAt(index);
      if (ch < 32 || ch == '"' || ch == '\\') output.append(String.format("\\u%04x", (int) ch));
      else output.append(ch);
    }
    return output.append('"').toString();
  }
}
`;
