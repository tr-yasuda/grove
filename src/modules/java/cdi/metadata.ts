export const cdiMetadata = String.raw`
class CdiMetadata {
  static final String INJECT = "jakarta.inject.Inject";
  static final String NAMED = "jakarta.inject.Named";
  static final String QUALIFIER = "jakarta.inject.Qualifier";
  static final String SCOPE = "jakarta.inject.Scope";
  static final String SINGLETON = "jakarta.inject.Singleton";
  static final String CONTEXT = "jakarta.enterprise.context.";
  static final String CDI = "jakarta.enterprise.inject.";
  static final String ANY = CDI + "Any";
  static final String DEFAULT = CDI + "Default";
  static final String ALTERNATIVE = CDI + "Alternative";
  static final String PRODUCES = CDI + "Produces";
  static final String TYPED = CDI + "Typed";
  static final String VETOED = CDI + "Vetoed";
  static final String STEREOTYPE = CDI + "Stereotype";
  static final String SPECIALIZES = CDI + "Specializes";
  static final String INTERCEPTOR = "jakarta.interceptor.Interceptor";
  static final String DECORATOR = "jakarta.decorator.Decorator";
  static final String DELEGATE = "jakarta.decorator.Delegate";
  static final String NORMAL = CONTEXT + "NormalScope";
  static final String DEPENDENT = CONTEXT + "Dependent";
  private static final List<String> EXTENSIONS = List.of(
      "jakarta.enterprise.inject.spi.Extension",
      "jakarta.enterprise.inject.build.compatible.spi.BuildCompatibleExtension");
  private static final Set<String> SPRING_STEREOTYPES = Set.of(
      "org.springframework.stereotype.Component",
      "org.springframework.stereotype.Controller",
      "org.springframework.stereotype.Repository",
      "org.springframework.stereotype.Service",
      "org.springframework.context.annotation.Configuration",
      "org.springframework.web.bind.annotation.RestController");
  static final String RETENTION = "java.lang.annotation.Retention";
  static final String INHERITED = "@java.lang.annotation.Inherited ";

  // javac reads these annotation contracts so that imports, shadowing and
  // annotation values follow Java's rules even with an empty classpath.
  static Map<String, String> api() {
    var sources = new LinkedHashMap<String, String>();
    for (var name : List.of(INJECT, NAMED, QUALIFIER, SCOPE, SINGLETON, ANY, DEFAULT,
        ALTERNATIVE, PRODUCES, TYPED, VETOED, STEREOTYPE, SPECIALIZES,
        INTERCEPTOR, DECORATOR, DELEGATE, CDI + "Disposes", CDI + "TransientReference",
        "jakarta.enterprise.event.Observes", "jakarta.enterprise.event.ObservesAsync",
        "jakarta.annotation.Priority")) {
      sources.put(name, annotation(name, "", switch (name) {
        case NAMED -> "String value() default \"\";";
        case TYPED -> "Class<?>[] value();";
        case "jakarta.annotation.Priority" -> "int value();";
        default -> "";
      }));
    }
    for (var name : SPRING_STEREOTYPES)
      sources.put(name, annotation(name, "", "String value() default \"\";"));
    sources.put(NORMAL, annotation(NORMAL, "", "boolean passivating() default false;"));
    sources.put(SINGLETON, annotation(SINGLETON, "@" + SCOPE + " ", ""));
    sources.put(DEPENDENT, annotation(DEPENDENT, INHERITED + "@" + SCOPE + " ", ""));
    for (var name : List.of("ApplicationScoped", "RequestScoped", "SessionScoped", "ConversationScoped")) {
      var scope = CONTEXT + name;
      sources.put(scope, annotation(scope, INHERITED + "@" + NORMAL + " ", ""));
    }
    sources.put(CDI + "Model", annotation(CDI + "Model",
        "@" + STEREOTYPE + " @" + NAMED + " @" + CONTEXT + "RequestScoped ", ""));
    sources.put(CDI + "Instance", "package " + CDI.substring(0, CDI.length() - 1) + "; public interface Instance<T> {}");
    for (var extension : EXTENSIONS) {
      int dot = extension.lastIndexOf('.');
      sources.put(extension, "package " + extension.substring(0, dot) + "; public interface " +
          extension.substring(dot + 1) + " {}");
    }
    sources.put("jakarta.inject.Provider", "package jakarta.inject; public interface Provider<T> { T get(); }");
    return sources;
  }

  private static String annotation(String qualified, String annotations, String members) {
    int dot = qualified.lastIndexOf('.');
    return "package " + qualified.substring(0, dot) + "; " + annotations +
        " public @interface " + qualified.substring(dot + 1) + " { " + members + " }";
  }

  private final Elements elements;
  private final Types types;

  CdiMetadata(Elements elements, Types types) {
    this.elements = elements;
    this.types = types;
  }

  static TypeElement annotationType(AnnotationMirror annotation) {
    return (TypeElement) annotation.getAnnotationType().asElement();
  }

  static String name(AnnotationMirror annotation) {
    return annotationType(annotation).getQualifiedName().toString();
  }

  static AnnotationMirror annotation(Element element, String name) {
    for (var annotation : element.getAnnotationMirrors()) {
      if (name(annotation).equals(name)) return annotation;
    }
    return null;
  }

  static boolean has(Element element, String name) {
    return annotation(element, name) != null;
  }

  private AnnotationValue valueMember(AnnotationMirror annotation) {
    for (var entry : elements.getElementValuesWithDefaults(annotation).entrySet()) {
      if (entry.getKey().getSimpleName().contentEquals("value")) return entry.getValue();
    }
    return null;
  }

  private Object value(AnnotationMirror annotation) {
    var member = valueMember(annotation);
    return member == null ? null : member.getValue();
  }

  static class Undecidable extends Exception {
    final String kind;
    Undecidable(String kind) { this.kind = kind; }
  }

  Map<String, String> qualifiers(Element element, boolean injection) throws Undecidable {
    var qualifiers = new LinkedHashMap<String, String>();
    if (element instanceof TypeElement type) requireKnownSuperclasses(type);
    var annotations = element instanceof TypeElement type
        ? elements.getAllAnnotationMirrors(type)
        : element.getAnnotationMirrors();
    for (var annotation : annotations) {
      if (annotation.getAnnotationType().getKind() == TypeKind.ERROR)
        throw new Undecidable("unresolved");
      var name = name(annotation);
      if (name.equals(ANY) || name.equals(DEFAULT)) qualifiers.put(name, "");
      if (name.equals(NAMED)) {
        var member = valueMember(annotation);
        // javac exposes unresolved constants as a String from getValue(), but
        // only resolved String values have a quoted source representation.
        if (member == null || !(member.getValue() instanceof String named) ||
            !member.toString().startsWith("\"")) throw new Undecidable("unresolved");
        if (named.isEmpty()) {
          if (injection && element.getKind() != ElementKind.FIELD) throw new Undecidable("unsupported");
          named = defaultName(element);
        }
        qualifiers.put(NAMED, named);
      }
      var type = annotationType(annotation);
      if (wrapsRepeatableQualifier(type))
        throw new Undecidable("unsupported");
      if (has(type, QUALIFIER)) {
        var retention = annotation(type, RETENTION);
        if (retention == null || !(value(retention) instanceof VariableElement level) ||
            !level.getSimpleName().contentEquals("RUNTIME") || !type.getEnclosedElements().isEmpty())
          throw new Undecidable("unsupported");
        qualifiers.put(name, "");
      } else if (type.getAnnotationMirrors().stream().anyMatch(meta -> meta.getAnnotationType().getKind() == TypeKind.ERROR)) {
        throw new Undecidable("unresolved");
      }
    }
    boolean implicitDefault = injection
        ? qualifiers.isEmpty()
        : qualifiers.keySet().stream().allMatch(name -> name.equals(ANY) || name.equals(NAMED));
    if (implicitDefault) qualifiers.put(DEFAULT, "");
    if (!injection) qualifiers.put(ANY, "");
    return qualifiers;
  }

  private boolean wrapsRepeatableQualifier(TypeElement container) {
    for (var member : container.getEnclosedElements()) {
      if (!(member instanceof ExecutableElement valueMethod) ||
          !valueMethod.getSimpleName().contentEquals("value") ||
          !(valueMethod.getReturnType() instanceof ArrayType array) ||
          !(array.getComponentType() instanceof DeclaredType component) ||
          !(component.asElement() instanceof TypeElement qualifier) ||
          !has(qualifier, QUALIFIER)) continue;
      var repeatable = annotation(qualifier, "java.lang.annotation.Repeatable");
      return repeatable != null && value(repeatable) instanceof TypeMirror type &&
          types.isSameType(type, container.asType());
    }
    return false;
  }

  private void requireKnownSuperclasses(TypeElement type) throws Undecidable {
    var superclass = type.getSuperclass();
    while (superclass.getKind() == TypeKind.DECLARED)
      superclass = ((TypeElement) ((DeclaredType) superclass).asElement()).getSuperclass();
    if (superclass.getKind() == TypeKind.ERROR) throw new Undecidable("unresolved");
  }

  private String defaultName(Element declaration) {
    var name = declaration.getSimpleName().toString();
    if (declaration instanceof ExecutableElement method) {
      if (name.startsWith("get") && name.length() > 3 && method.getParameters().isEmpty())
        return javaBeansName(name.substring(3));
      if (name.startsWith("is") && name.length() > 2 && method.getParameters().isEmpty() &&
          method.getReturnType().getKind() == TypeKind.BOOLEAN)
        return javaBeansName(name.substring(2));
    }
    if (declaration instanceof TypeElement) return lowerFirst(name);
    return name;
  }

  private static String javaBeansName(String name) {
    if (name.length() > 1 && Character.isUpperCase(name.charAt(0)) && Character.isUpperCase(name.charAt(1)))
      return name;
    return lowerFirst(name);
  }

  private static String lowerFirst(String name) {
    int first = name.codePointAt(0);
    return new String(Character.toChars(Character.toLowerCase(first))) + name.substring(Character.charCount(first));
  }

  boolean isExtension(TypeElement type) {
    return EXTENSIONS.stream().anyMatch(name ->
        types.isSubtype(type.asType(), elements.getTypeElement(name).asType()));
  }

  boolean alternative(Element element) {
    var annotations = element instanceof TypeElement type
        ? elements.getAllAnnotationMirrors(type)
        : element.getAnnotationMirrors();
    for (var candidate : annotations) {
      var type = annotationType(candidate);
      if (name(candidate).equals(ALTERNATIVE) || (has(type, STEREOTYPE) &&
          stereotypeDeclares(type, ALTERNATIVE, new HashSet<>()))) return true;
    }
    return false;
  }

  private boolean stereotypeDeclares(TypeElement stereotype, String target, Set<TypeElement> seen) {
    if (!seen.add(stereotype)) return false;
    for (var candidate : stereotype.getAnnotationMirrors()) {
      if (name(candidate).equals(target)) return true;
      var type = annotationType(candidate);
      if (has(type, STEREOTYPE) && stereotypeDeclares(type, target, seen)) return true;
    }
    return false;
  }

  boolean beanDefining(TypeElement declaration) {
    if (elements.getAllAnnotationMirrors(declaration).stream()
        .map(CdiMetadata::annotationType).anyMatch(type -> has(type, STEREOTYPE))) return true;
    // CDI inherits a scope only if no subclass declares a scope of its own.
    for (TypeElement type = declaration; type != null;) {
      boolean hasScope = false;
      for (var annotation : type.getAnnotationMirrors()) {
        var scope = annotationType(annotation);
        if (!has(scope, SCOPE) && !has(scope, NORMAL)) continue;
        hasScope = true;
        if ((name(annotation).equals(DEPENDENT) || has(scope, NORMAL)) &&
            (type == declaration || has(scope, "java.lang.annotation.Inherited"))) return true;
      }
      if (hasScope) return false;
      var ancestor = type.getSuperclass();
      type = ancestor.getKind() == TypeKind.DECLARED ? (TypeElement) ((DeclaredType) ancestor).asElement() : null;
    }
    return false;
  }

  boolean contractContains(Element bean, TypeMirror required) throws Undecidable {
    var typed = annotation(bean, TYPED);
    if (typed == null || typeName(required).equals("java.lang.Object")) return true;
    if (!(value(typed) instanceof List<?> values)) throw new Undecidable("unresolved");
    for (var member : values) {
      if (!(member instanceof AnnotationValue memberValue) ||
          !(memberValue.getValue() instanceof TypeMirror type) || type.getKind() == TypeKind.ERROR)
        throw new Undecidable("unresolved");
      if (types.isSameType(boxed(type), required)) return true;
    }
    return false;
  }

  TypeMirror boxed(TypeMirror type) {
    return type.getKind().isPrimitive() ? types.boxedClass((PrimitiveType) type).asType() : type;
  }

  static String typeName(TypeMirror type) {
    if (type instanceof DeclaredType declared)
      return ((TypeElement) declared.asElement()).getQualifiedName().toString();
    if (type instanceof ArrayType array) return typeName(array.getComponentType()) + "[]";
    return type.getKind().name().toLowerCase(Locale.ROOT);
  }

  static void requireSimpleType(TypeMirror type) throws Undecidable {
    if (type.getKind() == TypeKind.ERROR) throw new Undecidable("unresolved");
    if (type instanceof DeclaredType declared) {
      if (!declared.getTypeArguments().isEmpty() ||
          !((TypeElement) declared.asElement()).getTypeParameters().isEmpty())
        throw new Undecidable("unsupported");
      if (declared.getEnclosingType().getKind() != TypeKind.NONE)
        requireSimpleType(declared.getEnclosingType());
    } else if (type instanceof ArrayType array) {
      requireSimpleType(array.getComponentType());
    } else if (!type.getKind().isPrimitive()) {
      throw new Undecidable("unsupported");
    }
  }

  boolean provides(TypeMirror produced, TypeMirror required) throws Undecidable {
    if (produced.getKind() == TypeKind.ERROR) throw new Undecidable("unresolved");
    if (produced.getKind() == TypeKind.VOID) return false;
    if (produced.getKind() == TypeKind.TYPEVAR) throw new Undecidable("unsupported");
    if (produced.getKind().isPrimitive() || produced.getKind() == TypeKind.ARRAY) {
      requireSimpleType(produced);
      return typeName(required).equals("java.lang.Object") || types.isSameType(boxed(produced), required);
    }
    if (typeName(required).equals("java.lang.Object")) return true;
    var pending = new ArrayDeque<TypeMirror>();
    var seen = new HashSet<String>();
    boolean unresolved = false;
    pending.add(produced);
    while (!pending.isEmpty()) {
      var candidate = pending.remove();
      if (candidate.getKind() == TypeKind.ERROR) {
        unresolved = true;
        continue;
      }
      if (types.isSameType(candidate, required)) return true;
      if (seen.add(typeName(candidate))) pending.addAll(types.directSupertypes(candidate));
    }
    if (unresolved) throw new Undecidable("unresolved");
    return false;
  }
}
`;
