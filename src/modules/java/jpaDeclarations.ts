import { z } from "zod";

export const jpaSourceName = z
  .string()
  .max(255)
  .regex(/^[^/\\\0]+\.(?:java|xml)$/i);
export const MAX_JPA_SOURCE_BYTES = 512 * 1024;
export const MAX_JPA_DECLARATIONS = 512;

const declarationKind = z.enum(["Entity", "Table", "Column", "java-class"]);
const encodedText = z
  .string()
  .transform((value) => Buffer.from(value, "base64").toString("utf8"));
const declarationRow = z.tuple([
  z.coerce.number().int().positive(),
  declarationKind,
  encodedText,
  encodedText,
  encodedText,
]);

export type JpaXmlKind =
  | "persistence-unit"
  | "class"
  | "mapping-file"
  | "xml-mapping-metadata-complete"
  | "entity"
  | "mapped-superclass"
  | "embeddable"
  | "table"
  | "column";

export type JpaDeclaration = {
  line: number;
  kind: z.infer<typeof declarationKind> | JpaXmlKind;
  owner: string;
  member: string;
  name: string;
  metadataComplete?: true;
};

export type JpaResult =
  | { kind: "declarations"; declarations: JpaDeclaration[] }
  | { kind: "syntax" | "tooLarge" | "tooMany" };

export function readJpaDeclarations(output: string): JpaResult {
  const [status, ...rows] = output.replace(/\r?\n$/, "").split(/\r?\n/);
  if (status === "syntax" || status === "tooMany") return { kind: status };
  if (status !== "declarations" || rows.length > MAX_JPA_DECLARATIONS)
    throw Error("JPA の解析結果を読み取れませんでした。");
  const declarations = rows.map((row): JpaDeclaration => {
    const [line, kind, owner, member, name] = declarationRow.parse(
      row.split("\t"),
    );
    return { line, kind, owner, member, name };
  });
  return { kind: "declarations", declarations };
}

export const jpaParser = String.raw`
class JpaParser {
  private record Declaration(long line, String kind, String owner, String member, String name) {}
  private record TypeScope(Set<String> types, ClassTree owner, TypeScope enclosing) {}
  private final CompilationUnitTree unit;
  private final SourcePositions positions;
  private final Map<String, String> imports = new HashMap<>();
  private final Map<String, ClassTree> localTypes = new HashMap<>();
  private final Map<ClassTree, String> qualifiedNames = new IdentityHashMap<>();
  private final List<Declaration> declarations = new ArrayList<>();

  JpaParser(CompilationUnitTree unit, SourcePositions positions) {
    this.unit = unit;
    this.positions = positions;
    for (var imported : unit.getImports()) {
      var type = imported.getQualifiedIdentifier().toString();
      var name = type.substring(type.lastIndexOf('.') + 1);
      if (!imported.isStatic() && !name.equals("*"))
        imports.merge(name, type, (first, last) -> first.equals(last) ? first : "");
    }

  }

  void printDeclarations(boolean includeClasses) {
    var prefix = unit.getPackageName() == null ? "" : unit.getPackageName().toString() + ".";
    for (var node : unit.getTypeDecls()) {
      if (node instanceof ClassTree type) indexType(type, prefix);
    }
    var topLevel = new TypeScope(memberTypes(unit.getTypeDecls()), null, null);
    for (var node : unit.getTypeDecls()) {
      if (node instanceof ClassTree type) collectType(type, prefix, includeClasses, topLevel);
    }
    if (declarations.size() > ${MAX_JPA_DECLARATIONS}) {
      System.out.println("tooMany");
      return;
    }
    System.out.println("declarations");
    for (var declaration : declarations) {
      System.out.println(declaration.line() + "\t" + declaration.kind() + "\t" + encode(declaration.owner()) +
          "\t" + encode(declaration.member()) + "\t" + encode(declaration.name()));
    }
  }

  private static Set<String> memberTypes(List<? extends Tree> declarations) {
    var names = new HashSet<String>();
    for (var declaration : declarations) {
      if (declaration instanceof ClassTree type) names.add(type.getSimpleName().toString());
    }
    return names;
  }

  private void collectType(ClassTree type, String prefix, boolean includeClasses, TypeScope enclosing) {
    if (declarations.size() > ${MAX_JPA_DECLARATIONS}) return;
    var name = prefix + type.getSimpleName();
    boolean classDeclaration = type.getKind() == Tree.Kind.CLASS;
    boolean classOrRecord = classDeclaration || type.getKind() == Tree.Kind.RECORD;
    if (includeClasses && classOrRecord) {
      var offset = positions.getStartPosition(unit, type);
      if (offset >= 0)
        declarations.add(new Declaration(unit.getLineMap().getLineNumber(offset), "java-class", name, "", ""));
    }
    if (classDeclaration) collect(type.getModifiers().getAnnotations(), name, "", Set.of("Entity", "Table"), enclosing);
    var localTypes = memberTypes(type.getMembers());
    for (var parameter : type.getTypeParameters()) localTypes.add(parameter.getName().toString());
    var body = new TypeScope(localTypes, type, enclosing);
    for (var member : type.getMembers()) {
      if (member instanceof ClassTree nested) {
        collectType(nested, name + "$", includeClasses, body);
      } else if (classOrRecord && member instanceof VariableTree field) {
        collect(field.getModifiers().getAnnotations(), name, field.getName().toString(), Set.of("Column"), body);
      } else if (classOrRecord && member instanceof MethodTree method && method.getReturnType() != null) {
        collect(method.getModifiers().getAnnotations(), name, method.getName().toString() + "()", Set.of("Column"), body);
      }
    }
  }

  private void collect(List<? extends AnnotationTree> annotations, String owner, String member, Set<String> allowed, TypeScope scope) {
    for (var annotation : annotations) {
      var kind = kind(annotation, scope);
      if (!allowed.contains(kind) || declarations.size() > ${MAX_JPA_DECLARATIONS}) continue;
      var offset = positions.getStartPosition(unit, annotation);
      if (offset >= 0)
        declarations.add(new Declaration(unit.getLineMap().getLineNumber(offset), kind, owner, member, declaredName(annotation)));
    }
  }

  private void indexType(ClassTree type, String prefix) {
    var name = prefix + type.getSimpleName();
    localTypes.put(name, type);
    qualifiedNames.put(type, name);
    for (var member : type.getMembers()) {
      if (member instanceof ClassTree nested) indexType(nested, name + ".");
    }
  }

  private ClassTree localSupertype(ClassTree owner, Tree reference) {
    if (reference instanceof AnnotatedTypeTree annotated) reference = annotated.getUnderlyingType();
    if (reference instanceof ParameterizedTypeTree generic) reference = generic.getType();
    var name = reference.toString();
    var candidate = qualifiedNames.get(owner);
    while (candidate.contains(".")) {
      candidate = candidate.substring(0, candidate.lastIndexOf('.'));
      var type = localTypes.get(candidate + "." + name);
      if (type != null) return type;
    }
    return localTypes.get(imports.getOrDefault(name, name));
  }

  private boolean inheritedType(ClassTree owner, String name) {
    var visited = Collections.newSetFromMap(new IdentityHashMap<ClassTree, Boolean>());
    var pending = new ArrayDeque<ClassTree>();
    pending.add(owner);
    while (!pending.isEmpty()) {
      var current = pending.remove();
      if (!visited.add(current)) continue;
      if (current != owner) {
        var declared = current.getMembers().stream()
            .filter(member -> member instanceof ClassTree type && type.getSimpleName().contentEquals(name))
            .findFirst();
        if (declared.isPresent()) {
          var type = (ClassTree) declared.get();
          if (!type.getModifiers().getFlags().contains(javax.lang.model.element.Modifier.PRIVATE)) return true;
          continue;
        }
      }
      var references = new ArrayList<Tree>(current.getImplementsClause());
      if (current.getExtendsClause() != null) references.add(current.getExtendsClause());
      for (var reference : references) {
        var known = localSupertype(current, reference);
        if (known != null) pending.add(known);
      }
    }
    return false;
  }

  private boolean shadows(TypeScope scope, String name) {
    for (var context = scope; context != null; context = context.enclosing()) {
      if (context.types().contains(name) || (context.owner() != null && inheritedType(context.owner(), name)))
        return true;
    }
    return false;
  }

  private String kind(AnnotationTree annotation, TypeScope scope) {
    var written = annotation.getAnnotationType().toString();
    var dot = written.indexOf('.');
    var first = dot < 0 ? written : written.substring(0, dot);
    var name = dot < 0 ? imports.getOrDefault(written, "") : written;
    var qualifier = name.lastIndexOf('.');
    if (qualifier < 0) return "";
    var packageName = name.substring(0, qualifier);
    if (!packageName.equals("jakarta.persistence") && !packageName.equals("javax.persistence")) return "";
    var annotationName = name.substring(qualifier + 1);
    if (!annotationName.equals("Entity") && !annotationName.equals("Table") && !annotationName.equals("Column")) return "";
    if (shadows(scope, first) || (dot >= 0 && imports.containsKey(first))) return "";
    return annotationName;
  }

  private static String declaredName(AnnotationTree annotation) {
    for (var argument : annotation.getArguments()) {
      if (argument instanceof AssignmentTree assignment && assignment.getVariable().toString().equals("name") &&
          assignment.getExpression() instanceof LiteralTree literal && literal.getValue() instanceof String name)
        return name;
    }
    return "";
  }

  private static String encode(String text) {
    return Base64.getEncoder().encodeToString(text.getBytes(StandardCharsets.UTF_8));
  }
}
`;
