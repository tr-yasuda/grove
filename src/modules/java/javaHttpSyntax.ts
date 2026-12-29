import { z } from "zod";

export const MAX_JAVA_HTTP_SOURCE_BYTES = 512 * 1024;
export const MAX_JAVA_HTTP_ENDPOINTS = 256;

export const javaHttpMethod = z.enum([
  "GET",
  "POST",
  "PUT",
  "DELETE",
  "PATCH",
  "HEAD",
  "OPTIONS",
]);

export const javaHttpSyntax = String.raw`
class JavaHttpSyntax {
  static final Set<String> METHODS = Set.of(${javaHttpMethod.options.map((method) => JSON.stringify(method)).join(", ")});

  private final Map<String, String> imports;
  private final Set<String> staticImportNames;
  private final boolean hasOnDemandImports;
  private final JavaHttpSyntax outer;
  private final Set<String> declaredTypes;

  JavaHttpSyntax(CompilationUnitTree unit) {
    imports = new HashMap<>();
    staticImportNames = new HashSet<>();
    declaredTypes = new HashSet<>();
    outer = null;
    boolean onDemand = false;
    for (var imported : unit.getImports()) {
      var type = imported.getQualifiedIdentifier().toString();
      var name = type.substring(type.lastIndexOf('.') + 1);
      if (name.equals("*")) onDemand = true;
      else if (imported.isStatic()) staticImportNames.add(name);
      else imports.merge(name, type, (first, last) -> first.equals(last) ? first : "");
    }
    hasOnDemandImports = onDemand;
    for (var declaration : unit.getTypeDecls())
      if (declaration instanceof ClassTree type) declaredTypes.add(type.getSimpleName().toString());
  }

  private JavaHttpSyntax(JavaHttpSyntax outer, Set<String> declaredTypes) {
    this.outer = outer;
    this.declaredTypes = declaredTypes;
    this.imports = outer.imports;
    this.staticImportNames = outer.staticImportNames;
    this.hasOnDemandImports = outer.hasOnDemandImports;
  }

  JavaHttpSyntax inClassBody(ClassTree declaration) {
    var names = typeParameterNames(declaration.getTypeParameters());
    for (var member : declaration.getMembers())
      if (member instanceof ClassTree type) names.add(type.getSimpleName().toString());
    return new JavaHttpSyntax(this, names);
  }

  JavaHttpSyntax inMethodSignature(MethodTree method) {
    // The method's type parameters are visible on its parameters and return type,
    // but not in the method modifiers (JLS 6.3).
    return method.getTypeParameters().isEmpty()
        ? this : new JavaHttpSyntax(this, typeParameterNames(method.getTypeParameters()));
  }

  boolean shadowsTopLevelType(String name) {
    return declaredTypes.contains(name) || staticImportNames.contains(name);
  }

  private boolean isShadowed(String name) {
    return shadowsTopLevelType(name) || (outer != null && outer.isShadowed(name));
  }

  String annotationName(String written) {
    // An on-demand import can introduce a type that conflicts with java.lang.
    return typeName(written, hasOnDemandImports ? null : "java.lang.");
  }

  String typeName(String written) {
    return typeName(written, null);
  }

  String typeName(String written, String implicitPackage) {
    var dot = written.indexOf('.');
    if (dot >= 0) {
      var qualifier = written.substring(0, dot);
      return isShadowed(qualifier) || imports.containsKey(qualifier) ? "" : written;
    }
    if (isShadowed(written)) return "";
    return imports.getOrDefault(written, implicitPackage == null ? "" : implicitPackage + written);
  }

  private static Set<String> typeParameterNames(List<? extends TypeParameterTree> parameters) {
    var names = new HashSet<String>();
    for (var parameter : parameters) names.add(parameter.getName().toString());
    return names;
  }
}
`;
