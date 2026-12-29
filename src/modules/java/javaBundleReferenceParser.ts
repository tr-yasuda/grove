export const MAX_JAVA_BUNDLE_SOURCE_BYTES = 512 * 1024;

export type JavaBundleLiteral =
  | { kind: "literal"; baseName: string; key: string }
  | { kind: "none" | "syntax" | "jdk" | "limit" };

export function readJavaBundleLiteral(output: string): JavaBundleLiteral {
  const line = output.replace(/\r?\n$/, "");
  if (line === "none" || line === "syntax") return { kind: line };
  const match = /^([0-9a-f]*)\t([0-9a-f]*)$/.exec(line);
  if (!match || match[1].length % 4 || match[2].length % 4)
    throw Error("Java の翻訳参照を読み取れませんでした。");
  const decode = (hex: string) =>
    hex.replace(/.{4}/g, (unit) =>
      String.fromCharCode(Number.parseInt(unit, 16)),
    );
  return { kind: "literal", baseName: decode(match[1]), key: decode(match[2]) };
}

export const javaBundleReferenceParser = String.raw`
class JavaBundleReferenceParser extends TreePathScanner<Void, Void> {
  private static final String BUNDLE_TYPE = "java.util.ResourceBundle";
  private final CompilationUnitTree unit;
  private final Trees trees;
  private final JavacTask task;
  private final int offset;
  private boolean found;

  JavaBundleReferenceParser(CompilationUnitTree unit, JavacTask task, int offset) {
    this.unit = unit;
    this.trees = Trees.instance(task);
    this.task = task;
    this.offset = offset;
  }

  void printReference() {
    scan(unit, null);
    if (!found) System.out.println("none");
  }

  @Override public Void visitMethodInvocation(MethodInvocationTree call, Void unused) {
    var path = getCurrentPath();
    if (!found && call.getArguments().size() == 1 &&
        call.getArguments().get(0) instanceof LiteralTree key &&
        key.getValue() instanceof String keyText &&
        trees.getSourcePositions().getStartPosition(unit, key) <= offset &&
        offset < trees.getSourcePositions().getEndPosition(unit, key) &&
        call.getMethodSelect() instanceof MemberSelectTree select &&
        isBundleMethod(path, call, "getString")) {
      var receiver = new TreePath(new TreePath(path, select), select.getExpression());
      var baseName = bundleName(receiver);
      if (baseName != null) {
        found = true;
        System.out.println(hex(baseName) + "\t" + hex(keyText));
      }
    }
    return found ? null : super.visitMethodInvocation(call, unused);
  }

  private String bundleName(TreePath receiver) {
    if (receiver.getLeaf() instanceof MethodInvocationTree) return factoryName(receiver);
    var selected = trees.getElement(receiver);
    if (!(selected instanceof VariableElement field) || field.getKind() != ElementKind.FIELD ||
        !field.getModifiers().containsAll(Set.of(Modifier.PRIVATE, Modifier.STATIC, Modifier.FINAL)))
      return null;
    var ownerPath = receiver.getParentPath();
    while (ownerPath != null && !(ownerPath.getLeaf() instanceof ClassTree))
      ownerPath = ownerPath.getParentPath();
    if (ownerPath == null || !field.getEnclosingElement().equals(trees.getElement(ownerPath))) return null;
    var declaration = trees.getPath(field);
    if (declaration == null || !(declaration.getLeaf() instanceof VariableTree variable) ||
        variable.getInitializer() == null) return null;
    return factoryName(new TreePath(declaration, variable.getInitializer()));
  }

  private String factoryName(TreePath path) {
    if (!(path.getLeaf() instanceof MethodInvocationTree factory) ||
        factory.getArguments().size() != 1 ||
        !(factory.getArguments().get(0) instanceof LiteralTree argument) ||
        !(argument.getValue() instanceof String baseName) ||
        !(factory.getMethodSelect() instanceof MemberSelectTree select) ||
        !isBundleMethod(path, factory, "getBundle")) return null;
    var qualifier = new TreePath(new TreePath(path, select), select.getExpression());
    if (!isBundleType(trees.getElement(qualifier)) || !scopeTypesResolved(path)) return null;
    if (qualifier.getLeaf().toString().equals(BUNDLE_TYPE)) return baseName;
    // With a wildcard import, a type in another source file in this package
    // can take precedence over java.util.ResourceBundle in the real project.
    return unit.getImports().stream().anyMatch(declaration ->
        !declaration.isStatic() && declaration.getQualifiedIdentifier().toString().equals(BUNDLE_TYPE))
        ? baseName : null;
  }

  // An unresolved superclass or interface can contribute a nested
  // ResourceBundle type that hides the imported type.
  private boolean scopeTypesResolved(TreePath path) {
    var visited = new HashSet<Element>();
    for (var scope = path; scope != null; scope = scope.getParentPath()) {
      if (scope.getLeaf() instanceof ClassTree &&
          trees.getElement(scope) instanceof TypeElement owner &&
          !parentsResolved(owner.asType(), visited)) return false;
    }
    return true;
  }

  private boolean parentsResolved(TypeMirror type, Set<Element> visited) {
    if (type.getKind() == TypeKind.ERROR) return false;
    var types = task.getTypes();
    if (!visited.add(types.asElement(type))) return true;
    return types.directSupertypes(type).stream().allMatch(parent -> parentsResolved(parent, visited));
  }

  private boolean isBundleMethod(TreePath path, MethodInvocationTree call, String name) {
    var method = trees.getElement(new TreePath(path, call.getMethodSelect()));
    return method instanceof ExecutableElement &&
        method.getSimpleName().contentEquals(name) &&
        isBundleType(method.getEnclosingElement());
  }

  private boolean isBundleType(Element element) {
    return element instanceof TypeElement owner &&
        owner.getQualifiedName().contentEquals(BUNDLE_TYPE) &&
        task.getElements().getModuleOf(owner).getQualifiedName().contentEquals("java.base");
  }

  private static String hex(String text) {
    var result = new StringBuilder(text.length() * 4);
    var hex = HexFormat.of();
    text.chars().forEach(unit -> result.append(hex.toHexDigits((char) unit)));
    return result.toString();
  }
}
`;
