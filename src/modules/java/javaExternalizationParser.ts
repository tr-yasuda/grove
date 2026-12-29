export type JavaExternalizationCandidate =
  | { kind: "literal"; field: string; baseName: string; value: string }
  | { kind: "none" | "syntax" | "jdk" | "limit" };

export function readJavaExternalizationCandidate(
  output: string,
): JavaExternalizationCandidate {
  const line = output.replace(/\r?\n$/, "");
  if (line === "none" || line === "syntax") return { kind: line };
  const parts = line.split("\t");
  if (
    parts.length !== 3 ||
    parts.some((part) => !/^(?:[0-9a-f]{4})*$/.test(part))
  )
    throw Error("Java の文字列を読み取れませんでした。");
  const [field, baseName, value] = parts.map((hex) =>
    hex.replace(/.{4}/g, (unit) =>
      String.fromCharCode(Number.parseInt(unit, 16)),
    ),
  );
  return { kind: "literal", field, baseName, value };
}

export const javaExternalizationParser = String.raw`
class JavaExternalizationParser extends TreePathScanner<Void, Void> {
  private final CompilationUnitTree unit;
  private final Trees trees;
  private final JavacTask task;
  private final JavaBundleReferenceParser bundles;
  private final String source;
  private final int start;
  private final int end;
  private boolean found;

  JavaExternalizationParser(CompilationUnitTree unit, JavacTask task, String source, int start, int end) {
    this.unit = unit;
    this.trees = Trees.instance(task);
    this.task = task;
    this.bundles = new JavaBundleReferenceParser(unit, task, start);
    this.source = source;
    this.start = start;
    this.end = end;
  }

  void printCandidate() {
    scan(unit, null);
    if (!found) System.out.println("none");
  }

  @Override public Void visitLiteral(LiteralTree literal, Void unused) {
    var positions = trees.getSourcePositions();
    if (found || !(literal.getValue() instanceof String value) ||
        positions.getStartPosition(unit, literal) != start ||
        positions.getEndPosition(unit, literal) != end ||
        source.charAt(start) != '"' ||
        source.startsWith("\"\"\"", start) ||
        source.substring(start, end).chars().anyMatch(unit -> unit == '\r' || unit == '\n')) return null;

    var literalPath = getCurrentPath();
    if (!isDisplayArgument(literalPath.getParentPath(), literal)) return null;
    var owner = literalPath;
    var insideMethod = false;
    while (owner != null && !(owner.getLeaf() instanceof ClassTree)) {
      insideMethod |= owner.getLeaf() instanceof MethodTree;
      owner = owner.getParentPath();
    }
    if (owner == null || !insideMethod ||
        !(trees.getElement(owner) instanceof TypeElement type) ||
        type.getKind() != ElementKind.CLASS ||
        ((ClassTree) owner.getLeaf()).getExtendsClause() != null ||
        !type.getSuperclass().toString().equals("java.lang.Object") ||
        !type.getInterfaces().isEmpty()) return null;

    String chosenField = null;
    String chosenBundle = null;
    for (var member : ((ClassTree) owner.getLeaf()).getMembers()) {
      if (member instanceof BlockTree block && block.isStatic() && chosenField == null) return null;
      if (!(member instanceof VariableTree variable) || variable.getInitializer() == null) continue;
      var declaration = new TreePath(owner, variable);
      if (!(trees.getElement(declaration) instanceof VariableElement field) ||
          !field.getModifiers().contains(Modifier.STATIC)) continue;
      var factory = new TreePath(declaration, variable.getInitializer());
      var name = factory.getLeaf() instanceof MethodInvocationTree call &&
          call.getMethodSelect() instanceof MemberSelectTree select &&
          select.getExpression() instanceof IdentifierTree
          ? bundles.factoryName(factory) : null;
      if (name != null &&
          field.getModifiers().containsAll(Set.of(Modifier.PRIVATE, Modifier.FINAL)) &&
          field.asType().toString().equals("java.util.ResourceBundle")) {
        if (chosenField != null) return null;
        chosenField = field.getSimpleName().toString();
        chosenBundle = name;
      } else if (chosenField == null && field.getConstantValue() == null) {
        // A static initializer can call this method before the bundle is assigned.
        return null;
      }
    }
    if (chosenField == null || shadowed(literalPath, chosenField)) return null;
    found = true;
    System.out.println(JavaBundleReferenceParser.hex(chosenField) + "\t" +
        JavaBundleReferenceParser.hex(chosenBundle) + "\t" + JavaBundleReferenceParser.hex(value));
    return null;
  }

  private boolean shadowed(TreePath path, String field) {
    for (var scope = trees.getScope(path); scope != null; scope = scope.getEnclosingScope()) {
      for (var element : scope.getLocalElements()) {
        if (element instanceof VariableElement && element.getKind() != ElementKind.FIELD &&
            element.getSimpleName().contentEquals(field)) return true;
      }
    }
    return false;
  }

  private boolean isDisplayArgument(TreePath path, LiteralTree literal) {
    var method = trees.getElement(path);
    if (!(method instanceof ExecutableElement executable) ||
        !(method.getEnclosingElement() instanceof TypeElement owner) ||
        executable.getParameters().isEmpty() ||
        !executable.getParameters().get(0).asType().toString().equals("java.lang.String")) return false;
    var module = task.getElements().getModuleOf(owner).getQualifiedName().toString();
    var methodName = method.getSimpleName().toString();
    var ownerName = owner.getQualifiedName().toString();
    if (path.getLeaf() instanceof NewClassTree call) {
      return module.equals("java.desktop") && call.getClassBody() == null &&
          !call.getArguments().isEmpty() && call.getArguments().get(0) == literal &&
          Set.of("javax.swing.JLabel", "javax.swing.JButton").contains(ownerName) &&
          explicitlyImported(call.getIdentifier(), owner);
    }
    if (!(path.getLeaf() instanceof MethodInvocationTree call) ||
        call.getArguments().size() != 1 || call.getArguments().get(0) != literal) return false;
    if (module.equals("java.desktop")) {
      return methodName.equals("setText") &&
          Set.of("javax.swing.JLabel", "javax.swing.AbstractButton").contains(ownerName) &&
          explicitSwingReceiver(path, call);
    }
    return module.equals("java.base") && ownerName.equals("java.io.PrintStream") &&
        Set.of("print", "println").contains(methodName) && systemOutput(path, call);
  }

  private boolean systemOutput(TreePath path, MethodInvocationTree call) {
    if (!(call.getMethodSelect() instanceof MemberSelectTree select)) return false;
    var receiver = new TreePath(new TreePath(path, select), select.getExpression());
    var field = trees.getElement(receiver);
    return field instanceof VariableElement &&
        field.getKind() == ElementKind.FIELD &&
        Set.of("out", "err").contains(field.getSimpleName().toString()) &&
        field.getEnclosingElement() instanceof TypeElement owner &&
        owner.getQualifiedName().contentEquals("java.lang.System") &&
        receiver.getLeaf() instanceof MemberSelectTree output &&
        explicitlyImported(output.getExpression(), owner);
  }

  private boolean explicitSwingReceiver(TreePath path, MethodInvocationTree call) {
    if (!(call.getMethodSelect() instanceof MemberSelectTree select)) return false;
    var receiver = new TreePath(new TreePath(path, select), select.getExpression());
    var element = task.getTypes().asElement(trees.getTypeMirror(receiver));
    if (!(element instanceof TypeElement type) ||
        !task.getElements().getModuleOf(type).getQualifiedName().contentEquals("java.desktop")) return false;
    if (receiver.getLeaf() instanceof NewClassTree constructor)
      return constructor.getClassBody() == null && explicitlyImported(constructor.getIdentifier(), type);
    var receiverElement = trees.getElement(receiver);
    if (!(receiverElement instanceof VariableElement)) return false;
    var declaration = trees.getPath(receiverElement);
    return declaration != null && declaration.getLeaf() instanceof VariableTree variable &&
        explicitlyImported(variable.getType(), type);
  }

  private boolean explicitlyImported(Tree name, TypeElement type) {
    if (!(name instanceof IdentifierTree identifier) ||
        !identifier.getName().contentEquals(type.getSimpleName())) return false;
    var positions = trees.getSourcePositions();
    long from = positions.getStartPosition(unit, name);
    long to = positions.getEndPosition(unit, name);
    if (from < 0 || to < from ||
        !source.substring((int) from, (int) to).contentEquals(type.getSimpleName())) return false;
    // The compiler sees one source. A same-package type from another file can
    // hide a wildcard, implicit import or the first identifier of a qualified name.
    return unit.getImports().stream().anyMatch(declaration ->
        !declaration.isStatic() &&
        declaration.getQualifiedIdentifier().toString().contentEquals(type.getQualifiedName()));
  }
}
`;
