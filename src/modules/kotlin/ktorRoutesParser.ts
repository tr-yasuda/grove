import {
  KTOR_MAX_PATH_CODE_UNITS,
  KTOR_MAX_ROUTES,
  KTOR_ROUTE_METHODS,
} from "./ktorRoutesContract.ts";
import { KOTLIN_PSI_MAX_SOURCE_BYTES, kotlinPsiSource } from "./psiSource.ts";

export const ktorRoutesParser = String.raw`
import com.intellij.openapi.util.Disposer;
import com.intellij.psi.util.PsiTreeUtil;
import org.jetbrains.kotlin.cli.CompilerConfigurationCreationKt;
import org.jetbrains.kotlin.cli.jvm.compiler.EnvironmentConfigFiles;
import org.jetbrains.kotlin.cli.jvm.compiler.KotlinCoreEnvironment;
import org.jetbrains.kotlin.config.CompilerConfiguration;
import org.jetbrains.kotlin.psi.*;
import java.io.DataInputStream;
import java.io.IOException;
import java.net.URI;
import java.net.URISyntaxException;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

@SuppressWarnings("deprecation")
class GroveKtorRoutes {
  ${kotlinPsiSource}
  private static final String APPLICATION = "io.ktor.server.application";
  private static final String ROUTING = "io.ktor.server.routing";
  private static final String HTTP = "io.ktor.http";
  private static final String ENGINE = "io.ktor.server.engine";
  private static final Set<String> KTOR_WILDCARD_PACKAGES = Set.of(
      APPLICATION, ROUTING, HTTP, "io.ktor.server.request", "io.ktor.server.response",
      ENGINE, "io.ktor.server.cio", "io.ktor.server.netty"
  );
  private static final Set<String> ROUTING_SYMBOLS = Set.of(
      "routing", "route", ${KTOR_ROUTE_METHODS.map((method) => JSON.stringify(method.toLowerCase())).join(", ")}
  );
  private static final Set<String> HTTP_METHOD_PROPERTIES = Set.of(
      ${KTOR_ROUTE_METHODS.map((method) => JSON.stringify(method[0] + method.slice(1).toLowerCase())).join(", ")}
  );
  private static final Set<String> TYPED_HTTP_METHODS = Set.of("post", "put", "patch");
  private static final Pattern VARIABLE_SEGMENT = Pattern.compile("\\{[A-Za-z_][A-Za-z0-9_]*\\}");

  private record Imports(Map<String, String> names, Set<String> wildcardPackages, boolean unknownWildcard) {
    static Imports from(KtFile file) {
      var names = new HashMap<String, String>();
      var wildcards = new HashSet<String>();
      for (var directive : file.getImportDirectives()) {
        var imported = directive.getImportedFqName();
        if (imported == null) continue;
        if (directive.isAllUnder()) {
          wildcards.add(imported.asString());
        } else {
          var name = directive.getAliasName();
          if (name == null) name = imported.shortName().asString();
          names.merge(name, imported.asString(), (a, b) -> a.equals(b) ? a : "");
        }
      }
      return new Imports(names, wildcards, !KTOR_WILDCARD_PACKAGES.containsAll(wildcards));
    }

    String resolve(String name, String owner, Set<String> supported) {
      var qualified = names.get(name);
      if (qualified != null) {
        if (!qualified.startsWith(owner + ".")) return "";
        var imported = qualified.substring(owner.length() + 1);
        return supported.contains(imported) ? imported : "";
      }
      return !unknownWildcard && wildcardPackages.contains(owner) && supported.contains(name) ? name : "";
    }
  }

  private record Route(int offset, String method, String path) {}
  private record Prefix(String path, int trailingSelectors) {}
  private record CallBody(KtBlockExpression body, List<KtValueArgument> values) {}
  private enum RouteFailure { tooManyRoutes, pathLimit, ambiguousRoot }

  public static void main(String[] args) throws IOException {
    var input = new DataInputStream(System.in);
    var source = Source.normalize(readText(input, input.readInt(), ${KOTLIN_PSI_MAX_SOURCE_BYTES}));
    withKotlinPsi(factory -> {
      var file = factory.createFile("Buffer.kt", source.text());
      if (PsiTreeUtil.hasErrorElements(file)) {
        System.out.println("sourceSyntax");
        return;
      }
      var imports = Imports.from(file);
      if (installsIgnoreTrailingSlash(file, imports)) {
        System.out.println("trailingSlashPlugin");
        return;
      }
      var routes = new ArrayList<Route>();
      var fileNames = withDeclarations(Set.of(), file.getDeclarations());
      for (var declaration : file.getDeclarations()) {
        if (!(declaration instanceof KtNamedFunction module)) continue;
        var moduleNames = withDeclarations(fileNames, module.getTypeParameters());
        var application = applicationReceiver(module, imports, moduleNames);
        if (!application && module.getReceiverTypeReference() != null) continue;
        var body = module.getBodyExpression();
        if (body == null) continue;
        var statements = body instanceof KtBlockExpression block ? block.getStatements() : List.of(body);
        var parameterNames = withDeclarations(moduleNames, module.getValueParameters());
        var localNames = withDeclarations(parameterNames, statements);
        var offsets = source.originalOffsets();
        var limit = application
            ? readRoutingBlocks(statements, imports, localNames, offsets, routes)
            : readEmbeddedApplications(statements, imports, localNames, offsets, routes);
        if (limit != null) {
          System.out.println(limit);
          return;
        }
      }
      System.out.println("routes");
      for (var route : routes) System.out.println(route.offset() + "\t" + route.method() + "\t" + route.path());
    });
  }

  private static RouteFailure readEmbeddedApplications(
      List<KtExpression> statements, Imports imports, Set<String> names, int[] offsets, List<Route> routes) {
    for (var statement : statements) {
      var module = embeddedServerModule(statement, imports, names);
      if (module == null) continue;
      var body = module.getStatements();
      var limit = readRoutingBlocks(body, imports, withDeclarations(names, body), offsets, routes);
      if (limit != null) return limit;
    }
    return null;
  }

  private static RouteFailure readRoutingBlocks(
      List<KtExpression> statements, Imports imports, Set<String> names, int[] offsets, List<Route> routes) {
    for (var statement : statements) {
      if (!(statement instanceof KtCallExpression call) || !symbol(call, imports, names).equals("routing")) continue;
      var routing = callBody(call, "configuration");
      if (routing == null || !routing.values().isEmpty()) continue;
      var limit = readRoutes(routing.body(), imports, names, new Prefix("", 0), offsets, routes);
      if (limit != null) return limit;
    }
    return null;
  }

  private static KtBlockExpression embeddedServerModule(KtExpression expression, Imports imports, Set<String> names) {
    if (expression instanceof KtDotQualifiedExpression qualified
        && qualified.getSelectorExpression() instanceof KtCallExpression start
        && start.getCalleeExpression() instanceof KtNameReferenceExpression selector
        && selector.getReferencedName().equals("start"))
      expression = qualified.getReceiverExpression();

    if (!(expression instanceof KtCallExpression call)
        || !(call.getCalleeExpression() instanceof KtNameReferenceExpression reference)
        || !call.getTypeArguments().isEmpty() || names.contains(reference.getReferencedName())
        || !imports.resolve(reference.getReferencedName(), ENGINE, Set.of("embeddedServer")).equals("embeddedServer")) return null;

    var module = callBody(call, "module");
    if (module == null) return null;
    var values = module.values();
    if (values.isEmpty() || !isArgument(values.get(0), "factory")) return null;
    var namedArguments = new HashSet<String>();
    for (int index = 1; index < values.size(); index++) {
      var argument = values.get(index);
      if (argument.isSpread()) return null;
      var name = argument.getArgumentName();
      if (name == null) {
        if (index != 1 || !(argument.getArgumentExpression() instanceof KtConstantExpression port)
            || !port.getText().matches("[0-9][0-9_]*")) return null;
        namedArguments.add("port");
      } else {
        var argumentName = name.getAsName().asString();
        if (!Set.of("port", "host", "watchPaths").contains(argumentName)
            || !namedArguments.add(argumentName)) return null;
      }
    }
    return module.body();
  }

  private static boolean applicationReceiver(KtNamedFunction module, Imports imports, Set<String> names) {
    var receiver = module.getReceiverTypeReference();
    return receiver != null && receiver.getTypeElement() instanceof KtUserType type
        && type.getQualifier() == null && type.getTypeArguments().isEmpty()
        && !names.contains(type.getReferencedName())
        && imports.resolve(type.getReferencedName(), APPLICATION, Set.of("Application")).equals("Application");
  }

  private static Set<String> withDeclarations(Set<String> outer, List<? extends KtElement> declarations) {
    var names = new HashSet<>(outer);
    for (var declaration : declarations) {
      if (declaration instanceof KtNamedDeclaration named && named.getName() != null) {
        names.add(named.getName());
      } else if (declaration instanceof KtDestructuringDeclaration destructuring) {
        for (var entry : destructuring.getEntries()) names.add(entry.getName());
      }
    }
    return names;
  }

  private static RouteFailure readRoutes(
      KtBlockExpression block, Imports imports, Set<String> outer, Prefix parent, int[] offsets, List<Route> routes) {
    var names = withDeclarations(outer, block.getStatements());
    for (var statement : block.getStatements()) {
      if (!(statement instanceof KtCallExpression call)) continue;
      var symbol = symbol(call, imports, names);
      if (symbol.isEmpty() || symbol.equals("routing")) continue;
      CallBody group = null;
      String child;
      String method;
      if (symbol.equals("route")) {
        var route = callBody(call, "build");
        if (route == null || route.values().isEmpty()) continue;
        child = literalPath(value(route.values(), "path", 0));
        if (route.values().size() == 1) {
          group = route;
          method = null;
        } else {
          method = explicitMethod(route, imports, names);
          if (method == null) continue;
        }
      } else {
        child = verbPath(call);
        method = symbol.toUpperCase(Locale.ROOT);
      }
      if (child == null) continue;
      var path = normalizePath(joinPaths(parent.path(), child));
      if (path == null) continue;
      if (path.length() > ${KTOR_MAX_PATH_CODE_UNITS}) return RouteFailure.pathLimit;

      // Ktor keeps trailing slash selectors between calls, even when a child adds no path segment.
      int trailingSelectors = child.isEmpty() ? parent.trailingSelectors()
          : child.matches("/+") ? parent.trailingSelectors() + 1
          : child.endsWith("/") ? 1 : 0;
      if (group != null) {
        var limit = readRoutes(group.body(), imports, names, new Prefix(path, trailingSelectors), offsets, routes);
        if (limit != null) return limit;
      } else {
        if (trailingSelectors > 1) {
          if (path.equals("/")) return RouteFailure.ambiguousRoot;
          continue;
        }
        if (routes.size() == ${KTOR_MAX_ROUTES}) return RouteFailure.tooManyRoutes;
        routes.add(new Route(offsets[call.getTextOffset()], method, path));
      }
    }
    return null;
  }

  private static String symbol(KtCallExpression call, Imports imports, Set<String> names) {
    if (!(call.getCalleeExpression() instanceof KtNameReferenceExpression reference)
        || names.contains(reference.getReferencedName())) return "";
    var symbol = imports.resolve(reference.getReferencedName(), ROUTING, ROUTING_SYMBOLS);
    int types = call.getTypeArguments().size();
    return types == 0 || (types == 1 && TYPED_HTTP_METHODS.contains(symbol)) ? symbol : "";
  }

  private static String verbPath(KtCallExpression call) {
    var values = arguments(call);
    int trailing = call.getLambdaArguments().size();
    if (trailing == 1) {
      if (values.isEmpty()) return "";
      return values.size() == 1 ? literalPath(value(values, "path", 0)) : null;
    }
    if (trailing != 0) return null;
    if (values.size() == 2 && value(values, "body", 1) != null)
      return literalPath(value(values, "path", 0));
    if (values.size() == 1 && hasHandler(call)) return "";
    return null;
  }

  private static boolean hasHandler(KtCallExpression call) {
    var values = arguments(call);
    int trailing = call.getLambdaArguments().size();
    if (trailing == 1) return values.isEmpty();
    if (trailing != 0 || values.size() != 1) return false;
    var body = value(values, "body", 0);
    return body != null && body.getArgumentExpression() != null
        && !(body.getArgumentExpression() instanceof KtStringTemplateExpression);
  }

  private static List<KtValueArgument> arguments(KtCallExpression call) {
    var list = call.getValueArgumentList();
    return list == null ? List.of() : list.getArguments();
  }

  private static CallBody callBody(KtCallExpression call, String argumentName) {
    var values = new ArrayList<>(arguments(call));
    var trailing = call.getLambdaArguments();
    KtLambdaExpression lambda = null;
    if (trailing.size() == 1) {
      lambda = trailing.get(0).getLambdaExpression();
    } else if (trailing.isEmpty() && !values.isEmpty()) {
      var argument = value(values, argumentName, values.size() - 1);
      if (argument != null && argument.getArgumentExpression() instanceof KtLambdaExpression inline) {
        lambda = inline;
        values.remove(argument);
      }
    }
    if (lambda == null || !lambda.getValueParameters().isEmpty() || lambda.getBodyExpression() == null) return null;
    return new CallBody(lambda.getBodyExpression(), values);
  }

  private static KtValueArgument value(List<KtValueArgument> values, String name, int position) {
    for (var value : values) {
      if (value.isNamed() && isArgument(value, name)) return value;
    }
    if (position >= values.size()) return null;
    var positional = values.get(position);
    return positional.isNamed() || positional.isSpread() ? null : positional;
  }

  private static boolean isArgument(KtValueArgument argument, String expectedName) {
    var name = argument.getArgumentName();
    return !argument.isSpread() && (name == null || name.getAsName().asString().equals(expectedName));
  }

  private static String explicitMethod(CallBody handler, Imports imports, Set<String> names) {
    if (handler.values().size() != 2) return null;
    var method = value(handler.values(), "method", 1);
    if (method == null || !(method.getArgumentExpression() instanceof KtDotQualifiedExpression qualified)
        || !(qualified.getReceiverExpression() instanceof KtNameReferenceExpression owner)
        || names.contains(owner.getReferencedName())
        || !imports.resolve(owner.getReferencedName(), HTTP, Set.of("HttpMethod")).equals("HttpMethod")
        || !(qualified.getSelectorExpression() instanceof KtNameReferenceExpression property)
        || !HTTP_METHOD_PROPERTIES.contains(property.getReferencedName())) return null;

    var statements = handler.body().getStatements();
    var locals = withDeclarations(names, statements);
    if (locals.contains("handle")) return null;
    long handlers = statements.stream().filter(statement -> {
      if (!(statement instanceof KtCallExpression call)
          || !(call.getCalleeExpression() instanceof KtNameReferenceExpression name)
          || !name.getReferencedName().equals("handle") || !call.getTypeArguments().isEmpty()) return false;
      return hasHandler(call);
    }).count();
    return handlers == 1 ? property.getReferencedName().toUpperCase(Locale.ROOT) : null;
  }

  private static String literalPath(KtValueArgument argument) {
    if (argument == null || !(argument.getArgumentExpression() instanceof KtStringTemplateExpression literal)) return null;
    var path = new StringBuilder();
    for (var entry : literal.getEntries()) {
      if (entry instanceof KtLiteralStringTemplateEntry text) path.append(text.getText());
      else if (entry instanceof KtEscapeStringTemplateEntry escaped) path.append(escaped.getUnescapedValue());
      else return null;
    }
    return path.toString();
  }

  private static boolean installsIgnoreTrailingSlash(KtFile file, Imports imports) {
    return !PsiTreeUtil.processElements(file, element -> {
      if (!(element instanceof KtCallExpression call)
          || !(call.getCalleeExpression() instanceof KtNameReferenceExpression callee)) return true;
      var name = callee.getReferencedName();
      if (!name.equals("install") && !imports.resolve(name, APPLICATION, Set.of("install")).equals("install"))
        return true;
      var plugin = value(arguments(call), "plugin", 0);
      if (plugin == null) return true;
      var reference = qualifiedName(plugin.getArgumentExpression());
      if (reference.equals(ROUTING + ".IgnoreTrailingSlash")) return false;
      if (reference.equals("IgnoreTrailingSlash") && imports.wildcardPackages().contains(ROUTING)) return false;
      return !imports.resolve(reference, ROUTING, Set.of("IgnoreTrailingSlash")).equals("IgnoreTrailingSlash");
    });
  }

  private static String qualifiedName(KtExpression expression) {
    if (expression instanceof KtNameReferenceExpression name) return name.getReferencedName();
    if (expression instanceof KtDotQualifiedExpression qualified
        && qualified.getSelectorExpression() instanceof KtNameReferenceExpression selector)
      return qualifiedName(qualified.getReceiverExpression()) + "." + selector.getReferencedName();
    return "";
  }

  private static String joinPaths(String parent, String child) {
    if (child.isEmpty()) return parent;
    var prefix = parent.endsWith("/") ? parent.substring(0, parent.length() - 1) : parent;
    return prefix + (child.startsWith("/") ? child : "/" + child);
  }

  private static String normalizePath(String path) {
    if (path.isEmpty() || path.equals("/")) return path;
    var normalized = new StringBuilder();
    var parameters = new HashSet<String>();
    for (var segment : path.substring(1).split("/")) {
      if (segment.isEmpty()) continue;
      if (VARIABLE_SEGMENT.matcher(segment).matches()) {
        if (!parameters.add(segment)) return null;
      } else {
        segment = fixedSegment(segment);
        if (segment == null) return null;
      }
      normalized.append('/').append(segment);
    }
    if (path.endsWith("/")) normalized.append('/');
    return normalized.toString();
  }

  private static String fixedSegment(String literal) {
    // Ktor treats braces in the declaration as a selector before it decodes constants.
    if (literal.contains("{") && literal.contains("}")) return null;
    try {
      var decoded = URLDecoder.decode(literal.replace("+", "%2B"), StandardCharsets.UTF_8);
      if (decoded.equals("*") || decoded.equals(".") || decoded.equals("..")
          || decoded.indexOf('/') >= 0 || decoded.indexOf('\\') >= 0 || decoded.indexOf('\uFFFD') >= 0
          || decoded.codePoints().anyMatch(cp -> Character.isISOControl(cp)
              || (Character.MIN_SURROGATE <= cp && cp <= Character.MAX_SURROGATE))) return null;
      // Java URI は U+FEFF を残すが、下書き側では未エスケープの空白として拒否される。
      return new URI(null, null, "/" + decoded, null).getRawPath().substring(1)
          .replace("\uFEFF", "%EF%BB%BF");
    } catch (IllegalArgumentException | URISyntaxException invalid) {
      return null;
    }
  }
}
`;
