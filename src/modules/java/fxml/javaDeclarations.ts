import { z } from "zod";

const coordinate = z.coerce.number().int().positive();
const handlerKind = z.enum(["event", "parameterless", "uncertain"]);
const declarationRow = z.union([
  z.tuple([
    z.literal("class"),
    coordinate,
    coordinate,
    z.enum(["direct", "inherits"]),
  ]),
  z.tuple([
    z.literal("method"),
    coordinate,
    coordinate,
    z.string().min(1),
    handlerKind,
  ]),
]);
type Position = { line: number; column: number };
type HandlerDeclaration = Position & {
  name: string;
  kind: z.infer<typeof handlerKind>;
};
type ControllerDeclaration = Position & {
  inherits: boolean;
  methods: HandlerDeclaration[];
};

export function readFxmlDeclarations(output: string) {
  if (output.trim() === "syntax") return undefined;
  const declarations: ControllerDeclaration[] = [];
  let packageShadowsJavafx = false;
  for (const lineText of output.trim().split("\n").filter(Boolean)) {
    if (lineText.trimEnd() === "javafx-package-shadow") {
      packageShadowsJavafx = true;
      continue;
    }
    const row = declarationRow.parse(lineText.trimEnd().split("\t"));
    const [kind, line, column, detail] = row;
    if (kind === "class")
      declarations.push({
        line,
        column,
        inherits: detail === "inherits",
        methods: [],
      });
    else {
      const controller = declarations.at(-1);
      if (!controller)
        throw Error("FXML コントローラーの解析結果を読み取れませんでした。");
      controller.methods.push({
        line,
        column,
        name: detail,
        kind: row[4],
      });
    }
  }
  return { declarations, packageShadowsJavafx };
}

export const fxmlControllerParser = String.raw`
class FxmlControllerParser {
  private final CompilationUnitTree unit;
  private final SourcePositions positions;
  private final String controller;

  FxmlControllerParser(CompilationUnitTree unit, SourcePositions positions, String controller) {
    this.unit = unit;
    this.positions = positions;
    this.controller = controller;
  }

  void printDeclarations() {
    String prefix = unit.getPackageName() == null ? "" : unit.getPackageName() + ".";
    var fileTypes = new HashSet<String>();
    for (var tree : unit.getTypeDecls()) {
      if (tree instanceof ClassTree type) fileTypes.add(type.getSimpleName().toString());
    }
    String controllerPackage = controller.substring(0, controller.lastIndexOf('.') + 1);
    if (prefix.equals(controllerPackage) && fileTypes.contains("javafx")) {
      System.out.println("javafx-package-shadow");
    }
    for (var tree : unit.getTypeDecls()) {
      if (tree instanceof ClassTree type) visitType(type, prefix, fileTypes, false);
    }
  }

  private void visitType(ClassTree type, String prefix, Set<String> outerNames, boolean outerMayInheritTypes) {
    String binaryName = prefix + type.getSimpleName();
    var visibleTypeNames = new HashSet<>(outerNames);
    for (var parameter : type.getTypeParameters()) visibleTypeNames.add(parameter.getName().toString());
    for (var member : type.getMembers()) {
      if (member instanceof ClassTree nested) visibleTypeNames.add(nested.getSimpleName().toString());
    }
    boolean inheritedTypes = outerMayInheritTypes || type.getExtendsClause() != null || !type.getImplementsClause().isEmpty();
    if (binaryName.equals(controller)) {
      String inheritance = type.getExtendsClause() == null ? "direct" : "inherits";
      print("class", type, inheritance);
      for (var member : type.getMembers()) {
        if (member instanceof MethodTree method) printHandler(type, method, visibleTypeNames, inheritedTypes);
      }
    }
    for (var member : type.getMembers()) {
      if (member instanceof ClassTree nested) visitType(nested, binaryName + "$", visibleTypeNames, inheritedTypes);
    }
  }

  private void printHandler(ClassTree owner, MethodTree method, Set<String> ownerTypeNames, boolean inheritedTypes) {
    var modifiers = method.getModifiers().getFlags();
    int parameters = method.getParameters().size();
    if (method.getReturnType() == null || parameters > 1 || modifiers.contains(javax.lang.model.element.Modifier.STATIC)
        || modifiers.contains(javax.lang.model.element.Modifier.NATIVE)) return;

    var visibleTypeNames = new HashSet<>(ownerTypeNames);
    for (var parameter : method.getTypeParameters()) visibleTypeNames.add(parameter.getName().toString());

    boolean visible = owner.getModifiers().getFlags().contains(javax.lang.model.element.Modifier.PUBLIC)
        && modifiers.contains(javax.lang.model.element.Modifier.PUBLIC);
    if (!visible) {
      boolean maybeAnnotated = false;
      for (var annotation : method.getModifiers().getAnnotations()) {
        String name = annotation.getAnnotationType().toString();
        if (explicitType(name, "javafx.fxml.FXML", visibleTypeNames, inheritedTypes)) visible = true;
        if (name.equals("FXML")) maybeAnnotated = true;
      }
      if (!visible && !maybeAnnotated) return;
    }

    boolean supportedParameters = parameters == 0;
    if (parameters == 1) {
      var parameter = method.getParameters().get(0).getType();
      while (parameter instanceof AnnotatedTypeTree annotated) parameter = annotated.getUnderlyingType();
      if (parameter instanceof PrimitiveTypeTree || parameter instanceof ArrayTypeTree) return;
      String name = parameter.toString();
      supportedParameters = explicitType(name, "javafx.event.ActionEvent", visibleTypeNames, inheritedTypes)
          || explicitType(name, "javafx.event.Event", visibleTypeNames, inheritedTypes);
    }
    boolean supported = visible && supportedParameters && method.getReturnType().toString().equals("void");
    String kind = !supported ? "uncertain" : parameters == 0 ? "parameterless" : "event";
    print("method", method, method.getName() + "\t" + kind);
  }

  private boolean explicitType(String name, String expected, Set<String> visibleTypeNames, boolean inheritedTypes) {
    int separator = name.indexOf('.');
    String first = separator < 0 ? name : name.substring(0, separator);
    if (visibleTypeNames.contains(first)) return false;
    if (name.equals(expected)) return unit.getImports().stream().noneMatch(entry ->
        entry.getQualifiedIdentifier().toString().endsWith("." + first));
    if (inheritedTypes || !name.equals(expected.substring(expected.lastIndexOf(".") + 1))) return false;
    return unit.getImports().stream().anyMatch(entry -> !entry.isStatic()
        && entry.getQualifiedIdentifier().toString().equals(expected));
  }

  private void print(String kind, Tree tree, String value) {
    long offset = positions.getStartPosition(unit, tree);
    if (offset < 0) return;
    var lines = unit.getLineMap();
    long line = lines.getLineNumber(offset);
    System.out.println(kind + "\t" + line + "\t" + (offset - lines.getStartPosition(line) + 1) + "\t" + value);
  }
}
`;
