export const annotationBinding = String.raw`
  // With dependencies absent, javac can recover a different annotation from a
  // wildcard import even when a missing explicit import would have priority.
  static boolean annotationBindingConfirmed(Trees trees, TreePath annotationPath, String expected, List<Long> errors) {
    if (annotationPath == null || !(annotationPath.getLeaf() instanceof AnnotationTree annotation)) return false;
    String name = annotation.getAnnotationType().toString();
    String simple = expected.substring(expected.lastIndexOf('.') + 1);
    boolean qualified = name.equals(expected);
    if (!qualified && !simple.equals(name)) return false;
    String first = qualified ? name.substring(0, name.indexOf('.')) : simple;
    var unit = annotationPath.getCompilationUnit();
    var positions = trees.getSourcePositions();
    boolean explicit = false;
    boolean unknownWildcard = false;
    for (var entry : unit.getImports()) {
      String imported = entry.getQualifiedIdentifier().toString();
      if (imported.equals(expected)) explicit = true;
      if (!imported.endsWith("." + first) && !imported.endsWith(".*")) continue;
      long start = positions.getStartPosition(unit, entry);
      long end = positions.getEndPosition(unit, entry);
      if (errors.stream().noneMatch(offset -> start <= offset && offset < end)) continue;
      if (imported.endsWith("." + first)) return false;
      unknownWildcard = true;
    }
    if (unknownWildcard && (qualified || !explicit)) return false;
    for (TreePath path = annotationPath.getParentPath(); path != null; path = path.getParentPath()) {
      if (!(path.getLeaf() instanceof ClassTree owner)) continue;
      // The class's own inherited members are not in scope on its declaration.
      if (owner.getModifiers().getAnnotations().contains(annotation)) continue;
      if (!(trees.getElement(path) instanceof TypeElement type) || !knownAnnotationParents(type)) return false;
    }
    return true;
  }

  static boolean knownAnnotationParents(TypeElement owner) {
    var visited = new HashSet<TypeElement>();
    var pending = new ArrayDeque<TypeElement>();
    pending.add(owner);
    while (!pending.isEmpty()) {
      var current = pending.remove();
      if (!visited.add(current)) continue;
      var parents = new ArrayList<javax.lang.model.type.TypeMirror>(current.getInterfaces());
      var parent = current.getSuperclass();
      if (parent.getKind() != TypeKind.NONE) parents.add(parent);
      for (var type : parents) {
        if (type.getKind() != TypeKind.DECLARED) return false;
        pending.add((TypeElement) ((javax.lang.model.type.DeclaredType) type).asElement());
      }
    }
    return true;
  }
`;
