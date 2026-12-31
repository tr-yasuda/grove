export const javaMethodHierarchyScanner = String.raw`
class JavaMethodHierarchy {
  record Method(JavaHierarchyScan.Declaration owner, ExecutableElement element, long start, long headerEnd) {}

  record Descendant(JavaHierarchyScan.Declaration type, String status, List<Method> methods) {}

  static void print(Elements elements, Types types, Trees trees, List<JavaHierarchyScan.Declaration> declarations,
      List<JavaHierarchyScan.Relation> relations, Map<URI, List<Long>> errorOffsets,
      Map<URI, List<Long>> missingImplementations, int active, int cursor) {
    var methods = declaredMethods(trees, declarations);
    var selected = methods.values().stream().filter(method ->
        method.owner().source() == active && method.start() <= cursor && cursor < method.headerEnd())
        .findFirst().orElse(null);
    if (selected == null) {
      System.out.println("no-method");
      return;
    }

    var positions = trees.getSourcePositions();
    var selectedUnit = selected.owner().unit();
    var selectedErrors = errorOffsets.getOrDefault(selectedUnit.getSourceFile().toUri(), List.of());
    if (errorsIn(selectedErrors, selected.start(), selected.headerEnd())
        || JavaHierarchyScan.invalidImports(positions, selectedUnit, selectedErrors)) {
      System.out.println("unverified");
      return;
    }

    var invalidTypes = typesWithErrors(declarations, errorOffsets);
    var incompleteTypes = typesWithErrors(declarations, missingImplementations);
    for (var declaration : declarations) {
      var unit = declaration.unit();
      var offsets = errorOffsets.getOrDefault(unit.getSourceFile().toUri(), List.of());
      if (JavaHierarchyScan.invalidImports(positions, unit, offsets)) invalidTypes.add(declaration.type());
    }
    var unverified = JavaHierarchyScan.uncertainScopes(declarations, relations, invalidTypes);
    var parents = new IdentityHashMap<TypeElement, List<TypeElement>>();
    var children = new IdentityHashMap<TypeElement, List<TypeElement>>();
    for (var relation : relations) {
      if (relation.target() == null) continue;
      var child = declarations.get(relation.child()).type();
      parents.computeIfAbsent(child, unused -> new ArrayList<>()).add(relation.target());
      children.computeIfAbsent(relation.target(), unused -> new ArrayList<>()).add(child);
    }
    var center = selected.owner().type();
    var bases = relatedTypes(parents, center);
    var ancestors = new ArrayList<Method>();
    if (!unverified.contains(center)) {
      for (var ancestor : methods.values()) {
        var owner = ancestor.owner().type();
        if (bases.contains(owner) && overrides(elements, types, selected.element(), ancestor.element(), center))
          ancestors.add(ancestor);
      }
    }

    var descendants = new ArrayList<Descendant>();
    var derived = relatedTypes(children, center);
    for (var declaration : declarations) {
      var type = declaration.type();
      if (!derived.contains(type)) continue;
      if (unverified.contains(type)) {
        descendants.add(new Descendant(declaration, "unknown", List.of()));
        continue;
      }

      var descendant = resolveDescendant(elements, types, declaration, selected, methods, incompleteTypes.contains(type));
      if (descendant != null) descendants.add(descendant);
    }

    boolean partial = !errorOffsets.isEmpty() || !missingImplementations.isEmpty()
        || descendants.stream().anyMatch(descendant -> descendant.status().equals("unknown"));
    System.out.println("methods\t" + partial);
    printMethod("selected", selected);
    ancestors.forEach(ancestor -> printMethod("ancestor", ancestor));
    for (var descendant : descendants) {
      var type = descendant.type();
      System.out.println("descendant\t" + location(type, type.start()) + "\t" + descendant.status());
      descendant.methods().forEach(method -> printMethod("effective", method));
    }
  }

  static Map<ExecutableElement, Method> declaredMethods(Trees trees, List<JavaHierarchyScan.Declaration> declarations) {
    var methods = new LinkedHashMap<ExecutableElement, Method>();
    var positions = trees.getSourcePositions();
    for (var declaration : declarations) {
      var unit = declaration.unit();
      for (var member : declaration.tree().getMembers()) {
        if (!(member instanceof MethodTree tree)) continue;
        var path = new TreePath(declaration.path(), tree);
        if (!(trees.getElement(path) instanceof ExecutableElement element) || !instanceMethod(element)) continue;
        long start = positions.getStartPosition(unit, tree);
        long headerEnd = tree.getBody() == null ? positions.getEndPosition(unit, tree)
            : positions.getStartPosition(unit, tree.getBody());
        if (start < 0 || headerEnd <= start) continue;
        methods.put(element, new Method(declaration, element, start, headerEnd));
      }
    }
    return methods;
  }

  static Descendant resolveDescendant(Elements elements, Types types, JavaHierarchyScan.Declaration declaration,
      Method selected, Map<ExecutableElement, Method> methods, boolean missingOverride) {
    var type = declaration.type();
    var candidates = new ArrayList<ExecutableElement>();
    for (var member : elements.getAllMembers(type)) {
      if (!(member instanceof ExecutableElement method) || !instanceMethod(method)) continue;
      if (method == selected.element() || overrides(elements, types, method, selected.element(), type))
        candidates.add(method);
    }
    // getAllMembers can include a class implementation alongside the abstract interface method it overrides.
    var effective = candidates.stream().filter(method -> candidates.stream().noneMatch(other ->
        other != method && overrides(elements, types, other, method, type))).toList();
    if (effective.isEmpty()) return null;
    var memberDeclarations = effective.stream().map(methods::get).filter(Objects::nonNull).toList();
    boolean concrete = !type.getKind().isInterface() && !type.getModifiers().contains(Modifier.ABSTRACT);
    // An abstract enum with constants can implement the method in the constants' anonymous classes.
    boolean enumWithConstants = type.getKind() == ElementKind.ENUM && type.getEnclosedElements().stream()
        .anyMatch(member -> member.getKind() == ElementKind.ENUM_CONSTANT);
    boolean needsImplementation = (concrete || enumWithConstants)
        && effective.stream().allMatch(method -> method.getModifiers().contains(Modifier.ABSTRACT));
    // javac can expose only the abstract declaration for Object methods redeclared in an interface.
    if (memberDeclarations.size() < effective.size() || (needsImplementation && !missingOverride))
      return new Descendant(declaration, "outsideScope", List.of());
    if (needsImplementation) return new Descendant(declaration, "required", memberDeclarations);
    boolean declaresMethod = effective.stream().anyMatch(method -> method.getEnclosingElement() == type);
    return new Descendant(declaration, declaresMethod ? "declared" : "inherited", memberDeclarations);
  }

  static boolean overrides(Elements elements, Types types, ExecutableElement method,
      ExecutableElement base, TypeElement context) {
    if (elements.overrides(method, base, context)) return true;
    var modifiers = base.getModifiers();
    if (method == base || !method.getSimpleName().equals(base.getSimpleName())
        || modifiers.contains(Modifier.PUBLIC) || modifiers.contains(Modifier.PROTECTED)) return false;
    var owner = (TypeElement) method.getEnclosingElement();
    var baseOwner = (TypeElement) base.getEnclosingElement();
    if (owner == baseOwner) {
      if (!modifiers.contains(Modifier.ABSTRACT) || method.getModifiers().contains(Modifier.ABSTRACT)) return false;
      // A generic specialization can bind both signatures in a superclass where the package-access method is visible.
      for (var parent = superclass(types, context.asType()); parent != null && parent.asElement() != owner;
          parent = superclass(types, parent)) {
        if (elements.overrides(method, base, (TypeElement) parent.asElement())) return true;
      }
      return false;
    }
    var basePackage = elements.getPackageOf(baseOwner);
    boolean samePackage = elements.getPackageOf(owner).equals(basePackage);

    // Elements.overrides can miss a package-access override after an intermediate superclass in another package (JLS 8.4.8.1).
    var intermediateOverrides = new ArrayList<ExecutableElement>();
    for (var parent = superclass(types, owner.asType()); parent != null; parent = superclass(types, parent)) {
      var parentType = (TypeElement) parent.asElement();
      if (parentType == baseOwner) {
        var baseSignature = (ExecutableType) types.asMemberOf(parent, base);
        return types.isSubsignature((ExecutableType) method.asType(), baseSignature)
            && (samePackage || intermediateOverrides.stream().anyMatch(intermediate ->
                overrides(elements, types, intermediate, base, (TypeElement) intermediate.getEnclosingElement())));
      }
      // An override in the original package can expose the same method family to a subclass outside that package.
      if (!samePackage && elements.getPackageOf(parentType).equals(basePackage)) {
        for (var member : parentType.getEnclosedElements()) {
          if (member instanceof ExecutableElement intermediate && instanceMethod(intermediate)
              && elements.overrides(method, intermediate, owner))
            intermediateOverrides.add(intermediate);
        }
      }
    }
    return false;
  }

  static DeclaredType superclass(Types types, TypeMirror type) {
    for (var parent : types.directSupertypes(type)) {
      if (parent.getKind() == TypeKind.DECLARED && parent instanceof DeclaredType declared
          && declared.asElement().getKind().isClass()) return declared;
    }
    return null;
  }

  static boolean errorsIn(List<Long> offsets, long start, long end) {
    return offsets.stream().anyMatch(offset -> start <= offset && offset < end);
  }

  static Set<TypeElement> typesWithErrors(List<JavaHierarchyScan.Declaration> declarations,
      Map<URI, List<Long>> errorOffsets) {
    var owners = new HashMap<URI, Map<Long, TypeElement>>();
    for (var declaration : declarations) {
      var uri = declaration.unit().getSourceFile().toUri();
      for (long offset : errorOffsets.getOrDefault(uri, List.of())) {
        // Nested declarations follow their enclosing declaration and take ownership of errors in their span.
        if (declaration.start() <= offset && offset < declaration.end())
          owners.computeIfAbsent(uri, unused -> new HashMap<>()).put(offset, declaration.type());
      }
    }
    Set<TypeElement> result = Collections.newSetFromMap(new IdentityHashMap<>());
    owners.values().forEach(unitErrors -> result.addAll(unitErrors.values()));
    return result;
  }

  static boolean instanceMethod(ExecutableElement element) {
    var modifiers = element.getModifiers();
    return element.getKind() == ElementKind.METHOD && !modifiers.contains(Modifier.STATIC)
        && !modifiers.contains(Modifier.PRIVATE);
  }

  static Set<TypeElement> relatedTypes(Map<TypeElement, List<TypeElement>> graph, TypeElement center) {
    Set<TypeElement> result = Collections.newSetFromMap(new IdentityHashMap<>());
    var pending = new ArrayDeque<>(graph.getOrDefault(center, List.of()));
    while (!pending.isEmpty()) {
      var type = pending.remove();
      if (result.add(type)) pending.addAll(graph.getOrDefault(type, List.of()));
    }
    return result;
  }

  static String location(JavaHierarchyScan.Declaration owner, long start) {
    return owner.source() + "\t" + JavaHierarchyScan.coordinates(owner.unit(), start) + "\t"
        + JavaHierarchyScan.encoded(owner.type().getQualifiedName().toString());
  }

  static void printMethod(String row, Method method) {
    var element = method.element();
    var parameters = new StringJoiner(", ");
    for (var parameter : element.getParameters()) parameters.add(parameter.asType().toString());
    String signature = element.getSimpleName() + "(" + parameters + ")";
    System.out.println(row + "\t" + location(method.owner(), method.start()) + "\t"
        + JavaHierarchyScan.encoded(signature) + "\t" + element.getModifiers().contains(Modifier.ABSTRACT));
  }

}
`;
