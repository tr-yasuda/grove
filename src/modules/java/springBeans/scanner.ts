import { annotationBinding } from "../annotationBinding.ts";
import { springAnnotationNames, springAnalysisSources } from "./annotations.ts";
import { javaLiteralCursor } from "./javaLiteralCursor.ts";
import { spelBeanSelection } from "./spelBeanSelection.ts";

export const springBeanScanner = String.raw`
import com.sun.source.tree.*;
import com.sun.source.util.*;
import java.beans.Introspector;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import javax.lang.model.element.*;
import javax.lang.model.type.*;
import javax.lang.model.util.*;
import javax.tools.*;

class SpringBeanScan {
  ${annotationBinding}
  ${springAnnotationNames}
  ${spelBeanSelection}
  ${javaLiteralCursor}
  static final List<String> STEREOTYPES = List.of(COMPONENT, SERVICE, REPOSITORY, CONTROLLER, REST_CONTROLLER, CONFIGURATION);
  static final int MAX_DIAGNOSTICS = 2048;
  static final int MAX_CANDIDATES = 512;

  record Injection(VariableElement variable, Element constructor, long end, boolean unresolved) {}
  record Declaration(Element element, TypeMirror type, AnnotationMirror bean, TypeElement owner, long offset) {}

  public static void main(String[] args) throws Exception {
    var names = Files.readAllLines(Path.of("Sources.txt"));
    var inputs = new ArrayList<JavaFileObject>();
    var project = new HashMap<URI, Integer>();
    for (int index = 0; index < names.size(); index++) {
      String name = new String(Base64.getDecoder().decode(names.get(index)), StandardCharsets.UTF_8);
      var file = source("project/" + index + "/" + name, Files.readString(Path.of(index + ".txt")));
      inputs.add(file);
      project.put(file.toUri(), index);
    }
    var definitions = Map.ofEntries(
      ${springAnalysisSources}
    );
    var spring = new HashMap<String, URI>();
    for (var entry : definitions.entrySet()) {
      String qualified = entry.getKey();
      int separator = qualified.lastIndexOf('.');
      var file = source("spring/" + qualified.replace('.', '/') + ".java", "package " + qualified.substring(0, separator)
        + "; import java.lang.annotation.*; " + entry.getValue());
      inputs.add(file);
      spring.put(qualified, file.toUri());
    }

    var compiler = ToolProvider.getSystemJavaCompiler();
    var diagnostics = new DiagnosticCollector<JavaFileObject>();
    try (var files = compiler.getStandardFileManager(diagnostics, Locale.ROOT, StandardCharsets.UTF_8)) {
      files.setLocationFromPaths(StandardLocation.CLASS_PATH, List.of());
      files.setLocationFromPaths(StandardLocation.SOURCE_PATH, List.of());
      var task = (JavacTask) compiler.getTask(null, files, diagnostics,
          List.of("-proc:none", "-Xmaxerrs", Integer.toString(MAX_DIAGNOSTICS)), null, inputs);
      var units = task.parse();
      if (!errors(diagnostics).isEmpty()) {
        System.out.println("syntax");
        return;
      }
      task.analyze();
      var errors = errors(diagnostics);
      if (errors.size() >= MAX_DIAGNOSTICS || errors.stream().anyMatch(error -> error.getCode().equals("compiler.err.duplicate.class"))) {
        System.out.println("unresolved");
        return;
      }
      var positions = new HashMap<URI, List<Long>>();
      for (var error : errors) {
        if (error.getSource() != null) positions.computeIfAbsent(error.getSource().toUri(), unused -> new ArrayList<>()).add(error.getPosition());
      }
      int active = Integer.parseInt(args[0]);
      int cursor = Integer.parseInt(args[1]);
      var scanner = new Scanner(Trees.instance(task), task.getElements(), task.getTypes(), spring, positions);
      String reference = null;
      for (var unit : units) {
        if (Objects.equals(project.get(unit.getSourceFile().toUri()), active)) {
          var selection = new SpelSelection(scanner.trees, spring, unit.getSourceFile().getCharContent(true).toString(), cursor, positions.getOrDefault(unit.getSourceFile().toUri(), List.of()));
          selection.scan(unit, null);
          if (selection.unresolved) {
            System.out.println("unresolved");
            return;
          }
          reference = selection.reference;
          if (reference == null) {
            scanner.cursor = cursor;
            scanner.scan(unit, null);
          }
          break;
        }
      }
      String header;
      TypeMirror wanted = null;
      List<String> qualifiers = List.of();
      if (reference != null) {
        header = "spel\t" + encoded(reference);
      } else {
        var injection = scanner.injection;
        if (injection == null) {
          System.out.println("no-injection");
          return;
        }
        var variable = injection.variable();
        if (injection.unresolved() || !scanner.knownType(variable.asType(), false)) {
          System.out.println("unresolved");
          return;
        }
        qualifiers = scanner.qualifiers(variable, injection.constructor());
        if (qualifiers == null) {
          System.out.println("unsupported");
          return;
        }
        wanted = scanner.dependencyType(variable.asType());
        if (wanted == null || scanner.aggregate(wanted)) {
          System.out.println("unsupported");
          return;
        }
        wanted = scanner.boxed(wanted);
        if (!scanner.knownSupertypes(wanted, new HashSet<>())) {
          System.out.println("unresolved");
          return;
        }
        header = "matches\t" + variable.getSimpleName() + "\t" + encoded(variable.asType().toString())
            + "\t" + encodedList(qualifiers);
      }
      scanner.cursor = -1;
      scanner.namesOnly = reference != null;
      var rows = new ArrayList<String>();
      for (var unit : units) {
        var index = project.get(unit.getSourceFile().toUri());
        if (index == null) continue;
        scanner.declarations.clear();
        scanner.scan(unit, null);
        for (var declaration : scanner.declarations) {
          String row = reference != null
              ? scanner.namedCandidate(index, declaration, reference)
              : scanner.injectionCandidate(index, declaration, wanted, qualifiers);
          if (row != null) rows.add(row);
          if (rows.size() > MAX_CANDIDATES) {
            System.out.println("too-many");
            return;
          }
        }
      }
      System.out.println(header);
      rows.forEach(System.out::println);
    }
  }

  static List<Diagnostic<? extends JavaFileObject>> errors(DiagnosticCollector<JavaFileObject> diagnostics) {
    return diagnostics.getDiagnostics().stream().filter(d -> d.getKind() == Diagnostic.Kind.ERROR).toList();
  }

  static JavaFileObject source(String name, String content) throws Exception {
    return new SimpleJavaFileObject(new URI("memory", null, "/" + name, null), JavaFileObject.Kind.SOURCE) {
      @Override public CharSequence getCharContent(boolean ignoreEncodingErrors) { return content; }
    };
  }

  static String encoded(String value) {
    return Base64.getEncoder().encodeToString(value.getBytes(StandardCharsets.UTF_8));
  }

  static String encodedList(List<String> values) {
    var encoded = new StringJoiner(",");
    for (String value : values) encoded.add("s" + encoded(value));
    return encoded.toString();
  }

  static final class Scanner extends TreePathScanner<Void, Void> {
    final Trees trees;
    final Elements elements;
    final Types types;
    final Map<String, URI> spring;
    final Map<URI, List<Long>> errors;
    final List<Declaration> declarations = new ArrayList<>();
    int cursor;
    boolean namesOnly;
    Injection injection;

    Scanner(Trees trees, Elements elements, Types types, Map<String, URI> spring, Map<URI, List<Long>> errors) {
      this.trees = trees;
      this.elements = elements;
      this.types = types;
      this.spring = spring;
      this.errors = errors;
    }

    @Override public Void visitClass(ClassTree node, Void unused) {
      if (!(trees.getElement(getCurrentPath()) instanceof TypeElement type)) return null;
      if (cursor < 0 && concreteComponent(type)
          && !errorIn(start(node), namesOnly ? end(node.getModifiers()) : classHeaderEnd(node))) {
        declarations.add(new Declaration(type, type.asType(), null, null, start(node)));
      }
      return super.visitClass(node, unused);
    }

    @Override public Void visitBlock(BlockTree node, Void unused) { return null; }

    @Override public Void visitMethod(MethodTree node, Void unused) {
      if (!(trees.getElement(getCurrentPath()) instanceof ExecutableElement method)) return null;
      var owner = (TypeElement) method.getEnclosingElement();
      long start = start(node);
      long headerEnd = node.getBody() == null ? end(node) : start(node.getBody());
      if (cursor < 0) {
        var bean = annotation(method, BEAN);
        if (bean != null && annotation(owner, CONFIGURATION) != null && !method.getModifiers().contains(Modifier.ABSTRACT)
            && !errorIn(start, namesOnly ? end(node.getModifiers()) : headerEnd)) {
          declarations.add(new Declaration(method, method.getReturnType(), bean, owner, start));
        }
      } else if (method.getKind() == ElementKind.CONSTRUCTOR && start <= cursor && cursor < headerEnd
          && (annotation(method, AUTOWIRED) != null || (concreteComponent(owner) && soleDeclaredConstructor(owner)))) {
        var parameters = method.getParameters();
        for (int index = 0; index < node.getParameters().size(); index++) {
          var tree = node.getParameters().get(index);
          long parameterEnd = end(tree);
          if (start(tree) <= cursor && cursor <= parameterEnd) {
            injection = new Injection(parameters.get(index), method, parameterEnd, errorIn(start, headerEnd));
            break;
          }
        }
      }
      return null;
    }

    @Override public Void visitVariable(VariableTree node, Void unused) {
      if (cursor < 0 || !(trees.getElement(getCurrentPath()) instanceof VariableElement field)
          || field.getKind() != ElementKind.FIELD || field.getModifiers().contains(Modifier.STATIC)
          || annotation(field, AUTOWIRED) == null) return null;
      long start = start(node);
      long end = end(node);
      if (start <= cursor && cursor < end && (injection == null || end < injection.end())) {
        long declarationEnd = node.getInitializer() == null ? end : start(node.getInitializer());
        injection = new Injection(field, null, end, cursor >= declarationEnd || errorIn(start, declarationEnd));
      }
      return null;
    }

    long start(Tree node) {
      return trees.getSourcePositions().getStartPosition(getCurrentPath().getCompilationUnit(), node);
    }

    long end(Tree node) {
      return trees.getSourcePositions().getEndPosition(getCurrentPath().getCompilationUnit(), node);
    }

    long classHeaderEnd(ClassTree node) {
      for (var member : node.getMembers()) {
        if (end(member) >= 0) return start(member);
      }
      return end(node);
    }

    boolean errorIn(long start, long end) {
      var file = getCurrentPath().getCompilationUnit().getSourceFile().toUri();
      return errors.getOrDefault(file, List.of()).stream().anyMatch(offset -> start <= offset && offset < end);
    }

    boolean concreteComponent(TypeElement type) {
      var kind = type.getKind();
      var nesting = type.getNestingKind();
      return (kind == ElementKind.CLASS || kind == ElementKind.RECORD)
          && !type.getModifiers().contains(Modifier.ABSTRACT)
          && (nesting == NestingKind.TOP_LEVEL || (nesting == NestingKind.MEMBER && type.getModifiers().contains(Modifier.STATIC)))
          && STEREOTYPES.stream().anyMatch(stereotype -> annotation(type, stereotype) != null);
    }

    boolean soleDeclaredConstructor(TypeElement owner) {
      return ElementFilter.constructorsIn(owner.getEnclosedElements()).stream()
          .map(trees::getPath).filter(Objects::nonNull)
          .filter(path -> trees.getSourcePositions().getEndPosition(path.getCompilationUnit(), path.getLeaf()) >= 0)
          .count() == 1;
    }

    AnnotationMirror annotation(Element element, String qualifiedName) {
      for (var annotation : element.getAnnotationMirrors()) {
        if (springAnnotation(annotation, qualifiedName)) return annotation;
      }
      return null;
    }

    boolean confirmedAnnotations(Element element) {
      for (var annotation : element.getAnnotationMirrors()) {
        var name = annotation.getAnnotationType().toString();
        if (!spring.containsKey(name) || !springAnnotation(annotation, name)) continue;
        var path = trees.getPath(element, annotation);
        if (path == null || !annotationBindingConfirmed(trees, path, name,
            errors.getOrDefault(path.getCompilationUnit().getSourceFile().toUri(), List.of()))) return false;
      }
      return true;
    }

    boolean springAnnotation(AnnotationMirror annotation, String qualifiedName) {
      var path = trees.getPath(annotation.getAnnotationType().asElement());
      return path != null && spring.get(qualifiedName).equals(path.getCompilationUnit().getSourceFile().toUri());
    }

    Object value(AnnotationMirror mirror, String name) {
      for (var entry : elements.getElementValuesWithDefaults(mirror).entrySet()) {
        if (entry.getKey().getSimpleName().contentEquals(name)) return entry.getValue().getValue();
      }
      throw new IllegalArgumentException(name);
    }

    List<String> strings(AnnotationMirror mirror, String member) {
      var result = new ArrayList<String>();
      for (Object item : (List<?>) value(mirror, member)) result.add((String) ((AnnotationValue) item).getValue());
      return result;
    }

    List<String> qualifiers(VariableElement variable, Element constructor) {
      var result = new ArrayList<String>();
      for (var element : constructor == null ? List.<Element>of(variable) : List.of(variable, constructor)) {
        for (var annotation : element.getAnnotationMirrors()) {
          if (springAnnotation(annotation, QUALIFIER)) result.add((String) value(annotation, "value"));
          else if (springAnnotation(annotation, VALUE) || annotation(annotation.getAnnotationType().asElement(), QUALIFIER) != null) return null;
        }
      }
      return result;
    }

    TypeMirror dependencyType(TypeMirror type) {
      if (!(type instanceof DeclaredType declared)
          || !((TypeElement) declared.asElement()).getQualifiedName().contentEquals("java.util.Optional")) return type;
      var arguments = declared.getTypeArguments();
      if (arguments.size() != 1 || arguments.get(0).getKind() == TypeKind.WILDCARD) return null;
      return arguments.get(0);
    }

    boolean aggregate(TypeMirror type) {
      if (type.getKind() == TypeKind.ARRAY) return true;
      if (!(types.asElement(type) instanceof TypeElement element) || !element.getKind().isInterface()) return false;
      var erased = types.erasure(type);
      return types.isSubtype(erased, types.erasure(elements.getTypeElement("java.util.Collection").asType()))
          || types.isSubtype(erased, types.erasure(elements.getTypeElement("java.util.Map").asType()));
    }

    // Java allows primitive widening. Spring's bean type matching uses the boxed type.
    TypeMirror boxed(TypeMirror type) {
      return type instanceof PrimitiveType primitive ? types.boxedClass(primitive).asType() : type;
    }

    boolean knownType(TypeMirror type, boolean allowTypeVariables) {
      return switch (type.getKind()) {
        case ARRAY -> knownType(((ArrayType) type).getComponentType(), allowTypeVariables);
        case WILDCARD -> {
          var wildcard = (WildcardType) type;
          var bound = wildcard.getExtendsBound() != null ? wildcard.getExtendsBound() : wildcard.getSuperBound();
          yield bound == null || knownType(bound, allowTypeVariables);
        }
        case DECLARED -> {
          var declared = (DeclaredType) type;
          var enclosing = declared.getEnclosingType();
          yield (enclosing.getKind() == TypeKind.NONE || knownType(enclosing, allowTypeVariables))
              && declared.getTypeArguments().stream().allMatch(argument -> knownType(argument, allowTypeVariables));
        }
        case TYPEVAR -> allowTypeVariables;
        case BOOLEAN, BYTE, SHORT, INT, LONG, CHAR, FLOAT, DOUBLE -> true;
        default -> false;
      };
    }

    boolean knownSupertypes(TypeMirror type, Set<TypeMirror> seen) {
      if (!knownType(type, true)) return false;
      if (type instanceof DeclaredType declared && !seen.add(types.erasure(declared))) return true;
      return types.directSupertypes(type).stream().allMatch(parent -> knownSupertypes(parent, seen));
    }

    String componentName(TypeElement type) {
      var names = new LinkedHashSet<String>();
      for (var stereotype : STEREOTYPES) {
        var annotation = annotation(type, stereotype);
        if (annotation != null) {
          String name = (String) value(annotation, "value");
          if (!name.isBlank()) names.add(name);
        }
      }
      if (names.size() > 1) return null;
      if (!names.isEmpty()) return names.iterator().next();
      String qualified = type.getQualifiedName().toString();
      String packageName = elements.getPackageOf(type).getQualifiedName().toString();
      return Introspector.decapitalize(qualified.substring(packageName.isEmpty() ? 0 : packageName.length() + 1));
    }

    List<String> beanNames(AnnotationMirror annotation, String method) {
      var named = strings(annotation, "name");
      var valued = strings(annotation, "value");
      if (!named.isEmpty() && !valued.isEmpty() && !named.equals(valued)) return List.of();
      var names = named.isEmpty() ? valued : named;
      if (names.stream().anyMatch(String::isBlank)) return List.of();
      return names.isEmpty() ? List.of(method) : names.stream().distinct().toList();
    }

    List<String> names(Declaration declaration) {
      if (declaration.bean() != null) {
        return beanNames(declaration.bean(), declaration.element().getSimpleName().toString());
      }
      String name = componentName((TypeElement) declaration.element());
      return name == null ? List.of() : List.of(name);
    }

    String namedCandidate(int index, Declaration declaration, String reference) {
      // Dropping only an uncertain stereotype can invent a default name or hide a profile.
      if (!confirmedAnnotations(declaration.element())
          || (declaration.owner() != null && !confirmedAnnotations(declaration.owner()))) return null;
      var names = names(declaration);
      int match = names.indexOf(reference);
      if (match < 0) return null;
      return candidateRow(index, declaration, names, match == 0 ? "name" : "alias");
    }

    String injectionCandidate(int index, Declaration declaration, TypeMirror wanted, List<String> qualifiers) {
      var element = declaration.element();
      var bean = declaration.bean();
      var type = boxed(declaration.type());
      if ((bean != null && !knownType(type, false)) || !knownSupertypes(type, new HashSet<>())
          || !types.isSubtype(type, wanted)) return null;
      if (bean != null && (!(Boolean) value(bean, "autowireCandidate")
          || (qualifiers.isEmpty() && !(Boolean) value(bean, "defaultCandidate")))) return null;
      var names = names(declaration);
      if (names.isEmpty()) return null;
      var label = annotation(element, QUALIFIER);
      if (label == null && bean != null && types.asElement(type) instanceof TypeElement product) {
        label = annotation(product, QUALIFIER);
      }
      String explicit = label == null ? null : (String) value(label, "value");
      var matches = new ArrayList<String>();
      for (String qualifier : qualifiers) {
        if (qualifier.equals(explicit)) matches.add("qualifier");
        else if (qualifier.equals(names.get(0))) matches.add("name");
        else if (names.contains(qualifier)) matches.add("alias");
        else return null;
      }
      return candidateRow(index, declaration, names, matches.isEmpty() ? "type" : matches.get(0));
    }

    String candidateRow(int index, Declaration declaration, List<String> names, String match) {
      var element = declaration.element();
      var profiles = new ArrayList<String>();
      var profile = annotation(element, PROFILE);
      if (profile != null) profiles.addAll(strings(profile, "value"));
      var owner = declaration.owner();
      var ownerProfile = owner == null ? null : annotation(owner, PROFILE);
      if (ownerProfile != null) profiles.addAll(strings(ownerProfile, "value"));
      boolean conditional = annotation(element, CONDITIONAL) != null || (owner != null && annotation(owner, CONDITIONAL) != null);
      return String.join("\t", Integer.toString(index), Long.toString(declaration.offset()), declaration.bean() == null ? "component" : "bean",
          encoded(names.get(0)), encodedList(names.subList(1, names.size())), encodedList(profiles),
          Boolean.toString(annotation(element, PRIMARY) != null), Boolean.toString(annotation(element, FALLBACK) != null),
          Boolean.toString(conditional), match);
    }
  }
}
`;
